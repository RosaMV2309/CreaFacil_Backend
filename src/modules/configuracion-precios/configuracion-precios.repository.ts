import type { PrismaClient } from '../../shared/database/prisma.js';
import { aCentesimas } from '../../shared/utils/precio.js';
import type { DatosConfiguracion } from './configuracion-precios.schemas.js';

/**
 * Acceso a datos de la configuración de precios (RF-08; RNF-07).
 *
 * VERSIONES: nunca se edita ni se borra una versión. Cada cambio CIERRA la vigente
 * (`vigenteHasta = ahora`) y CREA otra (`vigenteDesde = ahora`, `vigenteHasta = null`) en una sola
 * transacción. Las cotizaciones guardadas apuntan a su versión y copian sus valores (RN-02).
 *
 * CONCURRENCIA: dos peticiones a la vez podrían leer la misma vigente y dejar DOS versiones abiertas.
 * Para impedirlo, la transacción toma primero un bloqueo consultivo de PostgreSQL
 * (`pg_advisory_xact_lock`) con una clave fija: la segunda petición espera a que la primera confirme
 * y, como en READ COMMITTED cada sentencia ve lo ya confirmado, cierra la versión que acaba de crear
 * la primera. El bloqueo se libera solo al terminar la transacción. No necesita ninguna migración.
 */

/** Clave del bloqueo consultivo (la usa también la limpieza de datos de prueba). */
export const CLAVE_BLOQUEO_CONFIGURACION = 'creafacil.configuracion_precios';

export interface VersionGuardada {
  readonly id: string;
  readonly costoManoObraHora: string;
  readonly factores: { readonly BAJA: string; readonly MEDIA: string; readonly ALTA: string };
  readonly vigenteDesde: Date;
  readonly vigenteHasta: Date | null;
  readonly creadaPor: { readonly nombre: string } | null;
}

export interface ConfiguracionPreciosRepository {
  /** Todas las versiones, de la más reciente a la más antigua. */
  listarVersiones(): Promise<VersionGuardada[]>;
  /**
   * Cierra la vigente y crea la nueva, atómicamente y sin carreras. Devuelve `false` (y no escribe
   * nada) si los valores son IGUALES a los de la vigente.
   */
  crearVersion(datos: DatosConfiguracion, creadaPorId: string): Promise<boolean>;
}

type Decimal = { toFixed(decimales: number): string };

interface FilaVersion {
  id: string;
  costoManoObraHora: Decimal;
  factorComplejidadBaja: Decimal;
  factorComplejidadMedia: Decimal;
  factorComplejidadAlta: Decimal;
  vigenteDesde: Date;
  vigenteHasta: Date | null;
  creadaPor: { nombre: string } | null;
}

const SELECCION = {
  id: true,
  costoManoObraHora: true,
  factorComplejidadBaja: true,
  factorComplejidadMedia: true,
  factorComplejidadAlta: true,
  vigenteDesde: true,
  vigenteHasta: true,
  creadaPor: { select: { nombre: true } },
} as const;

export function mapearVersion(fila: FilaVersion): VersionGuardada {
  return {
    id: fila.id,
    costoManoObraHora: fila.costoManoObraHora.toFixed(2),
    factores: {
      BAJA: fila.factorComplejidadBaja.toFixed(2),
      MEDIA: fila.factorComplejidadMedia.toFixed(2),
      ALTA: fila.factorComplejidadAlta.toFixed(2),
    },
    vigenteDesde: fila.vigenteDesde,
    vigenteHasta: fila.vigenteHasta,
    creadaPor: fila.creadaPor ? { nombre: fila.creadaPor.nombre } : null,
  };
}

/**
 * Momento del cambio: ahora, pero SIEMPRE posterior al inicio de la vigente (aunque el reloj vaya
 * hacia atrás o dos cambios caigan en el mismo milisegundo), para que el historial tenga un orden
 * estricto y cada versión cerrada dure al menos 1 ms. Función pura.
 */
/** Valores de una versión tal como vienen de la BD (Decimal) para compararlos. */
export interface ValoresGuardados {
  costoManoObraHora: Decimal;
  factorComplejidadBaja: Decimal;
  factorComplejidadMedia: Decimal;
  factorComplejidadAlta: Decimal;
}

/**
 * true si la tarifa y los tres factores son IGUALES en valor decimal exacto (5 == 5.0 == 5.00),
 * comparando centésimas como enteros (sin float). Función pura.
 */
export function mismosValores(guardada: ValoresGuardados, datos: DatosConfiguracion): boolean {
  const igual = (a: Decimal, b: string) => aCentesimas(a.toFixed(2)) === aCentesimas(b);
  return (
    igual(guardada.costoManoObraHora, datos.costoManoObraHora) &&
    igual(guardada.factorComplejidadBaja, datos.factores.BAJA) &&
    igual(guardada.factorComplejidadMedia, datos.factores.MEDIA) &&
    igual(guardada.factorComplejidadAlta, datos.factores.ALTA)
  );
}

export function momentoDelCambio(ahora: Date, inicioVigente: Date | null): Date {
  if (inicioVigente === null || ahora.getTime() > inicioVigente.getTime()) {
    return ahora;
  }
  return new Date(inicioVigente.getTime() + 1);
}

export function crearConfiguracionPreciosRepository(
  prisma: PrismaClient,
  reloj: () => Date = () => new Date(),
): ConfiguracionPreciosRepository {
  return {
    listarVersiones: async () =>
      (
        await prisma.configuracionPrecios.findMany({
          orderBy: [{ vigenteDesde: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
          select: SELECCION,
        })
      ).map(mapearVersion),

    crearVersion: async ({ costoManoObraHora, factores }, creadaPorId) => {
      return prisma.$transaction(async (tx) => {
        // 1) Una sola escritura de la configuración a la vez (ver la cabecera del archivo).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CLAVE_BLOQUEO_CONFIGURACION}))`;
        // 2) Se lee la vigente DESPUÉS del bloqueo: ya incluye lo que confirmó otra petición.
        const vigente = await tx.configuracionPrecios.findFirst({
          where: { vigenteHasta: null },
          orderBy: { vigenteDesde: 'desc' },
          select: {
            vigenteDesde: true,
            costoManoObraHora: true,
            factorComplejidadBaja: true,
            factorComplejidadMedia: true,
            factorComplejidadAlta: true,
          },
        });
        // 3) Idempotencia (RF-08): si los valores no cambian, NO se crea una versión. Se compara
        //    dentro de la transacción y con el bloqueo tomado: dos envíos iguales a la vez no crean nada.
        if (vigente && mismosValores(vigente, { costoManoObraHora, factores })) {
          return false;
        }
        const momento = momentoDelCambio(reloj(), vigente?.vigenteDesde ?? null);
        // 4) Se cierran TODAS las abiertas (normalmente una): nunca quedan dos vigentes.
        await tx.configuracionPrecios.updateMany({
          where: { vigenteHasta: null },
          data: { vigenteHasta: momento },
        });
        await tx.configuracionPrecios.create({
          data: {
            costoManoObraHora,
            factorComplejidadBaja: factores.BAJA,
            factorComplejidadMedia: factores.MEDIA,
            factorComplejidadAlta: factores.ALTA,
            vigenteDesde: momento,
            creadaPorId,
          },
        });
        return true;
      });
    },
  };
}
