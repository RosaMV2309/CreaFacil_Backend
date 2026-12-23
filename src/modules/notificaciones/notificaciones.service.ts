import { AppError } from '../../shared/errors/index.js';
import { calcularPaginacion, type Paginado } from '../../shared/utils/consultas.js';
import { dinero } from '../pagos/calculo-pagos.js';
import { hoyEnZona, sumarDias } from '../solicitudes/solicitudes.service.js';
import {
  avisoEntregaProxima,
  type DestinoAviso,
  destinoDe,
  finalEntregaProxima,
  type TipoAviso,
} from './avisos.js';
import type {
  NotificacionGuardada,
  NotificacionesRepository,
  PendienteAdmin,
} from './notificaciones.repository.js';
import type { FiltroNotificaciones } from './notificaciones.schemas.js';

/**
 * Reglas de los avisos dentro de la app (6.1, RF-20, RN-05).
 *
 * - El cliente solo ve, cuenta y marca SUS avisos (el id sale del token; ajeno → 404).
 * - ENTREGA_PROXIMA (sin cron): al consultar los avisos (lista o contador) se generan los de SUS
 *   pedidos activos con entrega entre hoy y hoy + AVISO_ENTREGA_DIAS (días de Ecuador). Uno por
 *   pedido y fecha de entrega (idempotente); si la fecha cambia, se avisa de la nueva. El script
 *   `npm run avisos:entrega-proxima` hace lo mismo para todos los clientes.
 * - Si generar los avisos de entrega falla, la consulta responde igual (se registra con `avisar`).
 */

export const MENSAJE_NOTIFICACION_NO_EXISTE = 'La notificación no existe.';
export const AVISO_ENTREGA_DIAS_POR_DEFECTO = 2;

export interface VistaNotificacion {
  readonly id: string;
  readonly tipo: TipoAviso;
  readonly titulo: string;
  readonly mensaje: string;
  readonly leida: boolean;
  readonly leidaEn: string | null;
  readonly referenciaId: string | null;
  /** Pantalla de la app a la que lleva (`null` si no hay referencia). */
  readonly destino: DestinoAviso | null;
  readonly creadaEn: string;
}

export type ListaNotificaciones = Paginado<VistaNotificacion> & { readonly noLeidas: number };

export interface ResultadoEntregaProxima {
  /** Pedidos activos con la entrega dentro de la ventana. */
  readonly revisados: number;
  /** Avisos nuevos creados. */
  readonly creados: number;
}

/** Aviso calculado para la administradora (no se guarda: refleja lo pendiente ahora). */
export interface PendienteVista {
  readonly tipo: 'COMPROBANTE_POR_REVISAR' | 'SOLICITUD_NUEVA';
  readonly titulo: string;
  readonly mensaje: string;
  readonly referenciaId: string;
  readonly destino: { readonly tipo: 'PAGO' | 'SOLICITUD'; readonly id: string };
  readonly creadaEn: string;
}

export interface PendientesAdminVista {
  readonly total: number;
  readonly comprobantesPorRevisar: number;
  readonly solicitudesPendientes: number;
  readonly datos: PendienteVista[];
}

export interface NotificacionesService {
  listar(usuarioId: string, filtro: FiltroNotificaciones): Promise<ListaNotificaciones>;
  contador(usuarioId: string): Promise<{ noLeidas: number }>;
  marcarLeida(
    usuarioId: string,
    id: string,
  ): Promise<{ notificacion: VistaNotificacion; noLeidas: number }>;
  marcarTodas(usuarioId: string): Promise<{ marcadas: number; noLeidas: number }>;
  /** Genera los avisos de entrega próxima de un cliente (o de todos con `null`). */
  generarEntregaProxima(clienteId: string | null): Promise<ResultadoEntregaProxima>;
  pendientesAdmin(limite: number): Promise<PendientesAdminVista>;
}

export interface DependenciasNotificaciones {
  readonly repositorio: NotificacionesRepository;
  /** AVISO_ENTREGA_DIAS: días de antelación del aviso de entrega próxima. */
  readonly diasEntrega?: number;
  readonly ahora?: () => Date;
  readonly avisar?: (mensaje: string, error: unknown) => void;
}

export function aVista(n: NotificacionGuardada): VistaNotificacion {
  return {
    id: n.id,
    tipo: n.tipo,
    titulo: n.titulo,
    mensaje: n.mensaje,
    leida: n.leida,
    leidaEn: n.leidaEn === null ? null : n.leidaEn.toISOString(),
    referenciaId: n.referenciaId,
    destino: destinoDe(n.tipo, n.referenciaId),
    creadaEn: n.createdAt.toISOString(),
  };
}

