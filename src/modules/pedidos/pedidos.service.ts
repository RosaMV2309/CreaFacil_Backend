import { AppError } from '../../shared/errors/index.js';
import { calcularPaginacion, type Paginado } from '../../shared/utils/consultas.js';
import {
  aDetalleAdmin,
  type CotizacionAdminDetalle,
} from '../cotizaciones/cotizaciones.service.js';
import type { EstadoSolicitud } from '../solicitudes/solicitudes.schemas.js';
import {
  DIAS_MAXIMOS_ANTELACION,
  hoyEnZona,
  sumarDias,
} from '../solicitudes/solicitudes.service.js';
import type { PedidoGuardado, PedidosRepository } from './pedidos.repository.js';
import type {
  DatosCambiarEstado,
  DatosCrearPedido,
  DatosEditarPedido,
  EstadoPedido,
  FiltroPedidosAdmin,
  FiltroPedidosCliente,
} from './pedidos.schemas.js';

/**
 * Reglas de negocio de los pedidos (RF-12, RF-13, RF-14, RF-16, RN-02, RN-03, RN-05).
 *
 * - RF-12: la administradora convierte en pedido una cotización ACEPTADA (si viene de una
 *   solicitud, el pedido la enlaza también). Cada cotización genera como mucho un pedido (409).
 * - RN-02: `precioAcordado` = precio final confirmado o, si no lo hay, el valor estimado que el
 *   cliente aceptó. Se COPIA: cambiar después precios, recetas o la cotización no lo altera y la
 *   API no permite editarlo.
 * - RF-16: se guardan fecha de inicio, fecha de entrega prevista y duración estimada en días.
 *   Fechas en días de Ecuador (America/Guayaquil): inicio desde hoy y hasta dos años; entrega ≥
 *   inicio. Duración por defecto = días del intervalo, ambos incluidos (entrega − inicio + 1); si se
 *   indica, entre 1 y ese número. Aquí NO se comprueban cruces de agenda (Fase 5, RF-17).
 * - RF-13: PENDIENTE → EN_PROCESO | CANCELADO; EN_PROCESO → LISTO | CANCELADO;
 *   LISTO → ENTREGADO | CANCELADO; ENTREGADO y CANCELADO son finales. Cada cambio deja una fila en
 *   el historial (misma transacción); ENTREGADO guarda `entregadoEn`.
 * - RN-05: el cliente solo ve SUS pedidos (ajeno → 404), sin desglose, sin notas internas y sin
 *   saber quién hizo cada cambio.
 */

export const MENSAJE_PEDIDO_NO_EXISTE = 'El pedido no existe.';
export const MENSAJE_COTIZACION_NO_EXISTE = 'La cotización no existe.';
export const MENSAJE_YA_TIENE_PEDIDO = 'Esta cotización ya se convirtió en un pedido.';

export const ESTADOS_FINALES: readonly EstadoPedido[] = ['ENTREGADO', 'CANCELADO'];

/** Transiciones permitidas (RF-13). */
export const TRANSICIONES: Readonly<Record<EstadoPedido, readonly EstadoPedido[]>> = {
  PENDIENTE: ['EN_PROCESO', 'CANCELADO'],
  EN_PROCESO: ['LISTO', 'CANCELADO'],
  LISTO: ['ENTREGADO', 'CANCELADO'],
  ENTREGADO: [],
  CANCELADO: [],
};

export const NOMBRE_ESTADO_PEDIDO: Readonly<Record<EstadoPedido, string>> = {
  PENDIENTE: 'pendiente',
  EN_PROCESO: 'en proceso',
  LISTO: 'listo',
  ENTREGADO: 'entregado',
  CANCELADO: 'cancelado',
};

const NOMBRE_ESTADO_COTIZACION: Readonly<Record<string, string>> = {
  PENDIENTE: 'pendiente',
  ENVIADA: 'enviada',
  ACEPTADA: 'aceptada',
  RECHAZADA: 'rechazada',
};

/** ¿Se puede pasar de `desde` a `hacia`? Función pura. */
export function esTransicionValida(desde: EstadoPedido, hacia: EstadoPedido): boolean {
  return TRANSICIONES[desde].includes(hacia);
}

/** Mensaje del 409 de una transición no permitida. Función pura. */
export function mensajeTransicionPedido(desde: EstadoPedido, hacia: EstadoPedido): string {
  if (TRANSICIONES[desde].length === 0) {
    return `El pedido está ${NOMBRE_ESTADO_PEDIDO[desde]} y ya no puede cambiar de estado.`;
  }
  const posibles = TRANSICIONES[desde].map((estado) => NOMBRE_ESTADO_PEDIDO[estado]).join(' o ');
  return `Un pedido ${NOMBRE_ESTADO_PEDIDO[desde]} no puede pasar a ${NOMBRE_ESTADO_PEDIDO[hacia]}: solo a ${posibles}.`;
}

