import type { PrismaClient } from '../../shared/database/prisma.js';
import { escribirConControl } from '../../shared/database/errores-prisma.js';
import {
  type CotizacionGuardada,
  mapearCotizacion,
  SELECCION_COTIZACION,
} from '../cotizaciones/cotizaciones.repository.js';
import type { EstadoCotizacion } from '../cotizaciones/cotizaciones.schemas.js';
import { bloquearPedido, cabeAbono, recalcularAgenda, sumasAbonos } from '../pagos/abonos.db.js';
import type { MetodoPago, PagoParaResumen } from '../pagos/calculo-pagos.js';
import type { EstadoSolicitud } from '../solicitudes/solicitudes.schemas.js';
import type { EstadoPedido, FiltroPedidosAdmin, FiltroPedidosCliente } from './pedidos.schemas.js';

/**
 * Acceso a datos de los pedidos (RF-12, RF-13, RF-14, RF-16; RNF-07). Sin reglas de negocio.
 *
 * - RN-05: las consultas del cliente filtran SIEMPRE por el `clienteId` del token (`where`).
 * - RN-02: `precioAcordado` se COPIA al crear el pedido y no hay ninguna escritura que lo cambie.
 * - Los cambios de estado son atómicos: `updateMany` con el estado de origen en el WHERE y la fila
 *   del historial en la MISMA transacción.
 */

export interface CambioHistorial {
  readonly id: string;
  readonly estadoAnterior: EstadoPedido | null;
  readonly estadoNuevo: EstadoPedido;
  readonly comentario: string | null;
  readonly fecha: Date;
  readonly usuario: { readonly id: string; readonly nombre: string };
}

export interface PedidoGuardado {
  readonly id: string;
  readonly clienteId: string;
  readonly cliente: {
    readonly id: string;
    readonly nombre: string;
    readonly email: string;
    readonly telefono: string | null;
  };
  readonly solicitud: {
    readonly id: string;
    readonly descripcion: string;
    readonly fechaDeseada: Date;
    readonly estado: EstadoSolicitud;
    readonly totalImagenes: number;
    readonly servicio: { readonly id: string; readonly nombre: string } | null;
  } | null;
  readonly cotizacion: CotizacionGuardada | null;
  readonly precioAcordado: string;
  readonly fechaInicio: Date;
  readonly fechaEntregaPrevista: Date;
  readonly duracionEstimadaDias: number;
  readonly estado: EstadoPedido;
  readonly notas: string | null;
  readonly entregadoEn: Date | null;
  /** Pagos (v1.1): anticipo fijado al crear el pedido (null en pedidos anteriores). */
  readonly porcentajeAnticipo: number | null;
  readonly montoAnticipo: string | null;
  /** RN-06 (propuesta): con valor, el pedido ocupa la agenda. */
  readonly anticipoConfirmadoEn: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly historial: CambioHistorial[];
  /** Pagos NO rechazados (para el resumen). */
  readonly pagos: PagoParaResumen[];
}

/** Parámetros de pago configurados por la administradora (null si aún no hay configuración). */
export interface ParametrosPago {
  readonly porcentajeAnticipo: number;
  readonly plazoAnticipoHoras: number | null;
}

/** Pago del saldo registrado al entregar (d4 del borrador v1.1), en la MISMA transacción. */
export interface PagoSaldoAlEntregar {
  readonly metodo: MetodoPago;
  readonly monto: string;
  readonly fechaPago: Date;
  readonly referencia: string | null;
  readonly registradoPorId: string;
  /** Momento de la entrega: la administradora lo revisa al registrarlo. */
  readonly revisadoEn: Date;
  /** Pedidos anteriores a los pagos: fija también el anticipo usado para calcular el saldo. */
  readonly fijarAnticipo: { readonly porcentaje: number; readonly monto: string } | null;
}

export type ResultadoCambioEstado =
  | 'aplicado'
  | 'estado-cambiado'
  | 'pago-duplicado'
  /** El último abono ya no cabe (otro abono simultáneo): no se aplica nada, ni el estado. */
  | 'pago-excede';

/** Revierte la transacción del cambio de estado cuando el último abono ya no cabe. */
class AbonoExcede extends Error {}

/** Lo que el servicio necesita saber de la cotización antes de convertirla (RF-12). */
export interface CotizacionParaConvertir {
  readonly id: string;
  readonly clienteId: string;
  readonly estado: EstadoCotizacion;
  readonly valorEstimado: string;
  readonly precioFinal: string | null;
  readonly solicitudId: string | null;
  readonly pedidoId: string | null;
}