/** Días entre dos fechas AAAA-MM-DD. Función pura. */
export const diasEntre = (desde: string, hasta: string): number =>
  Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / 86_400_000);

const deServicio = (servicio: string | null) => (servicio ? ` de «${servicio}»` : '');

function comprobante(p: PendienteAdmin): PendienteVista {
  return {
    tipo: 'COMPROBANTE_POR_REVISAR',
    titulo: 'Comprobante por revisar',
    mensaje: `${p.cliente} subió un abono de ${dinero(p.monto ?? '0.00')} del pedido${deServicio(p.servicio)}.`,
    referenciaId: p.id,
    destino: { tipo: 'PAGO', id: p.id },
    creadaEn: p.creadoEn.toISOString(),
  };
}

function solicitud(p: PendienteAdmin): PendienteVista {
  return {
    tipo: 'SOLICITUD_NUEVA',
    titulo: 'Solicitud por responder',
    mensaje: `${p.cliente} envió una solicitud${deServicio(p.servicio)}.`,
    referenciaId: p.id,
    destino: { tipo: 'SOLICITUD', id: p.id },
    creadaEn: p.creadoEn.toISOString(),
  };
}

export function crearNotificacionesService({
  repositorio,
  diasEntrega = AVISO_ENTREGA_DIAS_POR_DEFECTO,
  ahora = () => new Date(),
  avisar = (mensaje, error) => {
    console.warn(mensaje, error);
  },
}: DependenciasNotificaciones): NotificacionesService {
  async function generarEntregaProxima(clienteId: string | null): Promise<ResultadoEntregaProxima> {
    const hoy = hoyEnZona(ahora());
    const pedidos = await repositorio.pedidosEntregaProxima(
      hoy,
      sumarDias(hoy, diasEntrega),
      clienteId,
    );
    let creados = 0;
    for (const pedido of pedidos) {
      const aviso = avisoEntregaProxima({
        clienteId: pedido.clienteId,
        pedidoId: pedido.id,
        servicio: pedido.servicio,
        fechaEntregaPrevista: pedido.fechaEntregaPrevista,
        dias: diasEntre(hoy, pedido.fechaEntregaPrevista),
      });
      if (
        await repositorio.crearEntregaProximaSiFalta(
          aviso,
          finalEntregaProxima(pedido.fechaEntregaPrevista),
        )
      ) {
        creados += 1;
      }
    }
    return { revisados: pedidos.length, creados };
  }

  /** Al consultar: genera los de entrega próxima del cliente sin romper la consulta si falla. */
  async function prepararAvisos(usuarioId: string): Promise<void> {
    try {
      await generarEntregaProxima(usuarioId);
    } catch (error) {
      avisar(`No se pudieron generar los avisos de entrega próxima de ${usuarioId}.`, error);
    }
  }

  return {
    listar: async (usuarioId, filtro) => {
      await prepararAvisos(usuarioId);
      const { filas, total } = await repositorio.listar(usuarioId, filtro);
      return {
        datos: filas.map(aVista),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
        noLeidas: await repositorio.contarNoLeidas(usuarioId),
      };
    },

    contador: async (usuarioId) => {
      await prepararAvisos(usuarioId);
      return { noLeidas: await repositorio.contarNoLeidas(usuarioId) };
    },

    marcarLeida: async (usuarioId, id) => {
      const notificacion = await repositorio.marcarLeida(id, usuarioId, ahora());
      if (!notificacion) {
        throw AppError.noEncontrado(MENSAJE_NOTIFICACION_NO_EXISTE);
      }
      return {
        notificacion: aVista(notificacion),
        noLeidas: await repositorio.contarNoLeidas(usuarioId),
      };
    },

    marcarTodas: async (usuarioId) => ({
      marcadas: await repositorio.marcarTodas(usuarioId, ahora()),
      noLeidas: await repositorio.contarNoLeidas(usuarioId),
    }),

    generarEntregaProxima,

    pendientesAdmin: async (limite) => {
      const p = await repositorio.pendientesAdmin(limite);
      const datos = [...p.comprobantes.map(comprobante), ...p.solicitudes.map(solicitud)]
        .sort((a, b) =>
          a.creadaEn === b.creadaEn
            ? a.referenciaId < b.referenciaId
              ? 1
              : -1
            : a.creadaEn < b.creadaEn
              ? 1
              : -1,
        )
        .slice(0, limite);
      return {
        total: p.totalComprobantes + p.totalSolicitudes,
        comprobantesPorRevisar: p.totalComprobantes,
        solicitudesPendientes: p.totalSolicitudes,
        datos,
      };
    },
  };
}
