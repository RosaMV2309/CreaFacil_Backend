import { dinero } from '../pagos/calculo-pagos.js';
import type { EstadoPedido } from '../pedidos/pedidos.schemas.js';

/**
 * Avisos dentro de la app (6.1, RF-20). Este archivo tiene:
 * - Los TEXTOS de cada aviso (funciones puras, en español claro y corto).
 * - El {@link Avisador}: guarda el aviso SIN romper la operación principal.
 *
 * DECISIÓN: el aviso se guarda DESPUÉS de que la operación (enviar la cotización, crear el pedido,
 * cambiar el estado, revisar el abono…) se haya confirmado, fuera de su transacción. Si guardarlo
 * falla, se registra con `avisar` (console.warn) y la operación responde igual: perder un aviso es
 * mucho menos grave que deshacer un pedido o un pago. FCM (RNF-09) queda para después.
 */

export const TIPOS_AVISO = [
  'COTIZACION_DISPONIBLE',
  'PEDIDO_ACEPTADO',
  'CAMBIO_ESTADO_PEDIDO',
  'ENTREGA_PROXIMA',
  'ABONO_CONFIRMADO',
  'ABONO_RECHAZADO',
] as const;
export type TipoAviso = (typeof TIPOS_AVISO)[number];

/** Aviso listo para guardar, siempre para el CLIENTE dueño del objeto (RN-05). */
export interface NuevoAviso {
  readonly usuarioId: string;
  readonly tipo: TipoAviso;
  readonly titulo: string;
  readonly mensaje: string;
  /** Id de la cotización (COTIZACION_DISPONIBLE) o del pedido (el resto). */
  readonly referenciaId: string;
}

/** Pantalla de la app a la que lleva el aviso. */
export interface DestinoAviso {
  readonly tipo: 'COTIZACION' | 'PEDIDO';
  readonly id: string;
}

/** Destino del aviso según su tipo. Función pura. */
export function destinoDe(tipo: TipoAviso, referenciaId: string | null): DestinoAviso | null {
  if (referenciaId === null) {
    return null;
  }
  return { tipo: tipo === 'COTIZACION_DISPONIBLE' ? 'COTIZACION' : 'PEDIDO', id: referenciaId };
}

/** «2026-12-24» → «24/12/2026». */
export const fechaLocal = (fecha: string): string => fecha.split('-').reverse().join('/');

/** « de «Mural»» o «» si el pedido no tiene servicio. */
const deServicio = (servicio: string | null) => (servicio ? ` de «${servicio}»` : '');

export const NOMBRE_ESTADO_AVISO: Readonly<Record<EstadoPedido, string>> = {
  PENDIENTE: 'pendiente',
  EN_PROCESO: 'en proceso',
  LISTO: 'listo',
  ENTREGADO: 'entregado',
  CANCELADO: 'cancelado',
};

export function avisoCotizacionDisponible(datos: {
  clienteId: string;
  cotizacionId: string;
  servicio: string;
  valorEstimado: string;
  precioFinal: string | null;
}): NuevoAviso {
  // RN-01: si no hay precio final confirmado, el valor sigue siendo estimado.
  const precio =
    datos.precioFinal === null
      ? `valor estimado ${dinero(datos.valorEstimado)} (precio por confirmar)`
      : `precio ${dinero(datos.precioFinal)}`;
  return {
    usuarioId: datos.clienteId,
    tipo: 'COTIZACION_DISPONIBLE',
    titulo: 'Tu cotización está lista',
    mensaje: `La cotización${deServicio(datos.servicio)} ya está disponible: ${precio}. Revísala para aceptarla o rechazarla.`,
    referenciaId: datos.cotizacionId,
  };
}

export function avisoPedidoAceptado(datos: {
  clienteId: string;
  pedidoId: string;
  servicio: string | null;
  precioAcordado: string;
  fechaEntregaPrevista: string;
}): NuevoAviso {
  return {
    usuarioId: datos.clienteId,
    tipo: 'PEDIDO_ACEPTADO',
    titulo: 'Tu pedido fue registrado',
    mensaje: `Tu pedido${deServicio(datos.servicio)} quedó registrado por ${dinero(datos.precioAcordado)}, con entrega prevista para el ${fechaLocal(datos.fechaEntregaPrevista)}.`,
    referenciaId: datos.pedidoId,
  };
}