export interface NuevoPedido {
  readonly clienteId: string;
  readonly cotizacionId: string;
  readonly solicitudId: string | null;
  readonly precioAcordado: string;
  readonly fechaInicio: Date;
  readonly fechaEntregaPrevista: Date;
  readonly duracionEstimadaDias: number;
  readonly notas: string | null;
  /** Anticipo FIJADO al crear (v1.1, como RN-02). */
  readonly porcentajeAnticipo: number;
  readonly montoAnticipo: string;
  /** Si el anticipo es 0.00 no hay nada que pagar: se da por confirmado al crear. */
  readonly anticipoConfirmadoEn: Date | null;
  /** Primera fila del historial (estadoAnterior null). */
  readonly usuarioId: string;
  readonly comentario: string | null;
}

export interface CambioEstadoPedido {
  readonly id: string;
  readonly desde: EstadoPedido;
  readonly hacia: EstadoPedido;
  readonly usuarioId: string;
  readonly comentario: string | null;
  /** Solo al pasar a ENTREGADO (RF-23). */
  readonly entregadoEn?: Date;
  /** Solo al pasar a ENTREGADO, si la administradora indica el pago final. */
  readonly pagoSaldo?: PagoSaldoAlEntregar;
}

export interface EdicionPedido {
  readonly fechaInicio: Date;
  readonly fechaEntregaPrevista: Date;
  readonly duracionEstimadaDias: number;
  readonly notas?: string | null;
}

export interface PedidosRepository {
  obtenerCotizacionParaConvertir(cotizacionId: string): Promise<CotizacionParaConvertir | null>;
  /** Crea el pedido y su primera fila de historial. `null` si la cotización ya tiene pedido. */
  crear(datos: NuevoPedido): Promise<string | null>;
  listar(
    clienteId: string | null,
    filtro: FiltroPedidosCliente & Partial<FiltroPedidosAdmin>,
  ): Promise<{ filas: PedidoGuardado[]; total: number }>;
  /** `clienteId` null = cualquiera (administradora); si no, solo si es suyo (RN-05). */
  obtener(id: string, clienteId: string | null): Promise<PedidoGuardado | null>;
  /**
   * 'estado-cambiado' si el pedido ya no estaba en `desde`; 'pago-duplicado' si el pago del saldo
   * choca con un índice único (no se aplica nada).
   */
  cambiarEstado(cambio: CambioEstadoPedido): Promise<ResultadoCambioEstado>;
  /** true si se aplicó; false si el pedido ya está en un estado final (o no existe). */
  editar(id: string, finales: readonly EstadoPedido[], datos: EdicionPedido): Promise<boolean>;
  /** Porcentaje y plazo del anticipo configurados (null si no hay configuración de pagos). */
  obtenerParametrosPago(): Promise<ParametrosPago | null>;
  /** ¿Hay un pago NO rechazado con esta referencia (normalizada)? */
  referenciaEnUso(referencia: string): Promise<boolean>;
}

type Decimal = { toFixed(decimales: number): string };

