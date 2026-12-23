import { AppError } from '../../shared/errors/index.js';
import { calcularPaginacion, type Paginado } from '../../shared/utils/consultas.js';
import { aCentesimas } from '../../shared/utils/precio.js';
import type { AvisoAgenda } from '../agenda/agenda.calculo.js';
import type { ComprobadorAgenda } from '../agenda/agenda.service.js';
import {
  aDetalleAdmin,
  type CotizacionAdminDetalle,
} from '../cotizaciones/cotizaciones.service.js';
import {
  type Avisador,
  avisoAbonoConfirmado,
  avisoCambioEstado,
  avisoPedidoAceptado,
  SIN_AVISOS,
} from '../notificaciones/avisos.js';
import {
  calcularAnticipo,
  dinero,
  errorFechaPago,
  MENSAJE_ABONOS_EN_REVISION,
  MENSAJE_REFERENCIA_DUPLICADA,
  MENSAJE_SALDO_REGISTRADO,
  mensajeTopeAbono,
  montosDelPedido,
  PORCENTAJE_ANTICIPO_POR_DEFECTO,
  plazoDelAnticipo,
  type ResumenPagos,
  resumirPagos,
} from '../pagos/calculo-pagos.js';
import type { EstadoSolicitud } from '../solicitudes/solicitudes.schemas.js';
import {
  DIAS_MAXIMOS_ANTELACION,
  hoyEnZona,
  sumarDias,
} from '../solicitudes/solicitudes.service.js';
import type {
  PagoSaldoAlEntregar,
  ParametrosPago,
  PedidoGuardado,
  PedidosRepository,
} from './pedidos.repository.js';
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
 *   indica, entre 1 y ese número.
 * - RF-17 / RF-18 / RN-04 (5.1): crear y editar devuelven `avisoAgenda` con los cruces, calculado
 *   antes de guardar; el pedido se guarda igual (la encargada decide).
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
  /** Pagos (v1.1): montos exactos y estado del anticipo y del saldo. */
  readonly pagos: ResumenPagos;
  /** RN-06 (propuesta): true cuando la administradora confirmó el anticipo. */
  readonly ocupaAgenda: boolean;
  /** Plazo del anticipo (si está configurado). Solo avisa: no cancela nada. */
  readonly anticipoVenceEn: string | null;
  readonly anticipoVencido: boolean;
}

/** Datos de configuración y reloj con los que se calculan las vistas. */
export interface ContextoPagos {
  /** Porcentaje vigente (para pedidos sin anticipo fijado). */
  readonly porcentajeVigente: number;
  readonly plazoAnticipoHoras: number | null;
  readonly ahora: Date;
}

export function contextoPagos(parametros: ParametrosPago | null, ahora: Date): ContextoPagos {
  return {
    porcentajeVigente: parametros?.porcentajeAnticipo ?? PORCENTAJE_ANTICIPO_POR_DEFECTO,
    plazoAnticipoHoras: parametros?.plazoAnticipoHoras ?? null,
    ahora,
  };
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

/** Resumen de pagos del pedido. Función pura. */
export function resumenPagosPedido(p: PedidoGuardado, contexto: ContextoPagos): ResumenPagos {
  return resumirPagos(montosDelPedido(p, contexto.porcentajeVigente), p.pagos);
}

function comun(p: PedidoGuardado, contexto: ContextoPagos): ComunPedido {
  const servicio = p.cotizacion?.servicio ?? p.solicitud?.servicio ?? null;
  const pagos = resumenPagosPedido(p, contexto);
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
    pagos,
    ocupaAgenda: p.anticipoConfirmadoEn !== null,
    ...plazoDelAnticipo(
      p.createdAt,
      contexto.plazoAnticipoHoras,
      pagos.anticipoConfirmado,
      p.estado === 'CANCELADO',
      contexto.ahora,
    ),
  };
}

export const aResumenCliente = (p: PedidoGuardado, contexto: ContextoPagos): PedidoClienteResumen =>
  comun(p, contexto);

