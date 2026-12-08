/**
 * Depuración de versiones duplicadas de la configuración de precios (RF-08; opción A aprobada).
 *
 * Cada ejecución de newman (y cada «volver atrás» de la administradora) deja versiones cerradas con
 * los MISMOS valores que la siguiente. Esta depuración ordena las versiones por `vigenteDesde` y
 * BORRA una versión solo si cumple TODO:
 *   (a) está cerrada (`vigenteHasta` no nulo): la vigente NUNCA se borra;
 *   (b) su tarifa y sus tres factores son idénticos a los de la versión SIGUIENTE;
 *   (c) no la referencia ninguna cotización (única FK hacia `configuraciones_precios`).
 * Las versiones con cotizaciones nunca se tocan (RN-02: la cotización guarda su versión).
 *
 * Modos: `simular` (solo lectura, no escribe nada) y `aplicar` (borra dentro de una transacción con
 * el mismo bloqueo consultivo que la API y vuelve a comprobar las condiciones dentro de ella).
 * Lo ejecuta `npm run db:depurar-versiones-precios -- --simular | --aplicar`.
 */
import type { PrismaClient } from '../../shared/database/prisma.js';
import { CLAVE_BLOQUEO_CONFIGURACION } from './configuracion-precios.repository.js';

export type ModoDepuracion = 'simular' | 'aplicar';

type Decimal = { toFixed(decimales: number): string };

/** Lo mínimo de una versión que necesita la depuración. */
export interface VersionDepurable {
  readonly id: string;
  readonly costoManoObraHora: string;
  readonly factorBaja: string;
  readonly factorMedia: string;
  readonly factorAlta: string;
  readonly vigenteDesde: Date;
  readonly vigenteHasta: Date | null;
  readonly createdAt: Date;
  readonly cotizaciones: number;
}

export type MotivoDecision =
  | 'vigente'
  | 'tiene cotizaciones'
  | 'distinta de la siguiente'
  | 'sin versión siguiente'
  | 'idéntica a la siguiente y sin cotizaciones';

export interface DecisionVersion {
  readonly version: VersionDepurable;
  readonly accion: 'BORRAR' | 'CONSERVAR';
  readonly motivo: MotivoDecision;
}

export interface ResultadoDepuracion {
  readonly modo: ModoDepuracion;
  /** Decisiones en orden cronológico (de la más antigua a la vigente). */
  readonly decisiones: readonly DecisionVersion[];
  readonly aBorrar: number;
  readonly aConservar: number;
  /** Filas realmente borradas (siempre 0 al simular). */
  readonly borradas: number;
}

export class ErrorDepuracion extends Error {
  override readonly name = 'ErrorDepuracion';
}

export const USO_DEPURACION =
  'Uso: npm run db:depurar-versiones-precios -- --simular   (solo lectura, recomendado primero)\n' +
  '     npm run db:depurar-versiones-precios -- --aplicar   (borra las versiones marcadas BORRAR)';

/* ----------------------------------------------------------------- reglas (puras) */

const mismosValores = (a: VersionDepurable, b: VersionDepurable): boolean =>
  a.costoManoObraHora === b.costoManoObraHora &&
  a.factorBaja === b.factorBaja &&
  a.factorMedia === b.factorMedia &&
  a.factorAlta === b.factorAlta;

/** Orden cronológico estable: `vigenteDesde`, luego `createdAt`, luego id. */
export function ordenarVersiones(versiones: readonly VersionDepurable[]): VersionDepurable[] {
  return [...versiones].sort(
    (a, b) =>
      a.vigenteDesde.getTime() - b.vigenteDesde.getTime() ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      a.id.localeCompare(b.id),
  );
}