const SELECCION = {
  id: true,
  clienteId: true,
  cliente: { select: { id: true, nombre: true, email: true, telefono: true } },
  solicitud: {
    select: {
      id: true,
      descripcion: true,
      fechaDeseada: true,
      estado: true,
      servicio: { select: { id: true, nombre: true } },
      _count: { select: { imagenes: true } },
    },
  },
  cotizacion: { select: SELECCION_COTIZACION },
  precioAcordado: true,
  fechaInicioPrevista: true,
  fechaEntregaPrevista: true,
  duracionEstimadaDias: true,
  estado: true,
  notas: true,
  entregadoEn: true,
  porcentajeAnticipo: true,
  montoAnticipo: true,
  anticipoConfirmadoEn: true,
  createdAt: true,
  updatedAt: true,
  pagos: {
    where: { estado: { not: 'RECHAZADO' as const } },
    select: { tipo: true, estado: true, monto: true },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
  historial: {
    select: {
      id: true,
      estadoAnterior: true,
      estadoNuevo: true,
      comentario: true,
      fecha: true,
      usuario: { select: { id: true, nombre: true } },
    },
    orderBy: [{ fecha: 'asc' as const }, { id: 'asc' as const }],
  },
};

interface FilaPedido {
  id: string;
  clienteId: string;
  cliente: PedidoGuardado['cliente'];
  solicitud: {
    id: string;
    descripcion: string;
    fechaDeseada: Date;
    estado: EstadoSolicitud;
    servicio: { id: string; nombre: string } | null;
    _count: { imagenes: number };
  } | null;
  cotizacion: Parameters<typeof mapearCotizacion>[0] | null;
  precioAcordado: Decimal;
  fechaInicioPrevista: Date;
  fechaEntregaPrevista: Date;
  duracionEstimadaDias: number;
  estado: EstadoPedido;
  notas: string | null;
  entregadoEn: Date | null;
  porcentajeAnticipo: number | null;
  montoAnticipo: Decimal | null;
  anticipoConfirmadoEn: Date | null;
  createdAt: Date;
  updatedAt: Date;
  historial: CambioHistorial[];
  pagos: { tipo: PagoParaResumen['tipo']; estado: PagoParaResumen['estado']; monto: Decimal }[];
}

export function mapearPedido(fila: FilaPedido): PedidoGuardado {
  const { solicitud } = fila;
  return {
    id: fila.id,
    clienteId: fila.clienteId,
    cliente: { ...fila.cliente },
    solicitud: solicitud
      ? {
          id: solicitud.id,
          descripcion: solicitud.descripcion,
          fechaDeseada: solicitud.fechaDeseada,
          estado: solicitud.estado,
          totalImagenes: solicitud._count.imagenes,
          servicio: solicitud.servicio ? { ...solicitud.servicio } : null,
        }
      : null,
    cotizacion: fila.cotizacion ? mapearCotizacion(fila.cotizacion) : null,
    precioAcordado: fila.precioAcordado.toFixed(2),
    fechaInicio: fila.fechaInicioPrevista,
    fechaEntregaPrevista: fila.fechaEntregaPrevista,
    duracionEstimadaDias: fila.duracionEstimadaDias,
    estado: fila.estado,
    notas: fila.notas,
    entregadoEn: fila.entregadoEn,
    porcentajeAnticipo: fila.porcentajeAnticipo,
    montoAnticipo: fila.montoAnticipo === null ? null : fila.montoAnticipo.toFixed(2),
    anticipoConfirmadoEn: fila.anticipoConfirmadoEn,
    createdAt: fila.createdAt,
    updatedAt: fila.updatedAt,
    historial: fila.historial.map((cambio) => ({ ...cambio, usuario: { ...cambio.usuario } })),
    pagos: fila.pagos.map((pago) => ({
      tipo: pago.tipo,
      estado: pago.estado,
      monto: pago.monto.toFixed(2),
    })),
  };
}

export function crearPedidosRepository(prisma: PrismaClient): PedidosRepository {
  return {
    obtenerCotizacionParaConvertir: async (cotizacionId) => {
      const fila = await prisma.cotizacion.findUnique({
        where: { id: cotizacionId },
        select: {
          id: true,
          clienteId: true,
          estado: true,
          valorEstimado: true,
          precioFinal: true,
          solicitud: { select: { id: true } },
          pedido: { select: { id: true } },
        },
      });
      if (!fila) {
        return null;
      }
      return {
        id: fila.id,
        clienteId: fila.clienteId,
        estado: fila.estado,
        valorEstimado: fila.valorEstimado.toFixed(2),
        precioFinal: fila.precioFinal === null ? null : fila.precioFinal.toFixed(2),
        solicitudId: fila.solicitud?.id ?? null,
        pedidoId: fila.pedido?.id ?? null,
      };
    },

    crear: async ({ usuarioId, comentario, fechaInicio, ...datos }) => {
      // Una sola sentencia anidada (pedido + historial): Prisma la ejecuta en una transacción.
      // Los índices únicos de cotizacion_id y solicitud_id impiden un segundo pedido aunque dos
      // peticiones lleguen a la vez: la segunda recibe P2002 → null.
      const resultado = await escribirConControl(() =>
        prisma.pedido.create({
          data: {
            ...datos,
            fechaInicioPrevista: fechaInicio,
            estado: 'PENDIENTE',
            historial: {
              create: { estadoAnterior: null, estadoNuevo: 'PENDIENTE', usuarioId, comentario },
            },
          },
          select: { id: true },
        }),
      );
      return resultado.ok ? resultado.valor.id : null;
    },

    listar: async (clienteId, { pagina, porPagina, estado, entregaDesde, entregaHasta }) => {
      const rango = {
        ...(entregaDesde ? { gte: new Date(`${entregaDesde}T00:00:00.000Z`) } : {}),
        ...(entregaHasta ? { lte: new Date(`${entregaHasta}T00:00:00.000Z`) } : {}),
      };
      const where = {
        ...(clienteId === null ? {} : { clienteId }),
        ...(estado ? { estado } : {}),
        ...(entregaDesde || entregaHasta ? { fechaEntregaPrevista: rango } : {}),
      };
      // La administradora planifica por fecha de entrega; el cliente ve primero lo más reciente.
      const orderBy =
        clienteId === null
          ? [
              { fechaEntregaPrevista: 'asc' as const },
              { createdAt: 'desc' as const },
              { id: 'asc' as const },
            ]
          : [{ createdAt: 'desc' as const }, { id: 'asc' as const }];
      const [filas, total] = await prisma.$transaction([
        prisma.pedido.findMany({
          where,
          select: SELECCION,
          orderBy,
          skip: (pagina - 1) * porPagina,
          take: porPagina,
        }),
        prisma.pedido.count({ where }),
      ]);
      return { filas: filas.map(mapearPedido), total };
    },

    obtener: async (id, clienteId) => {
      const fila = await prisma.pedido.findFirst({
        where: { id, ...(clienteId === null ? {} : { clienteId }) },
        select: SELECCION,
      });
      return fila ? mapearPedido(fila) : null;
    },

    cambiarEstado: async ({ id, desde, hacia, usuarioId, comentario, entregadoEn, pagoSaldo }) => {
      let resultado;
      try {
        resultado = await escribirConControl(() =>
          prisma.$transaction(async (tx) => {
            if (pagoSaldo) {
              // Abonos (4.8a): el pedido se bloquea antes de comprobar el tope del último abono.
              await bloquearPedido(tx, id);
            }
            const { count } = await tx.pedido.updateMany({
              where: { id, estado: desde },
              data: { estado: hacia, ...(entregadoEn ? { entregadoEn } : {}) },
            });
            if (count !== 1) {
              return false;
            }
            await tx.historialEstadoPedido.create({
              data: {
                pedidoId: id,
                estadoAnterior: desde,
                estadoNuevo: hacia,
                usuarioId,
                comentario,
              },
            });
            if (pagoSaldo) {
              const { fijarAnticipo, registradoPorId, ...pago } = pagoSaldo;
              if (fijarAnticipo) {
                await tx.pedido.updateMany({
                  where: { id, montoAnticipo: null },
                  data: {
                    porcentajeAnticipo: fijarAnticipo.porcentaje,
                    montoAnticipo: fijarAnticipo.monto,
                  },
                });
              }
              // Tope con el pedido bloqueado: si otro abono ocupó lo que faltaba, se revierte TODO.
              const sumas = await sumasAbonos(tx, id);
              if (!sumas || !cabeAbono(sumas, pago.monto)) {
                throw new AbonoExcede();
              }
              // El índice único de la referencia vigente impide repetirla: P2002 revierte TAMBIÉN
              // el cambio de estado.
              await tx.pago.create({
                data: {
                  ...pago,
                  pedidoId: id,
                  tipo: 'ABONO',
                  estado: 'CONFIRMADO',
                  comentario,
                  registradoPorId,
                  revisadoPorId: registradoPorId,
                  tipoVigente: null,
                  referenciaVigente: pago.referencia,
                },
              });
              await recalcularAgenda(tx, id, pago.revisadoEn);
            }
            return true;
          }),
        );
      } catch (error) {
        if (error instanceof AbonoExcede) {
          return 'pago-excede';
        }
        throw error;
      }
      if (!resultado.ok) {
        return 'pago-duplicado';
      }
      return resultado.valor ? 'aplicado' : 'estado-cambiado';
    },

    editar: async (id, finales, { fechaInicio, ...datos }) => {
      const { count } = await prisma.pedido.updateMany({
        where: { id, estado: { notIn: [...finales] } },
        data: { ...datos, fechaInicioPrevista: fechaInicio },
      });
      return count === 1;
    },

    obtenerParametrosPago: async () => {
      const fila = await prisma.configuracionPagos.findUnique({
        where: { id: 1 },
        select: { porcentajeAnticipo: true, plazoAnticipoHoras: true },
      });
      return fila ? { ...fila } : null;
    },

    referenciaEnUso: async (referencia) =>
      (await prisma.pago.count({ where: { referenciaVigente: referencia } })) > 0,
  };
}