export function aVistaCliente(p: PedidoGuardado, contexto: ContextoPagos): PedidoCliente {
  return {
    ...comun(p, contexto),
    // RN-05: sin el usuario que hizo cada cambio.
    historial: p.historial.map((cambio) => ({
      estadoAnterior: cambio.estadoAnterior,
      estadoNuevo: cambio.estadoNuevo,
      comentario: cambio.comentario,
      fecha: cambio.fecha.toISOString(),
    })),
  };
}

export function aResumenAdmin(p: PedidoGuardado, contexto: ContextoPagos): PedidoAdminResumen {
  return { ...comun(p, contexto), cliente: { ...p.cliente } };
}

export function aDetalleAdminPedido(
  p: PedidoGuardado,
  contexto: ContextoPagos,
): PedidoAdminDetalle {
  return {
    ...aResumenAdmin(p, contexto),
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

/** Respuesta del cambio de estado: el detalle y los avisos de pagos (RN-04: informan, no bloquean). */
export interface PedidoCambiado extends PedidoAdminDetalle {
  readonly avisoPagos: string[];
}

/**
 * Respuesta de crear y editar: el detalle y el aviso de cruces de agenda (RF-17, RF-18),
 * calculado ANTES de guardar. Solo informa: el pedido se guarda igual (RN-04).
 */
export interface PedidoConAvisoAgenda extends PedidoAdminDetalle {
  readonly avisoAgenda: AvisoAgenda;
}

/** Sin agenda configurada (pruebas unitarias): ningún cruce. */
const SIN_CRUCES: ComprobadorAgenda = {
  comprobar: () =>
    Promise.resolve({ hayConflicto: false, confirmados: [], tentativos: [], mensaje: null }),
};

export interface PedidosService {
  crear(adminId: string, datos: DatosCrearPedido): Promise<PedidoConAvisoAgenda>;
  cambiarEstado(adminId: string, id: string, datos: DatosCambiarEstado): Promise<PedidoCambiado>;
  editar(id: string, datos: DatosEditarPedido): Promise<PedidoConAvisoAgenda>;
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
  /** Agenda para el aviso de cruces (RF-17, RF-18). */
  readonly agenda?: ComprobadorAgenda;
  /** Avisos dentro de la app (6.1, RF-20). Nunca rompen la operación. */
  readonly avisos?: Avisador;
}

/** Avisos de pagos al entregar (no bloquean: la encargada decide, como RN-04). Función pura. */
export function avisosPagosAlEntregar(pagos: ResumenPagos): string[] {
  const avisos: string[] = [];
  if (!pagos.anticipoConfirmado) {
    avisos.push(
      `No se alcanzó el mínimo de ${dinero(pagos.minimo)}: hay ${dinero(pagos.totalPagado)} confirmados.`,
    );
  }
  if (aCentesimas(pagos.saldoPendiente) > 0n) {
    avisos.push(
      `Queda un saldo pendiente de ${dinero(pagos.saldoPendiente)}: regístralo cuando lo recibas.`,
    );
  }
  if (aCentesimas(pagos.totalEnRevision) > 0n) {
    avisos.push(`Hay ${dinero(pagos.totalEnRevision)} en abonos por revisar.`);
  }
  return avisos;
}

export function crearPedidosService({
  repositorio,
  ahora = () => new Date(),
  agenda = SIN_CRUCES,
  avisos = SIN_AVISOS,
}: DependenciasPedidos): PedidosService {
  async function obtenerOFallar(id: string, clienteId: string | null) {
    const pedido = await repositorio.obtener(id, clienteId);
    if (!pedido) {
      throw AppError.noEncontrado(MENSAJE_PEDIDO_NO_EXISTE);
    }
    return pedido;
  }

  async function contexto(): Promise<ContextoPagos> {
    return contextoPagos(await repositorio.obtenerParametrosPago(), ahora());
  }

  async function detalleAdmin(id: string): Promise<PedidoAdminDetalle> {
    return aDetalleAdminPedido(await obtenerOFallar(id, null), await contexto());
  }

  /**
   * Valida el último abono indicado al entregar (4.8a) y lo prepara por TODO lo que falta (sin
   * contar los abonos en revisión). El tope se vuelve a comprobar con el pedido bloqueado.
   */
  async function prepararPagoSaldo(
    adminId: string,
    pedido: PedidoGuardado,
    datos: NonNullable<DatosCambiarEstado['pagoSaldo']>,
    ctx: ContextoPagos,
  ): Promise<PagoSaldoAlEntregar> {
    const montos = montosDelPedido(pedido, ctx.porcentajeVigente);
    const resumen = resumirPagos(montos, pedido.pagos);
    if (aCentesimas(resumen.maximoPermitido) === 0n) {
      throw AppError.conflicto(
        aCentesimas(resumen.saldoPendiente) === 0n
          ? MENSAJE_SALDO_REGISTRADO
          : MENSAJE_ABONOS_EN_REVISION,
      );
    }
    const errorFecha = errorFechaPago(datos.fechaPago, hoyEnZona(ctx.ahora));
    if (errorFecha !== null) {
      throw AppError.validacion(
        [{ campo: 'pagoSaldo.fechaPago', ubicacion: 'body', mensaje: errorFecha }],
        errorFecha,
      );
    }
    const referencia = datos.referencia ?? null;
    if (referencia !== null && (await repositorio.referenciaEnUso(referencia))) {
      throw AppError.conflicto(MENSAJE_REFERENCIA_DUPLICADA);
    }
    return {
      metodo: datos.metodo,
      monto: resumen.maximoPermitido,
      fechaPago: aDate(datos.fechaPago),
      referencia,
      registradoPorId: adminId,
      revisadoEn: ctx.ahora,
      fijarAnticipo: montos.anticipoFijado
        ? null
        : { porcentaje: montos.porcentajeAnticipo, monto: montos.anticipo },
    };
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
      // RN-02: copia del precio que aceptó el cliente.
      const precioAcordado = cotizacion.precioFinal ?? cotizacion.valorEstimado;
      // v1.1: el anticipo se FIJA ahora con el porcentaje vigente (o 50 % sin configuración); si
      // después cambia el porcentaje, este pedido no cambia (coherente con RN-02).
      const { porcentajeVigente } = await contexto();
      const montoAnticipo = calcularAnticipo(precioAcordado, porcentajeVigente);
      // RF-17 / RF-18: cruces calculados ANTES de guardar; RN-04: no bloquean.
      const avisoAgenda = await agenda.comprobar({
        inicio: fechas.fechaInicio,
        fin: fechas.fechaEntregaPrevista,
      });
      const id = await repositorio.crear({
        clienteId: cotizacion.clienteId,
        cotizacionId: cotizacion.id,
        solicitudId: cotizacion.solicitudId,
        precioAcordado,
        fechaInicio: aDate(fechas.fechaInicio),
        fechaEntregaPrevista: aDate(fechas.fechaEntregaPrevista),
        duracionEstimadaDias: fechas.duracionEstimadaDias,
        notas: datos.notas,
        porcentajeAnticipo: porcentajeVigente,
        montoAnticipo,
        // Sin nada que pagar (anticipo 0.00) el anticipo se da por confirmado (RN-06).
        anticipoConfirmadoEn: montoAnticipo === '0.00' ? ahora() : null,
        usuarioId: adminId,
        comentario: datos.comentario,
      });
      if (id === null) {
        // Otra petición la convirtió a la vez (índice único).
        throw AppError.conflicto(MENSAJE_YA_TIENE_PEDIDO);
      }
      const detalle = await detalleAdmin(id);
      // RF-20: «pedido aceptado» al cliente dueño.
      await avisos.notificar(
        avisoPedidoAceptado({
          clienteId: cotizacion.clienteId,
          pedidoId: id,
          servicio: detalle.servicio?.nombre ?? null,
          precioAcordado: detalle.precioAcordado,
          fechaEntregaPrevista: detalle.fechaEntregaPrevista,
        }),
      );
      return { ...detalle, avisoAgenda };
    },

    cambiarEstado: async (adminId, id, { estado, comentario, pagoSaldo }) => {
      const pedido = await obtenerOFallar(id, null);
      if (!esTransicionValida(pedido.estado, estado)) {
        throw AppError.conflicto(mensajeTransicionPedido(pedido.estado, estado));
      }
      const ctx = await contexto();
      const pago = pagoSaldo ? await prepararPagoSaldo(adminId, pedido, pagoSaldo, ctx) : null;
      const resultado = await repositorio.cambiarEstado({
        id,
        desde: pedido.estado,
        hacia: estado,
        usuarioId: adminId,
        comentario,
        ...(estado === 'ENTREGADO' ? { entregadoEn: ctx.ahora } : {}),
        ...(pago ? { pagoSaldo: pago } : {}),
      });
      const actual = await obtenerOFallar(id, null);
      if (resultado === 'estado-cambiado') {
        // Otra petición cambió el estado entre la lectura y la escritura.
        throw AppError.conflicto(mensajeTransicionPedido(actual.estado, estado));
      }
      if (resultado === 'pago-duplicado') {
        // Carrera: otra petición usó la referencia. No se aplicó nada.
        throw AppError.conflicto(MENSAJE_REFERENCIA_DUPLICADA);
      }
      if (resultado === 'pago-excede') {
        // Carrera: otro abono simultáneo ocupó lo que faltaba. No se aplicó nada (ni el estado).
        const resumen = resumenPagosPedido(actual, ctx);
        throw AppError.conflicto(
          aCentesimas(resumen.saldoPendiente) === 0n
            ? MENSAJE_SALDO_REGISTRADO
            : mensajeTopeAbono(resumen.maximoPermitido),
        );
      }
      const detalle = aDetalleAdminPedido(actual, ctx);
      // RF-20: «cambio de estado» (con el comentario, que el cliente ya ve en el historial) y, si se
      // registró el último abono al entregar, «abono confirmado».
      await avisos.notificar(
        avisoCambioEstado({
          clienteId: actual.clienteId,
          pedidoId: id,
          servicio: detalle.servicio?.nombre ?? null,
          estado,
          comentario: comentario ?? null,
        }),
      );
      if (pago) {
        await avisos.notificar(
          avisoAbonoConfirmado({
            clienteId: actual.clienteId,
            pedidoId: id,
            monto: pago.monto,
            registradoPorAdmin: pago.metodo,
          }),
        );
      }
      return {
        ...detalle,
        avisoPagos: estado === 'ENTREGADO' ? avisosPagosAlEntregar(detalle.pagos) : [],
      };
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
      // RF-17 / RF-18: con las fechas resultantes y sin cruzarse consigo mismo; RN-04: no bloquea.
      const avisoAgenda = await agenda.comprobar(
        { inicio: fechas.fechaInicio, fin: fechas.fechaEntregaPrevista },
        id,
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
      return { ...aDetalleAdminPedido(actual, await contexto()), avisoAgenda };
    },

    listarAdmin: async (filtro) => {
      const { filas, total } = await repositorio.listar(null, filtro);
      const ctx = await contexto();
      return {
        datos: filas.map((fila) => aResumenAdmin(fila, ctx)),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerAdmin: (id) => detalleAdmin(id),

    listarDelCliente: async (clienteId, filtro) => {
      const { filas, total } = await repositorio.listar(clienteId, filtro);
      const ctx = await contexto();
      return {
        datos: filas.map((fila) => aResumenCliente(fila, ctx)),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerDelCliente: async (clienteId, id) =>
      aVistaCliente(await obtenerOFallar(id, clienteId), await contexto()),
  };
}
