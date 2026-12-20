import type { PrismaClient } from '../../shared/database/prisma.js';
import { escribirConControl } from '../../shared/database/errores-prisma.js';
import { bloquearPedido, cabeAbono, recalcularAgenda, sumasAbonos } from './abonos.db.js';
import type { EstadoPedido } from '../pedidos/pedidos.schemas.js';
import type { EstadoPago, MetodoPago, TipoCuenta, TipoPago } from './calculo-pagos.js';
import type { DatosConfiguracionPagos, FiltroPagos } from './pagos.schemas.js';

/**
 * Acceso a datos de los pagos (borrador DERCAS v1.1; RNF-07). Sin reglas de negocio.
 *
 * - RN-05: las consultas del cliente filtran SIEMPRE por el `clienteId` del token.
 * - Duplicados: los índices únicos de `referencia_vigente` y `hash_vigente` los bloquean también
 *   con peticiones simultáneas (P2002).
 * - Abonos (4.8a): registrar, confirmar y rechazar BLOQUEAN el pedido; el tope (nunca pagar más
 *   de lo que falta) se comprueba con el pedido bloqueado y después se recalcula la agenda (RN-06).
 * - Confirmar y rechazar son atómicos: `updateMany` con el estado de origen en el WHERE.
 */

type Decimal = { toFixed(decimales: number): string };

export interface ConfiguracionPagosGuardada {
  readonly banco: string;
  readonly tipoCuenta: TipoCuenta;
  readonly numeroCuenta: string;
  readonly titular: string;
  readonly cedulaTitular: string;
  readonly porcentajeAnticipo: number;
  readonly plazoAnticipoHoras: number | null;
  readonly politicaDevolucion: string | null;
  readonly actualizadaPor: { readonly id: string; readonly nombre: string } | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface PagoGuardado {
  readonly id: string;
  readonly pedidoId: string;
  readonly tipo: TipoPago;
  readonly metodo: MetodoPago;
  readonly monto: string;
  readonly estado: EstadoPago;
  readonly referencia: string | null;
  readonly claveComprobante: string | null;
  readonly fechaPago: Date;
  readonly comentario: string | null;
  readonly motivoRechazo: string | null;
  readonly registradoPor: { readonly id: string; readonly nombre: string };
  readonly revisadoPor: { readonly id: string; readonly nombre: string } | null;
  readonly revisadoEn: Date | null;
  readonly createdAt: Date;
}

/** Pago con su pedido y su cliente (bandeja de la administradora). */
export interface PagoConPedido extends PagoGuardado {
  readonly pedido: {
    readonly id: string;
    readonly clienteId: string;
    readonly estado: EstadoPedido;
    readonly precioAcordado: string;
  };
  readonly cliente: {
    readonly id: string;
    readonly nombre: string;
    readonly email: string;
    readonly telefono: string | null;
  };
}

export interface PedidoParaPago {
  readonly id: string;
  readonly clienteId: string;
  readonly cliente: PagoConPedido['cliente'];
  readonly estado: EstadoPedido;
  readonly precioAcordado: string;
  readonly porcentajeAnticipo: number | null;
  readonly montoAnticipo: string | null;
  readonly anticipoConfirmadoEn: Date | null;
  /** Fechas previstas (AAAA-MM-DD): para el aviso de agenda al confirmar el anticipo (RF-18). */
  readonly fechaInicio: string;
  readonly fechaEntregaPrevista: string;
  readonly createdAt: Date;
  /** TODOS sus pagos (también los rechazados), del más antiguo al más reciente. */
  readonly pagos: PagoGuardado[];
}

export interface NuevoPago {
  readonly pedidoId: string;
  readonly tipo: TipoPago;
  readonly metodo: MetodoPago;
  readonly monto: string;
  readonly estado: 'PENDIENTE_REVISION' | 'CONFIRMADO';
  readonly referencia: string | null;
  readonly hashComprobante: string | null;
  readonly claveComprobante: string | null;
  readonly fechaPago: Date;
  readonly comentario: string | null;
  readonly registradoPorId: string;
  /** Solo si se registra ya CONFIRMADO (efectivo o transferencia de la administradora). */
  readonly revisadoEn: Date | null;
  /** Pedidos anteriores a los pagos: fija su anticipo en la misma transacción. */
  readonly fijarAnticipo: { readonly porcentaje: number; readonly monto: string } | null;
}

export type ResultadoRegistro =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly motivo: 'duplicado' | 'excede' };

