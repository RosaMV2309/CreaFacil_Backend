import type { PrismaClient } from '../../shared/database/prisma.js';
import { aCentesimas } from '../../shared/utils/precio.js';

/**
 * Abonos (4.8a) dentro de una transacción. Lo usan los pagos y el cambio de estado del pedido.
 *
 * - El pedido se BLOQUEA (`SELECT … FOR UPDATE`) antes de leer sus abonos: dos abonos simultáneos
 *   se ordenan y el segundo ve al primero, así que nunca superan juntos el precio acordado.
 * - RN-06 (ajustada): el pedido ocupa la agenda cuando los abonos CONFIRMADOS alcanzan el mínimo
 *   fijado en el pedido. Se recalcula tras registrar, confirmar o rechazar un abono.
 */

export type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

/** Bloquea la fila del pedido hasta el final de la transacción. ¿Existe? */
export async function bloquearPedido(tx: Tx, pedidoId: string): Promise<boolean> {
  const filas = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM pedidos WHERE id = ${pedidoId}::uuid FOR UPDATE`;
  return filas.length > 0;
}

export interface SumasAbonos {
  readonly precio: bigint;
  /** Mínimo fijado en el pedido; `null` en pedidos anteriores a los pagos aún sin fijar. */
  readonly minimo: bigint | null;
  readonly confirmado: bigint;
  readonly enRevision: bigint;
  readonly anticipoConfirmadoEn: Date | null;
}

/** Precio, mínimo y abonos NO rechazados del pedido (leer con el pedido ya bloqueado). */
export async function sumasAbonos(tx: Tx, pedidoId: string): Promise<SumasAbonos | null> {
  const pedido = await tx.pedido.findUnique({
    where: { id: pedidoId },
    select: {
      precioAcordado: true,
      montoAnticipo: true,
      anticipoConfirmadoEn: true,
      pagos: { where: { estado: { not: 'RECHAZADO' } }, select: { estado: true, monto: true } },
    },
  });
  if (!pedido) {
    return null;
  }
  const suma = (estado: 'CONFIRMADO' | 'PENDIENTE_REVISION') =>
    pedido.pagos
      .filter((p) => p.estado === estado)
      .reduce((total, p) => total + aCentesimas(p.monto.toFixed(2)), 0n);
  return {
    precio: aCentesimas(pedido.precioAcordado.toFixed(2)),
    minimo: pedido.montoAnticipo === null ? null : aCentesimas(pedido.montoAnticipo.toFixed(2)),
    confirmado: suma('CONFIRMADO'),
    enRevision: suma('PENDIENTE_REVISION'),
    anticipoConfirmadoEn: pedido.anticipoConfirmadoEn,
  };
}

/** ¿Cabe un abono de `monto` (texto «x.xx»)? Nunca más de lo que falta, contando lo en revisión. */
export function cabeAbono(sumas: SumasAbonos, monto: string): boolean {
  return aCentesimas(monto) <= sumas.precio - sumas.confirmado - sumas.enRevision;
}

/**
 * RN-06 (ajustada): marca o desmarca que el pedido ocupa la agenda según la suma de abonos
 * CONFIRMADOS frente al mínimo. Un abono rechazado nunca deja el pedido «asegurado» de más.
 */
export async function recalcularAgenda(tx: Tx, pedidoId: string, ahora: Date): Promise<void> {
  const sumas = await sumasAbonos(tx, pedidoId);
  if (!sumas || sumas.minimo === null) {
    return;
  }
  const alcanza = sumas.confirmado >= sumas.minimo;
  if (alcanza && sumas.anticipoConfirmadoEn === null) {
    await tx.pedido.update({ where: { id: pedidoId }, data: { anticipoConfirmadoEn: ahora } });
  } else if (!alcanza && sumas.anticipoConfirmadoEn !== null) {
    await tx.pedido.update({ where: { id: pedidoId }, data: { anticipoConfirmadoEn: null } });
  }
}
