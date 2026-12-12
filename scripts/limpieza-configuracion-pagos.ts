/**
 * Limpieza de la configuración de pagos FICTICIA que crea la colección de Postman (4.4).
 *
 * La colección solo crea una configuración de pagos si NO hay ninguna (nunca sobrescribe la real
 * de la usuaria). La ficticia se reconoce por su titular, que empieza por el prefijo reservado
 * `[newman] `, y por su número de cuenta de prueba (solo ceros). Solo entonces se borra.
 */
import type { PrismaClient } from '../src/shared/database/prisma.js';

export const PREFIJO_TITULAR_NEWMAN = '[newman] ';
const TITULAR_NEWMAN = /^\[newman\] \S/;
const CUENTA_DE_PRUEBA = /^0+$/;

/** ¿Es la configuración ficticia de newman? Función pura. */
export function esConfiguracionPagosDePrueba(titular: string, numeroCuenta: string): boolean {
  return TITULAR_NEWMAN.test(titular) && CUENTA_DE_PRUEBA.test(numeroCuenta);
}

/** Borra (o, al simular, solo detecta) la configuración ficticia. true si la había. */
export async function limpiarConfiguracionPagosDePrueba(
  prisma: PrismaClient,
  simular: boolean,
): Promise<boolean> {
  const config = await prisma.configuracionPagos.findUnique({
    where: { id: 1 },
    select: { titular: true, numeroCuenta: true },
  });
  if (!config || !esConfiguracionPagosDePrueba(config.titular, config.numeroCuenta)) {
    return false;
  }
  if (!simular) {
    await prisma.configuracionPagos.deleteMany({
      where: { id: 1, titular: { startsWith: PREFIJO_TITULAR_NEWMAN } },
    });
  }
  return true;
}

export function describirConfiguracionPagos(encontrada: boolean, simular: boolean): string[] {
  if (!encontrada) {
    return ['Configuración de pagos de prueba: ninguna (la real, si existe, no se toca).'];
  }
  return [
    simular
      ? 'SIMULACIÓN: se borraría la configuración de pagos ficticia de newman.'
      : 'Configuración de pagos ficticia de newman borrada.',
  ];
}
