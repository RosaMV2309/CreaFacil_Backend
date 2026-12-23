import type { PrismaClient } from '../../shared/database/prisma.js';
import { bloquearPedido } from '../pagos/abonos.db.js';
import type { NuevoAviso, TipoAviso } from './avisos.js';

/**
 * Acceso a datos de los avisos (6.1, RF-20).
 * RN-05: TODAS las consultas del cliente filtran por el `usuarioId` del token.
 */

export interface NotificacionGuardada {
  readonly id: string;
  readonly tipo: TipoAviso;
  readonly titulo: string;
  readonly mensaje: string;
  readonly leida: boolean;
  readonly leidaEn: Date | null;
  readonly referenciaId: string | null;
  readonly createdAt: Date;
}

export interface FiltroRepositorio {
  readonly soloNoLeidas: boolean;
  readonly pagina: number;
  readonly porPagina: number;
}

/** Pedido activo con la entrega dentro de la ventana del aviso. */
export interface PedidoEntregaProxima {
  readonly id: string;
  readonly clienteId: string;
  /** AAAA-MM-DD */
  readonly fechaEntregaPrevista: string;
  readonly servicio: string | null;
}

/** Pendientes de la administradora (calculados, no guardados). */
export interface PendienteAdmin {
  readonly id: string;
  readonly cliente: string;
  readonly servicio: string | null;
  readonly monto: string | null;
  readonly creadoEn: Date;
}

export interface PendientesAdmin {
  readonly comprobantes: PendienteAdmin[];
  readonly totalComprobantes: number;
  readonly solicitudes: PendienteAdmin[];
  readonly totalSolicitudes: number;
}

export interface NotificacionesRepository {
  crear(aviso: NuevoAviso): Promise<void>;
  listar(
    usuarioId: string,
    filtro: FiltroRepositorio,
  ): Promise<{ filas: NotificacionGuardada[]; total: number }>;
  contarNoLeidas(usuarioId: string): Promise<number>;
  /** Marca como leída una notificación SUYA. `null` si no existe o es ajena. */
  marcarLeida(id: string, usuarioId: string, ahora: Date): Promise<NotificacionGuardada | null>;
  marcarTodas(usuarioId: string, ahora: Date): Promise<number>;
  /** Pedidos activos con la entrega entre `desde` y `hasta` (incluidos); de un cliente o de todos. */
  pedidosEntregaProxima(
    desde: string,
    hasta: string,
    clienteId: string | null,
  ): Promise<PedidoEntregaProxima[]>;
  /**
   * Crea el aviso de entrega próxima si ese pedido no tiene ya uno para esa fecha (el mensaje
   * termina en `final`). Idempotente también con peticiones simultáneas: bloquea el pedido.
   */
  crearEntregaProximaSiFalta(aviso: NuevoAviso, final: string): Promise<boolean>;
  pendientesAdmin(limite: number): Promise<PendientesAdmin>;
}

const SELECCION = {
  id: true,
  tipo: true,
  titulo: true,
  mensaje: true,
  leida: true,
  leidaEn: true,
  referenciaId: true,
  createdAt: true,
} as const;

const ESTADOS_ACTIVOS = ['PENDIENTE', 'EN_PROCESO', 'LISTO'] as const;

const aDate = (fecha: string) => new Date(`${fecha}T00:00:00.000Z`);
const aFecha = (fecha: Date) => fecha.toISOString().slice(0, 10);