/** Decide qué hacer con cada versión según la opción A. No accede a la base de datos. */
export function planificarDepuracion(versiones: readonly VersionDepurable[]): DecisionVersion[] {
  const ordenadas = ordenarVersiones(versiones);
  return ordenadas.map((version, indice): DecisionVersion => {
    const siguiente = ordenadas[indice + 1];
    const conservar = (motivo: MotivoDecision): DecisionVersion => ({
      version,
      accion: 'CONSERVAR',
      motivo,
    });
    if (version.vigenteHasta === null) return conservar('vigente');
    if (version.cotizaciones > 0) return conservar('tiene cotizaciones');
    if (!siguiente) return conservar('sin versión siguiente');
    if (!mismosValores(version, siguiente)) return conservar('distinta de la siguiente');
    return { version, accion: 'BORRAR', motivo: 'idéntica a la siguiente y sin cotizaciones' };
  });
}

/** Lee exactamente uno de `--simular` o `--aplicar`; cualquier otra cosa es un error. */
export function leerModo(argumentos: readonly string[]): ModoDepuracion {
  const simular = argumentos.includes('--simular');
  const aplicar = argumentos.includes('--aplicar');
  const desconocidos = argumentos.filter((a) => a !== '--simular' && a !== '--aplicar');
  if (desconocidos.length > 0) {
    throw new ErrorDepuracion(
      `Argumento no reconocido: ${desconocidos.join(' ')}.\n${USO_DEPURACION}`,
    );
  }
  if (simular === aplicar) {
    throw new ErrorDepuracion(
      `Indica exactamente uno de --simular o --aplicar. No se ha tocado nada.\n${USO_DEPURACION}`,
    );
  }
  return simular ? 'simular' : 'aplicar';
}

/* ----------------------------------------------------------------- formato */

const fecha = (valor: Date | null): string =>
  valor === null ? '— (vigente)' : valor.toISOString().replace('T', ' ').replace('Z', ' UTC');

/** Tabla en español con una fila por versión y la línea final con los totales. */
export function describirDepuracion(resultado: ResultadoDepuracion): string[] {
  const cabecera = [
    'ID',
    'VIGENTE DESDE',
    'VIGENTE HASTA',
    'MANO OBRA/H',
    'BAJA',
    'MEDIA',
    'ALTA',
    'COTIZ.',
    'ACCIÓN',
    'MOTIVO',
  ];
  const filas = resultado.decisiones.map(({ version: v, accion, motivo }) => [
    v.id.slice(0, 8),
    fecha(v.vigenteDesde),
    fecha(v.vigenteHasta),
    v.costoManoObraHora,
    v.factorBaja,
    v.factorMedia,
    v.factorAlta,
    String(v.cotizaciones),
    accion,
    motivo,
  ]);
  const anchos = cabecera.map((titulo, columna) =>
    Math.max(titulo.length, ...filas.map((fila) => fila[columna]?.length ?? 0)),
  );
  const linea = (celdas: readonly string[]) =>
    celdas
      .map((celda, columna) => celda.padEnd(anchos[columna] ?? 0))
      .join(' | ')
      .trimEnd();
  const simulado = resultado.modo === 'simular';
  return [
    simulado
      ? 'MODO SIMULACIÓN (solo lectura): no se modifica nada.'
      : 'MODO APLICAR: se borran las versiones marcadas BORRAR.',
    `Versiones de la configuración de precios: ${resultado.decisiones.length}`,
    linea(cabecera),
    anchos.map((ancho) => '-'.repeat(ancho)).join('-+-'),
    ...filas.map(linea),
    simulado
      ? `Se borrarían ${resultado.aBorrar} versiones; se conservarían ${resultado.aConservar}.`
      : `Se borraron ${resultado.borradas} versiones; se conservaron ${resultado.aConservar}.`,
  ];
}

/* ----------------------------------------------------------------- acceso a datos */

type ClienteLectura = Pick<PrismaClient, 'configuracionPrecios'>;

async function leerVersiones(cliente: ClienteLectura): Promise<VersionDepurable[]> {
  const filas = await cliente.configuracionPrecios.findMany({
    select: {
      id: true,
      costoManoObraHora: true,
      factorComplejidadBaja: true,
      factorComplejidadMedia: true,
      factorComplejidadAlta: true,
      vigenteDesde: true,
      vigenteHasta: true,
      createdAt: true,
      _count: { select: { cotizaciones: true } },
    },
  });
  const texto = (valor: Decimal) => valor.toFixed(2);
  return filas.map((f) => ({
    id: f.id,
    costoManoObraHora: texto(f.costoManoObraHora),
    factorBaja: texto(f.factorComplejidadBaja),
    factorMedia: texto(f.factorComplejidadMedia),
    factorAlta: texto(f.factorComplejidadAlta),
    vigenteDesde: f.vigenteDesde,
    vigenteHasta: f.vigenteHasta,
    createdAt: f.createdAt,
    cotizaciones: f._count.cotizaciones,
  }));
}