export function avisoCambioEstado(datos: {
  clienteId: string;
  pedidoId: string;
  servicio: string | null;
  estado: EstadoPedido;
  comentario: string | null;
}): NuevoAviso {
  const estado = NOMBRE_ESTADO_AVISO[datos.estado];
  const comentario = datos.comentario ? ` Comentario: «${datos.comentario}».` : '';
  return {
    usuarioId: datos.clienteId,
    tipo: 'CAMBIO_ESTADO_PEDIDO',
    titulo: `Tu pedido está ${estado}`,
    mensaje: `Tu pedido${deServicio(datos.servicio)} pasó a «${estado}».${comentario}`,
    referenciaId: datos.pedidoId,
  };
}

const COMO_SE_PAGO = { EFECTIVO: 'en efectivo', TRANSFERENCIA: 'por transferencia' } as const;

/**
 * Abono confirmado: al revisar un comprobante (`registradoPorAdmin: null`) o cuando la
 * administradora registra el pago (efectivo o transferencia).
 */
export function avisoAbonoConfirmado(datos: {
  clienteId: string;
  pedidoId: string;
  monto: string;
  registradoPorAdmin: 'EFECTIVO' | 'TRANSFERENCIA' | null;
}): NuevoAviso {
  const mensaje =
    datos.registradoPorAdmin === null
      ? `Confirmamos tu abono de ${dinero(datos.monto)}. Ya cuenta en el pago de tu pedido.`
      : `Registramos tu abono de ${dinero(datos.monto)} ${COMO_SE_PAGO[datos.registradoPorAdmin]}. Ya cuenta en el pago de tu pedido.`;
  return {
    usuarioId: datos.clienteId,
    tipo: 'ABONO_CONFIRMADO',
    titulo: 'Abono confirmado',
    mensaje,
    referenciaId: datos.pedidoId,
  };
}

export function avisoAbonoRechazado(datos: {
  clienteId: string;
  pedidoId: string;
  monto: string;
  motivo: string;
}): NuevoAviso {
  return {
    usuarioId: datos.clienteId,
    tipo: 'ABONO_RECHAZADO',
    titulo: 'Abono rechazado',
    mensaje: `No pudimos confirmar tu abono de ${dinero(datos.monto)}. Motivo: «${datos.motivo}». Puedes subir otro comprobante o escribirnos por WhatsApp.`,
    referenciaId: datos.pedidoId,
  };
}

/**
 * Final del mensaje de entrega próxima: identifica la FECHA avisada. Sirve para no repetir el aviso
 * (uno por pedido y fecha de entrega); si la fecha cambia, se avisa de la nueva.
 */
export const finalEntregaProxima = (fecha: string): string => `${fechaLocal(fecha)}.`;

/** Aviso de entrega próxima. `dias` = días que faltan (0 = hoy). Función pura. */
export function avisoEntregaProxima(datos: {
  clienteId: string;
  pedidoId: string;
  servicio: string | null;
  fechaEntregaPrevista: string;
  dias: number;
}): NuevoAviso {
  const cuando =
    datos.dias === 0 ? 'hoy' : datos.dias === 1 ? 'mañana' : `dentro de ${String(datos.dias)} días`;
  return {
    usuarioId: datos.clienteId,
    tipo: 'ENTREGA_PROXIMA',
    titulo: 'Tu entrega se acerca',
    mensaje: `La entrega de tu pedido${deServicio(datos.servicio)} está prevista para ${cuando}, ${finalEntregaProxima(datos.fechaEntregaPrevista)}`,
    referenciaId: datos.pedidoId,
  };
}

/** Guarda avisos. `notificar` NUNCA rechaza: si falla, lo registra y sigue. */
export interface Avisador {
  notificar(aviso: NuevoAviso): Promise<void>;
}

/** Sin avisos (pruebas unitarias de otros módulos). */
export const SIN_AVISOS: Avisador = { notificar: () => Promise.resolve() };

export function crearAvisador({
  guardar,
  avisar = (mensaje, error) => {
    console.warn(mensaje, error);
  },
}: {
  guardar: (aviso: NuevoAviso) => Promise<unknown>;
  avisar?: (mensaje: string, error: unknown) => void;
}): Avisador {
  return {
    notificar: async (aviso) => {
      try {
        await guardar(aviso);
      } catch (error) {
        avisar(`No se pudo guardar el aviso ${aviso.tipo} de ${aviso.referenciaId}.`, error);
      }
    },
  };
}