export interface PagosRepository {
  obtenerConfiguracion(): Promise<ConfiguracionPagosGuardada | null>;
  guardarConfiguracion(
    adminId: string,
    datos: DatosConfiguracionPagos,
  ): Promise<ConfiguracionPagosGuardada>;
  /** `clienteId` null = cualquiera (administradora); si no, solo si es suyo (RN-05). */
  obtenerPedido(id: string, clienteId: string | null): Promise<PedidoParaPago | null>;
  /** ¿Hay pagos NO rechazados con esta referencia o con este archivo? */
  buscarDuplicados(
    referencia: string | null,
    hash: string | null,
  ): Promise<{ referencia: boolean; hash: boolean }>;
  /**
   * Crea el abono con el pedido bloqueado. `excede` si ya no cabe (otro abono simultáneo ocupó
   * el hueco); `duplicado` si choca con un índice único (referencia o archivo repetidos).
   */
  registrar(pago: NuevoPago): Promise<ResultadoRegistro>;
  obtenerPago(id: string): Promise<PagoConPedido | null>;
  /** true si se aplicó; false si el pago ya no estaba PENDIENTE_REVISION. */
  confirmar(id: string, adminId: string, ahora: Date): Promise<boolean>;
  rechazar(id: string, adminId: string, motivo: string, ahora: Date): Promise<boolean>;
  listar(filtro: FiltroPagos): Promise<{ filas: PagoConPedido[]; total: number }>;
}

const SELECCION_PAGO = {
  id: true,
  pedidoId: true,
  tipo: true,
  metodo: true,
  monto: true,
  estado: true,
  referencia: true,
  claveComprobante: true,
  fechaPago: true,
  comentario: true,
  motivoRechazo: true,
  registradoPor: { select: { id: true, nombre: true } },
  revisadoPor: { select: { id: true, nombre: true } },
  revisadoEn: true,
  createdAt: true,
} as const;

const SELECCION_CLIENTE = { select: { id: true, nombre: true, email: true, telefono: true } };

interface FilaPago {
  id: string;
  pedidoId: string;
  tipo: TipoPago;
  metodo: MetodoPago;
  monto: Decimal;
  estado: EstadoPago;
  referencia: string | null;
  claveComprobante: string | null;
  fechaPago: Date;
  comentario: string | null;
  motivoRechazo: string | null;
  registradoPor: { id: string; nombre: string };
  revisadoPor: { id: string; nombre: string } | null;
  revisadoEn: Date | null;
  createdAt: Date;
}

function mapearPago(fila: FilaPago): PagoGuardado {
  return {
    ...fila,
    monto: fila.monto.toFixed(2),
    registradoPor: { ...fila.registradoPor },
    revisadoPor: fila.revisadoPor ? { ...fila.revisadoPor } : null,
  };
}

interface FilaPagoConPedido extends FilaPago {
  pedido: {
    id: string;
    clienteId: string;
    estado: EstadoPedido;
    precioAcordado: Decimal;
    cliente: PagoConPedido['cliente'];
  };
}

function mapearPagoConPedido({ pedido, ...fila }: FilaPagoConPedido): PagoConPedido {
  return {
    ...mapearPago(fila),
    pedido: {
      id: pedido.id,
      clienteId: pedido.clienteId,
      estado: pedido.estado,
      precioAcordado: pedido.precioAcordado.toFixed(2),
    },
    cliente: { ...pedido.cliente },
  };
}