function resumir(
  modo: ModoDepuracion,
  decisiones: DecisionVersion[],
  borradas: number,
): ResultadoDepuracion {
  const aBorrar = decisiones.filter((d) => d.accion === 'BORRAR').length;
  return { modo, decisiones, aBorrar, aConservar: decisiones.length - aBorrar, borradas };
}

/**
 * Ejecuta la depuración. En `simular` solo lee. En `aplicar`, dentro de UNA transacción: toma el
 * bloqueo consultivo de la configuración, vuelve a leer y a planificar, y borra con las condiciones
 * (a) y (c) repetidas en el WHERE. Si el número borrado no coincide con lo planificado, deshace todo.
 */
export async function depurarVersionesPrecios(
  prisma: PrismaClient,
  modo: ModoDepuracion,
): Promise<ResultadoDepuracion> {
  if (modo === 'simular') {
    return resumir(modo, planificarDepuracion(await leerVersiones(prisma)), 0);
  }
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CLAVE_BLOQUEO_CONFIGURACION}))`;
    const decisiones = planificarDepuracion(await leerVersiones(tx));
    const ids = decisiones.filter((d) => d.accion === 'BORRAR').map((d) => d.version.id);
    if (ids.length === 0) return resumir(modo, decisiones, 0);
    const { count } = await tx.configuracionPrecios.deleteMany({
      where: { id: { in: ids }, vigenteHasta: { not: null }, cotizaciones: { none: {} } },
    });
    if (count !== ids.length) {
      throw new ErrorDepuracion(
        `Se esperaba borrar ${ids.length} versiones y se borrarían ${count}: no se ha borrado nada.`,
      );
    }
    return resumir(modo, decisiones, count);
  });
}

/* ----------------------------------------------------------------- línea de comandos */

/** Describe la base de datos sin credenciales («creafacil en localhost:5432»). */
export function describirConexion(url: string): string {
  try {
    const { hostname, port, pathname } = new URL(url);
    return `${pathname.replace(/^\//, '')} en ${hostname}:${port || '5432'}`;
  } catch {
    return '(URL no válida)';
  }
}

export interface DependenciasDepuracion {
  crearPrisma: (url: string) => PrismaClient;
  escribir: (linea: string) => void;
  escribirError: (linea: string) => void;
}

/**
 * Punto de entrada testeable del script. Devuelve el código de salida (0 bien, 1 error).
 * Valida los argumentos y el .env ANTES de conectar: con argumentos inválidos no toca nada.
 */
export async function ejecutarDepuracionCli(
  argumentos: readonly string[],
  entorno: NodeJS.ProcessEnv,
  dependencias: DependenciasDepuracion,
): Promise<number> {
  const { escribir, escribirError } = dependencias;
  try {
    const modo = leerModo(argumentos);
    const url = entorno.DATABASE_URL ?? '';
    if (!url.startsWith('postgresql://') && !url.startsWith('postgres://')) {
      throw new ErrorDepuracion(
        'Falta DATABASE_URL (cadena de conexión de PostgreSQL) en el .env.',
      );
    }
    escribir(`Depuración de versiones de precios · base de datos: ${describirConexion(url)}`);
    const prisma = dependencias.crearPrisma(url);
    try {
      describirDepuracion(await depurarVersionesPrecios(prisma, modo)).forEach((linea) => {
        escribir(linea);
      });
      return 0;
    } finally {
      await prisma.$disconnect();
    }
  } catch (error) {
    const mensaje = error instanceof Error ? error.message : String(error);
    escribirError(`La depuración de versiones de precios falló: ${mensaje}`);
    return 1;
  }
}
