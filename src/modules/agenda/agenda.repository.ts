import type { PrismaClient } from '../../shared/database/prisma.js';
import {
  ESTADOS_PEDIDO_ACTIVOS,
  ESTADOS_SOLICITUD_TENTATIVA,
  type PedidoAgenda,
  type Rango,
  type SolicitudAgenda,
} from './agenda.calculo.js';

/** Acceso a datos de la agenda (RF-15, RF-17, RF-19). Solo lectura. */
export interface AgendaRepository {
  /** Pedidos activos (y entregados si se pide) cuyo intervalo se cruza con el rango. */
  pedidosEnRango(rango: Rango, incluirEntregados: boolean): Promise<PedidoAgenda[]>;
  /** Solicitudes PENDIENTE/ENVIADA/ACEPTADA sin pedido (ni por su cotización) con la fecha deseada dentro del rango. */
  solicitudesEnRango(rango: Rango): Promise<SolicitudAgenda[]>;
}

const aDate = (fecha: string) => new Date(`${fecha}T00:00:00.000Z`);
const aFecha = (fecha: Date) => fecha.toISOString().slice(0, 10);

const SERVICIO = { select: { id: true, nombre: true } } as const;
const CLIENTE = { select: { id: true, nombre: true } } as const;

export function crearAgendaRepository(prisma: PrismaClient): AgendaRepository {
  return {
    pedidosEnRango: async (rango, incluirEntregados) => {
      const filas = await prisma.pedido.findMany({
        where: {
          estado: {
            in: incluirEntregados
              ? [...ESTADOS_PEDIDO_ACTIVOS, 'ENTREGADO']
              : [...ESTADOS_PEDIDO_ACTIVOS],
          },
          // Solape inclusivo: empieza antes del fin del rango y termina después de su inicio.
          fechaInicioPrevista: { lte: aDate(rango.fin) },
          fechaEntregaPrevista: { gte: aDate(rango.inicio) },
        },
        select: {
          id: true,
          estado: true,
          fechaInicioPrevista: true,
          fechaEntregaPrevista: true,
          duracionEstimadaDias: true,
          anticipoConfirmadoEn: true,
          cotizacionId: true,
          solicitudId: true,
          cliente: CLIENTE,
          cotizacion: { select: { servicio: SERVICIO } },
          solicitud: { select: { servicio: SERVICIO } },
        },
        orderBy: [{ fechaInicioPrevista: 'asc' }, { id: 'asc' }],
      });
      return filas.map((f) => ({
        id: f.id,
        estado: f.estado,
        fechaInicio: aFecha(f.fechaInicioPrevista),
        fechaEntregaPrevista: aFecha(f.fechaEntregaPrevista),
        duracionEstimadaDias: f.duracionEstimadaDias,
        anticipoConfirmado: f.anticipoConfirmadoEn !== null,
        cotizacionId: f.cotizacionId,
        solicitudId: f.solicitudId,
        servicio: f.cotizacion?.servicio ?? f.solicitud?.servicio ?? null,
        cliente: f.cliente,
      }));
    },

    solicitudesEnRango: async (rango) => {
      const filas = await prisma.solicitud.findMany({
        where: {
          estado: { in: [...ESTADOS_SOLICITUD_TENTATIVA] },
          // Sin pedido propio NI pedido creado desde su cotización: así no se cuenta dos veces.
          pedido: null,
          OR: [{ cotizacionId: null }, { cotizacion: { is: { pedido: { is: null } } } }],
          fechaDeseada: { gte: aDate(rango.inicio), lte: aDate(rango.fin) },
        },
        select: {
          id: true,
          estado: true,
          fechaDeseada: true,
          cotizacionId: true,
          servicio: SERVICIO,
          cliente: CLIENTE,
        },
        orderBy: [{ fechaDeseada: 'asc' }, { id: 'asc' }],
      });
      return filas.map((f) => ({
        id: f.id,
        estado: f.estado,
        fechaDeseada: aFecha(f.fechaDeseada),
        cotizacionId: f.cotizacionId,
        servicio: f.servicio,
        cliente: f.cliente,
      }));
    },
  };
}
