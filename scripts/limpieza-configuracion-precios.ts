/**
 * Limpieza de las versiones de PRUEBA de la configuración de precios (RF-08; RNF-07).
 *
 * La carpeta «Precios y receta» de Postman crea una versión con valores MARCA, imposibles en la
 * realidad ({@link CONFIGURACION_NEWMAN}: tarifa 9876.54 $/h y factores 4.97 / 4.98 / 4.99), y
 * enseguida crea otra con los valores que había, para que la vigente siga siendo la misma.
 *
 * Esta limpieza:
 * 1. REPARA: si la vigente es una versión marca (newman se cortó antes de restaurar), crea una
 *    versión nueva con los valores de la última versión real. Así la configuración de la
 *    administradora nunca queda con los valores de prueba.
 * 2. BORRA las versiones marca ya CERRADAS y sin cotizaciones. Nunca toca una versión real
 *    (tienen que coincidir los CUATRO valores marca) ni una que use alguna cotización.
 *
 * Usa el mismo bloqueo consultivo que la API para no cruzarse con un cambio de la administradora.
 */
import { CLAVE_BLOQUEO_CONFIGURACION } from '../src/modules/configuracion-precios/configuracion-precios.repository.js';
import type { PrismaClient } from '../src/shared/database/prisma.js';

/** Valores marca de las versiones de prueba de newman (los usa la colección de Postman). */
export const CONFIGURACION_NEWMAN = {
  costoManoObraHora: '9876.54',
  factorComplejidadBaja: '4.97',
  factorComplejidadMedia: '4.98',
  factorComplejidadAlta: '4.99',
} as const;

export interface ResultadoConfiguraciones {
  /** Versiones de prueba cerradas y sin cotizaciones (las que se borran). */
  encontradas: number;
  borradas: number;
  /** true si la vigente era de prueba y se restauraron los valores de la última versión real. */
  restaurada: boolean;
}

export async function limpiarConfiguracionesDePrueba(
  prisma: PrismaClient,
  simular: boolean,
  reloj: () => Date = () => new Date(),
): Promise<ResultadoConfiguraciones> {
  const borrables = {
    ...CONFIGURACION_NEWMAN,
    vigenteHasta: { not: null },
    cotizaciones: { none: {} },
  };
  if (simular) {
    const encontradas = await prisma.configuracionPrecios.count({ where: borrables });
    return { encontradas, borradas: 0, restaurada: false };
  }
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CLAVE_BLOQUEO_CONFIGURACION}))`;
    let restaurada = false;
    const vigentePrueba = await tx.configuracionPrecios.findFirst({
      where: { ...CONFIGURACION_NEWMAN, vigenteHasta: null },
      select: { vigenteDesde: true },
    });
    const real = vigentePrueba
      ? await tx.configuracionPrecios.findFirst({
          where: { NOT: CONFIGURACION_NEWMAN },
          orderBy: [{ vigenteDesde: 'desc' }, { createdAt: 'desc' }],
        })
      : null;
    if (vigentePrueba && real) {
      const ahora = reloj();
      const momento =
        ahora.getTime() > vigentePrueba.vigenteDesde.getTime()
          ? ahora
          : new Date(vigentePrueba.vigenteDesde.getTime() + 1);
      await tx.configuracionPrecios.updateMany({
        where: { vigenteHasta: null },
        data: { vigenteHasta: momento },
      });
      await tx.configuracionPrecios.create({
        data: {
          costoManoObraHora: real.costoManoObraHora,
          factorComplejidadBaja: real.factorComplejidadBaja,
          factorComplejidadMedia: real.factorComplejidadMedia,
          factorComplejidadAlta: real.factorComplejidadAlta,
          vigenteDesde: momento,
          creadaPorId: real.creadaPorId,
        },
      });
      restaurada = true;
    }
    const candidatas = await tx.configuracionPrecios.findMany({
      where: borrables,
      select: { id: true },
    });
    const { count } = await tx.configuracionPrecios.deleteMany({
      where: { id: { in: candidatas.map((candidata) => candidata.id) } },
    });
    return { encontradas: candidatas.length, borradas: count, restaurada };
  });
}

/** Líneas del resumen para la consola. */
export function describirConfiguraciones(
  resultado: ResultadoConfiguraciones,
  simulado: boolean,
): string[] {
  const lineas = [
    `Versiones de prueba de la configuración de precios encontradas: ${resultado.encontradas}`,
  ];
  if (resultado.restaurada) {
    lineas.push(
      'La configuración vigente era de prueba: se restauraron los valores de la última versión real.',
    );
  }
  lineas.push(
    simulado
      ? `SIMULACIÓN: se borrarían ${resultado.encontradas} versiones de prueba. No se ha borrado nada.`
      : `Borradas: ${resultado.borradas} versiones de prueba de la configuración de precios.`,
  );
  return lineas;
}