/** Días del intervalo, ambos incluidos (`2027-01-10` → `2027-01-12` = 3). Función pura. */
export function diasDelIntervalo(inicio: string, entrega: string): number {
  const ms = Date.parse(`${entrega}T00:00:00.000Z`) - Date.parse(`${inicio}T00:00:00.000Z`);
  return Math.round(ms / 86_400_000) + 1;
}

const formatoLocal = (fecha: string) => fecha.split('-').reverse().join('/');
const aFecha = (fecha: Date) => fecha.toISOString().slice(0, 10);
const aDate = (fecha: string) => new Date(`${fecha}T00:00:00.000Z`);
const iso = (fecha: Date | null) => (fecha === null ? null : fecha.toISOString());

const errorCampo = (campo: string, mensaje: string) =>
  AppError.validacion([{ campo, ubicacion: 'body', mensaje }], mensaje);

export interface FechasPedido {
  readonly fechaInicio: string;
  readonly fechaEntregaPrevista: string;
  readonly duracionEstimadaDias: number;
}

export interface OpcionesFechas {
  /** Día de hoy en Ecuador (AAAA-MM-DD). */
  readonly hoy: string;
  /** Si la fecha de inicio no cambia, puede quedar en el pasado (edición de un pedido en curso). */
  readonly inicioActual?: string;
  /** Duración guardada (edición): se conserva si cabe en el intervalo nuevo. */
  readonly duracionActual?: number;
}

/**
 * Valida las fechas del pedido y decide la duración (RF-16). 400 con el campo culpable.
 * Función pura.
 */
export function resolverFechas(
  fechaInicio: string,
  fechaEntregaPrevista: string,
  duracion: number | undefined,
  { hoy, inicioActual, duracionActual }: OpcionesFechas,
): FechasPedido {
  const maxima = sumarDias(hoy, DIAS_MAXIMOS_ANTELACION);
  if (fechaInicio !== inicioActual && fechaInicio < hoy) {
    throw errorCampo(
      'fechaInicio',
      `La fecha de inicio debe ser a partir de hoy (${formatoLocal(hoy)}).`,
    );
  }
  if (fechaInicio > maxima) {
    throw errorCampo(
      'fechaInicio',
      `La fecha de inicio no puede ser posterior al ${formatoLocal(maxima)}.`,
    );
  }
  if (fechaEntregaPrevista < fechaInicio) {
    throw errorCampo(
      'fechaEntregaPrevista',
      'La fecha de entrega prevista no puede ser anterior a la fecha de inicio.',
    );
  }
  if (fechaEntregaPrevista > maxima) {
    throw errorCampo(
      'fechaEntregaPrevista',
      `La fecha de entrega prevista no puede ser posterior al ${formatoLocal(maxima)}.`,
    );
  }
  const ventana = diasDelIntervalo(fechaInicio, fechaEntregaPrevista);
  if (duracion !== undefined && duracion > ventana) {
    throw errorCampo(
      'duracionEstimadaDias',
      `La duración estimada no puede superar los ${String(ventana)} día(s) entre el inicio y la entrega.`,
    );
  }
  // Sin duración: la guardada si cabe en el intervalo; si no (o al crear), el intervalo completo.
  const resuelta =
    duracion ??
    (duracionActual !== undefined && duracionActual <= ventana ? duracionActual : ventana);
  return { fechaInicio, fechaEntregaPrevista, duracionEstimadaDias: resuelta };
}

// ---------------------------------------------------------------------------
// Vistas
// ---------------------------------------------------------------------------

export interface ResumenPedido {
  readonly id: string;
  readonly estado: EstadoPedido;
}

interface ComunPedido {
  readonly id: string;
  readonly estado: EstadoPedido;
  readonly servicio: { readonly id: string; readonly nombre: string } | null;
  readonly precioAcordado: string;
  /** AAAA-MM-DD */
  readonly fechaInicio: string;
  /** AAAA-MM-DD */
  readonly fechaEntregaPrevista: string;
  readonly duracionEstimadaDias: number;
  readonly cotizacionId: string | null;
  readonly solicitudId: string | null;
  readonly entregadoEn: string | null;
  readonly creadoEn: string;
  readonly actualizadoEn: string;
}

export type PedidoClienteResumen = ComunPedido;

export interface CambioCliente {
  readonly estadoAnterior: EstadoPedido | null;
  readonly estadoNuevo: EstadoPedido;
  readonly comentario: string | null;
  readonly fecha: string;
}

export interface PedidoCliente extends ComunPedido {
  readonly historial: CambioCliente[];
}