export function crearNotificacionesRepository(prisma: PrismaClient): NotificacionesRepository {
  return {
    crear: async (aviso) => {
      await prisma.notificacion.create({ data: { ...aviso } });
    },

    listar: async (usuarioId, { soloNoLeidas, pagina, porPagina }) => {
      const where = { usuarioId, ...(soloNoLeidas ? { leida: false } : {}) };
      const [filas, total] = await prisma.$transaction([
        prisma.notificacion.findMany({
          where,
          select: SELECCION,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          skip: (pagina - 1) * porPagina,
          take: porPagina,
        }),
        prisma.notificacion.count({ where }),
      ]);
      return { filas, total };
    },

    contarNoLeidas: (usuarioId) =>
      prisma.notificacion.count({ where: { usuarioId, leida: false } }),

    marcarLeida: async (id, usuarioId, ahora) => {
      // Solo las no leídas: si ya lo estaba, conserva la fecha en que se leyó.
      await prisma.notificacion.updateMany({
        where: { id, usuarioId, leida: false },
        data: { leida: true, leidaEn: ahora },
      });
      return prisma.notificacion.findFirst({ where: { id, usuarioId }, select: SELECCION });
    },

    marcarTodas: async (usuarioId, ahora) =>
      (
        await prisma.notificacion.updateMany({
          where: { usuarioId, leida: false },
          data: { leida: true, leidaEn: ahora },
        })
      ).count,

    pedidosEntregaProxima: async (desde, hasta, clienteId) => {
      const filas = await prisma.pedido.findMany({
        where: {
          estado: { in: [...ESTADOS_ACTIVOS] },
          fechaEntregaPrevista: { gte: aDate(desde), lte: aDate(hasta) },
          ...(clienteId === null ? {} : { clienteId }),
        },
        select: {
          id: true,
          clienteId: true,
          fechaEntregaPrevista: true,
          cotizacion: { select: { servicio: { select: { nombre: true } } } },
          solicitud: { select: { servicio: { select: { nombre: true } } } },
        },
        orderBy: [{ fechaEntregaPrevista: 'asc' }, { id: 'asc' }],
      });
      return filas.map((fila) => ({
        id: fila.id,
        clienteId: fila.clienteId,
        fechaEntregaPrevista: aFecha(fila.fechaEntregaPrevista),
        servicio: fila.cotizacion?.servicio.nombre ?? fila.solicitud?.servicio?.nombre ?? null,
      }));
    },

    crearEntregaProximaSiFalta: (aviso, final) =>
      prisma.$transaction(async (tx) => {
        // Dos consultas a la vez se ordenan: la segunda ve el aviso de la primera.
        if (!(await bloquearPedido(tx, aviso.referenciaId))) {
          return false;
        }
        const existe = await tx.notificacion.findFirst({
          where: {
            usuarioId: aviso.usuarioId,
            tipo: 'ENTREGA_PROXIMA',
            referenciaId: aviso.referenciaId,
            mensaje: { endsWith: final },
          },
          select: { id: true },
        });
        if (existe) {
          return false;
        }
        await tx.notificacion.create({ data: { ...aviso } });
        return true;
      }),

    pendientesAdmin: async (limite) => {
      const wherePagos = { estado: 'PENDIENTE_REVISION' } as const;
      const whereSolicitudes = { estado: 'PENDIENTE' } as const;
      const [pagos, totalComprobantes, solicitudes, totalSolicitudes] = await prisma.$transaction([
        prisma.pago.findMany({
          where: wherePagos,
          select: {
            id: true,
            monto: true,
            createdAt: true,
            pedido: {
              select: {
                cliente: { select: { nombre: true } },
                cotizacion: { select: { servicio: { select: { nombre: true } } } },
                solicitud: { select: { servicio: { select: { nombre: true } } } },
              },
            },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limite,
        }),
        prisma.pago.count({ where: wherePagos }),
        prisma.solicitud.findMany({
          where: whereSolicitudes,
          select: {
            id: true,
            createdAt: true,
            cliente: { select: { nombre: true } },
            servicio: { select: { nombre: true } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: limite,
        }),
        prisma.solicitud.count({ where: whereSolicitudes }),
      ]);
      return {
        comprobantes: pagos.map((pago) => ({
          id: pago.id,
          cliente: pago.pedido.cliente.nombre,
          servicio:
            pago.pedido.cotizacion?.servicio.nombre ??
            pago.pedido.solicitud?.servicio?.nombre ??
            null,
          monto: pago.monto.toFixed(2),
          creadoEn: pago.createdAt,
        })),
        totalComprobantes,
        solicitudes: solicitudes.map((solicitud) => ({
          id: solicitud.id,
          cliente: solicitud.cliente.nombre,
          servicio: solicitud.servicio?.nombre ?? null,
          monto: null,
          creadoEn: solicitud.createdAt,
        })),
        totalSolicitudes,
      };
    },
  };
}