const SELECCION_CON_PEDIDO = {
  ...SELECCION_PAGO,
  pedido: {
    select: {
      id: true,
      clienteId: true,
      estado: true,
      precioAcordado: true,
      cliente: SELECCION_CLIENTE,
    },
  },
} as const;

const SELECCION_CONFIGURACION = {
  banco: true,
  tipoCuenta: true,
  numeroCuenta: true,
  titular: true,
  cedulaTitular: true,
  porcentajeAnticipo: true,
  plazoAnticipoHoras: true,
  politicaDevolucion: true,
  actualizadaPor: { select: { id: true, nombre: true } },
  createdAt: true,
  updatedAt: true,
} as const;

function mapearConfiguracion(
  fila: Omit<ConfiguracionPagosGuardada, 'actualizadaPor'> & {
    actualizadaPor: { id: string; nombre: string } | null;
  },
): ConfiguracionPagosGuardada {
  return { ...fila, actualizadaPor: fila.actualizadaPor ? { ...fila.actualizadaPor } : null };
}

export function crearPagosRepository(prisma: PrismaClient): PagosRepository {
  return {
    obtenerConfiguracion: async () => {
      const fila = await prisma.configuracionPagos.findUnique({
        where: { id: 1 },
        select: SELECCION_CONFIGURACION,
      });
      return fila ? mapearConfiguracion(fila) : null;
    },

    guardarConfiguracion: async (adminId, datos) => {
      // Una sola fila (id = 1): se crea la primera vez y después se reemplaza.
      const fila = await prisma.configuracionPagos.upsert({
        where: { id: 1 },
        create: { id: 1, ...datos, actualizadaPorId: adminId },
        update: { ...datos, actualizadaPorId: adminId },
        select: SELECCION_CONFIGURACION,
      });
      return mapearConfiguracion(fila);
    },

    obtenerPedido: async (id, clienteId) => {
      const fila = await prisma.pedido.findFirst({
        where: { id, ...(clienteId === null ? {} : { clienteId }) },
        select: {
          id: true,
          clienteId: true,
          cliente: SELECCION_CLIENTE,
          estado: true,
          precioAcordado: true,
          porcentajeAnticipo: true,
          montoAnticipo: true,
          anticipoConfirmadoEn: true,
          fechaInicioPrevista: true,
          fechaEntregaPrevista: true,
          createdAt: true,
          pagos: {
            select: SELECCION_PAGO,
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
      });
      if (!fila) {
        return null;
      }
      const { fechaInicioPrevista, fechaEntregaPrevista, ...resto } = fila;
      return {
        ...resto,
        fechaInicio: fechaInicioPrevista.toISOString().slice(0, 10),
        fechaEntregaPrevista: fechaEntregaPrevista.toISOString().slice(0, 10),
        cliente: { ...fila.cliente },
        precioAcordado: fila.precioAcordado.toFixed(2),
        montoAnticipo: fila.montoAnticipo === null ? null : fila.montoAnticipo.toFixed(2),
        pagos: fila.pagos.map(mapearPago),
      };
    },

    buscarDuplicados: async (referencia, hash) => {
      const [porReferencia, porHash] = await Promise.all([
        referencia === null ? 0 : prisma.pago.count({ where: { referenciaVigente: referencia } }),
        hash === null ? 0 : prisma.pago.count({ where: { hashVigente: hash } }),
      ]);
      return { referencia: porReferencia > 0, hash: porHash > 0 };
    },

    registrar: async ({ fijarAnticipo, revisadoEn, ...pago }) => {
      const resultado = await escribirConControl(() =>
        prisma.$transaction(async (tx): Promise<string | null> => {
          await bloquearPedido(tx, pago.pedidoId);
          if (fijarAnticipo) {
            await tx.pedido.updateMany({
              where: { id: pago.pedidoId, montoAnticipo: null },
              data: {
                porcentajeAnticipo: fijarAnticipo.porcentaje,
                montoAnticipo: fijarAnticipo.monto,
              },
            });
          }
          // Tope con el pedido BLOQUEADO: un abono simultáneo ya está contado aquí.
          const sumas = await sumasAbonos(tx, pago.pedidoId);
          if (!sumas || !cabeAbono(sumas, pago.monto)) {
            return null;
          }
          const creado = await tx.pago.create({
            data: {
              ...pago,
              // Registrado ya CONFIRMADO (por la administradora): ella misma lo revisó.
              ...(revisadoEn ? { revisadoPorId: pago.registradoPorId, revisadoEn } : {}),
              tipoVigente: null,
              referenciaVigente: pago.referencia,
              hashVigente: pago.hashComprobante,
            },
            select: { id: true },
          });
          // RN-06 (ajustada): con los confirmados en el mínimo, el pedido ocupa la agenda.
          if (revisadoEn) {
            await recalcularAgenda(tx, pago.pedidoId, revisadoEn);
          }
          return creado.id;
        }),
      );
      if (!resultado.ok) {
        return { ok: false, motivo: 'duplicado' };
      }
      return resultado.valor === null
        ? { ok: false, motivo: 'excede' }
        : { ok: true, id: resultado.valor };
    },

    obtenerPago: async (id) => {
      const fila = await prisma.pago.findUnique({ where: { id }, select: SELECCION_CON_PEDIDO });
      return fila ? mapearPagoConPedido(fila) : null;
    },

    confirmar: (id, adminId, ahora) =>
      prisma.$transaction(async (tx) => {
        const pago = await tx.pago.findUnique({ where: { id }, select: { pedidoId: true } });
        if (!pago) {
          return false;
        }
        await bloquearPedido(tx, pago.pedidoId);
        const { count } = await tx.pago.updateMany({
          where: { id, estado: 'PENDIENTE_REVISION' },
          data: { estado: 'CONFIRMADO', revisadoPorId: adminId, revisadoEn: ahora },
        });
        // RN-06 (ajustada): ¿los confirmados alcanzan ya el mínimo?
        await recalcularAgenda(tx, pago.pedidoId, ahora);
        return count === 1;
      }),

    rechazar: (id, adminId, motivo, ahora) =>
      prisma.$transaction(async (tx) => {
        const pago = await tx.pago.findUnique({ where: { id }, select: { pedidoId: true } });
        if (!pago) {
          return false;
        }
        await bloquearPedido(tx, pago.pedidoId);
        // Al rechazar se liberan la referencia, el archivo y el tipo: el cliente puede volver a
        // enviar el comprobante correcto. El archivo se conserva como constancia.
        const { count } = await tx.pago.updateMany({
          where: { id, estado: 'PENDIENTE_REVISION' },
          data: {
            estado: 'RECHAZADO',
            motivoRechazo: motivo,
            revisadoPorId: adminId,
            revisadoEn: ahora,
            referenciaVigente: null,
            hashVigente: null,
            tipoVigente: null,
          },
        });
        // El saldo y el máximo se calculan al leer; la agenda se recalcula aquí (RN-06).
        await recalcularAgenda(tx, pago.pedidoId, ahora);
        return count === 1;
      }),

    listar: async ({ pagina, porPagina, estado, tipo }) => {
      const where = { ...(estado ? { estado } : {}), ...(tipo ? { tipo } : {}) };
      // La bandeja de revisión muestra primero lo más antiguo; el resto, lo más reciente.
      const orden = estado === 'PENDIENTE_REVISION' ? ('asc' as const) : ('desc' as const);
      const [filas, total] = await prisma.$transaction([
        prisma.pago.findMany({
          where,
          select: SELECCION_CON_PEDIDO,
          orderBy: [{ createdAt: orden }, { id: 'asc' }],
          skip: (pagina - 1) * porPagina,
          take: porPagina,
        }),
        prisma.pago.count({ where }),
      ]);
      return { filas: filas.map(mapearPagoConPedido), total };
    },
  };
}