export interface PedidoAdminResumen extends ComunPedido {
  readonly cliente: {
    readonly id: string;
    readonly nombre: string;
    readonly email: string;
    readonly telefono: string | null;
  };
}

export interface CambioAdmin extends CambioCliente {
  readonly id: string;
  readonly usuario: { readonly id: string; readonly nombre: string };
}

export interface SolicitudDelPedido {
  readonly id: string;
  readonly descripcion: string;
  readonly fechaDeseada: string;
  readonly estado: EstadoSolicitud;
  readonly totalImagenes: number;
}

export interface PedidoAdminDetalle extends PedidoAdminResumen {
  readonly notas: string | null;
  readonly historial: CambioAdmin[];
  readonly cotizacion: CotizacionAdminDetalle | null;
  readonly solicitud: SolicitudDelPedido | null;
}

function comun(p: PedidoGuardado): ComunPedido {
  const servicio = p.cotizacion?.servicio ?? p.solicitud?.servicio ?? null;
  return {
    id: p.id,
    estado: p.estado,
    servicio: servicio ? { id: servicio.id, nombre: servicio.nombre } : null,
    precioAcordado: p.precioAcordado,
    fechaInicio: aFecha(p.fechaInicio),
    fechaEntregaPrevista: aFecha(p.fechaEntregaPrevista),
    duracionEstimadaDias: p.duracionEstimadaDias,
    cotizacionId: p.cotizacion?.id ?? null,
    solicitudId: p.solicitud?.id ?? null,
    entregadoEn: iso(p.entregadoEn),
    creadoEn: p.createdAt.toISOString(),
    actualizadoEn: p.updatedAt.toISOString(),
  };
}

export const aResumenCliente = (p: PedidoGuardado): PedidoClienteResumen => comun(p);

export function aVistaCliente(p: PedidoGuardado): PedidoCliente {
  return {
    ...comun(p),
    // RN-05: sin el usuario que hizo cada cambio.
    historial: p.historial.map((cambio) => ({
      estadoAnterior: cambio.estadoAnterior,
      estadoNuevo: cambio.estadoNuevo,
      comentario: cambio.comentario,
      fecha: cambio.fecha.toISOString(),
    })),
  };
}

export function aResumenAdmin(p: PedidoGuardado): PedidoAdminResumen {
  return { ...comun(p), cliente: { ...p.cliente } };
}

export function aDetalleAdminPedido(p: PedidoGuardado): PedidoAdminDetalle {
  return {
    ...aResumenAdmin(p),
    notas: p.notas,
    historial: p.historial.map((cambio) => ({
      id: cambio.id,
      estadoAnterior: cambio.estadoAnterior,
      estadoNuevo: cambio.estadoNuevo,
      comentario: cambio.comentario,
      fecha: cambio.fecha.toISOString(),
      usuario: { id: cambio.usuario.id, nombre: cambio.usuario.nombre },
    })),
    cotizacion: p.cotizacion ? aDetalleAdmin(p.cotizacion) : null,
    solicitud: p.solicitud
      ? {
          id: p.solicitud.id,
          descripcion: p.solicitud.descripcion,
          fechaDeseada: aFecha(p.solicitud.fechaDeseada),
          estado: p.solicitud.estado,
          totalImagenes: p.solicitud.totalImagenes,
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// Servicio
// ---------------------------------------------------------------------------

export interface PedidosService {
  crear(adminId: string, datos: DatosCrearPedido): Promise<PedidoAdminDetalle>;
  cambiarEstado(
    adminId: string,
    id: string,
    datos: DatosCambiarEstado,
  ): Promise<PedidoAdminDetalle>;
  editar(id: string, datos: DatosEditarPedido): Promise<PedidoAdminDetalle>;
  listarAdmin(filtro: FiltroPedidosAdmin): Promise<Paginado<PedidoAdminResumen>>;
  obtenerAdmin(id: string): Promise<PedidoAdminDetalle>;
  listarDelCliente(
    clienteId: string,
    filtro: FiltroPedidosCliente,
  ): Promise<Paginado<PedidoClienteResumen>>;
  obtenerDelCliente(clienteId: string, id: string): Promise<PedidoCliente>;
}

export interface DependenciasPedidos {
  readonly repositorio: PedidosRepository;
  readonly ahora?: () => Date;
}

export function crearPedidosService({
  repositorio,
  ahora = () => new Date(),
}: DependenciasPedidos): PedidosService {
  async function obtenerOFallar(id: string, clienteId: string | null) {
    const pedido = await repositorio.obtener(id, clienteId);
    if (!pedido) {
      throw AppError.noEncontrado(MENSAJE_PEDIDO_NO_EXISTE);
    }
    return pedido;
  }

  return {
    crear: async (adminId, datos) => {
      const cotizacion = await repositorio.obtenerCotizacionParaConvertir(datos.cotizacionId);
      if (!cotizacion) {
        throw AppError.noEncontrado(MENSAJE_COTIZACION_NO_EXISTE);
      }
      if (cotizacion.estado !== 'ACEPTADA') {
        throw AppError.conflicto(
          `Solo se puede convertir en pedido una cotización aceptada. Esta cotización está ${
            NOMBRE_ESTADO_COTIZACION[cotizacion.estado] ?? cotizacion.estado
          }.`,
        );
      }
      if (cotizacion.pedidoId !== null) {
        throw AppError.conflicto(MENSAJE_YA_TIENE_PEDIDO);
      }
      const fechas = resolverFechas(
        datos.fechaInicio,
        datos.fechaEntregaPrevista,
        datos.duracionEstimadaDias,
        { hoy: hoyEnZona(ahora()) },
      );
      const id = await repositorio.crear({
        clienteId: cotizacion.clienteId,
        cotizacionId: cotizacion.id,
        solicitudId: cotizacion.solicitudId,
        // RN-02: copia del precio que aceptó el cliente.
        precioAcordado: cotizacion.precioFinal ?? cotizacion.valorEstimado,
        fechaInicio: aDate(fechas.fechaInicio),
        fechaEntregaPrevista: aDate(fechas.fechaEntregaPrevista),
        duracionEstimadaDias: fechas.duracionEstimadaDias,
        notas: datos.notas,
        usuarioId: adminId,
        comentario: datos.comentario,
      });
      if (id === null) {
        // Otra petición la convirtió a la vez (índice único).
        throw AppError.conflicto(MENSAJE_YA_TIENE_PEDIDO);
      }
      return aDetalleAdminPedido(await obtenerOFallar(id, null));
    },

    cambiarEstado: async (adminId, id, { estado, comentario }) => {
      const pedido = await obtenerOFallar(id, null);
      if (!esTransicionValida(pedido.estado, estado)) {
        throw AppError.conflicto(mensajeTransicionPedido(pedido.estado, estado));
      }
      const aplicado = await repositorio.cambiarEstado({
        id,
        desde: pedido.estado,
        hacia: estado,
        usuarioId: adminId,
        comentario,
        ...(estado === 'ENTREGADO' ? { entregadoEn: ahora() } : {}),
      });
      const actual = await obtenerOFallar(id, null);
      if (!aplicado) {
        // Otra petición cambió el estado entre la lectura y la escritura.
        throw AppError.conflicto(mensajeTransicionPedido(actual.estado, estado));
      }
      return aDetalleAdminPedido(actual);
    },

    editar: async (id, datos) => {
      const pedido = await obtenerOFallar(id, null);
      if (ESTADOS_FINALES.includes(pedido.estado)) {
        throw AppError.conflicto(
          `El pedido está ${NOMBRE_ESTADO_PEDIDO[pedido.estado]} y ya no se puede modificar.`,
        );
      }
      const inicioActual = aFecha(pedido.fechaInicio);
      const fechas = resolverFechas(
        datos.fechaInicio ?? inicioActual,
        datos.fechaEntregaPrevista ?? aFecha(pedido.fechaEntregaPrevista),
        datos.duracionEstimadaDias,
        { hoy: hoyEnZona(ahora()), inicioActual, duracionActual: pedido.duracionEstimadaDias },
      );
      const aplicado = await repositorio.editar(id, ESTADOS_FINALES, {
        fechaInicio: aDate(fechas.fechaInicio),
        fechaEntregaPrevista: aDate(fechas.fechaEntregaPrevista),
        duracionEstimadaDias: fechas.duracionEstimadaDias,
        ...(datos.notas === undefined ? {} : { notas: datos.notas }),
      });
      const actual = await obtenerOFallar(id, null);
      if (!aplicado) {
        throw AppError.conflicto(
          `El pedido está ${NOMBRE_ESTADO_PEDIDO[actual.estado]} y ya no se puede modificar.`,
        );
      }
      return aDetalleAdminPedido(actual);
    },

    listarAdmin: async (filtro) => {
      const { filas, total } = await repositorio.listar(null, filtro);
      return {
        datos: filas.map(aResumenAdmin),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerAdmin: async (id) => aDetalleAdminPedido(await obtenerOFallar(id, null)),

    listarDelCliente: async (clienteId, filtro) => {
      const { filas, total } = await repositorio.listar(clienteId, filtro);
      return {
        datos: filas.map(aResumenCliente),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerDelCliente: async (clienteId, id) => aVistaCliente(await obtenerOFallar(id, clienteId)),
  };
}
