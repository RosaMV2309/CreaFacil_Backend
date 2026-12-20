/**
 * Cálculos PUROS de la agenda (RF-15, RF-17, RF-19, RN-03, RN-04, RN-06 propuesta).
 *
 * Todas las fechas son DÍAS `AAAA-MM-DD` (columnas `date`, días de Ecuador). Al tener el mismo
 * formato se comparan como texto. Los intervalos son INCLUSIVOS: un trabajo del 10 al 12 ocupa
 * los días 10, 11 y 12, y se cruza con otro que empieza el 12.
 */

/** Estados que ya no ocupan la agenda: el pedido terminó o se canceló. */
export const ESTADOS_PEDIDO_FUERA_DE_AGENDA = ['ENTREGADO', 'CANCELADO'] as const;
/** Estados activos de un pedido (pueden ocupar la agenda). */
export const ESTADOS_PEDIDO_ACTIVOS = ['PENDIENTE', 'EN_PROCESO', 'LISTO'] as const;
/** Solicitudes que todavía pueden convertirse en trabajo: se muestran como tentativas (RF-19). */
export const ESTADOS_SOLICITUD_TENTATIVA = ['PENDIENTE', 'ENVIADA', 'ACEPTADA'] as const;

export const MOTIVO_PENDIENTE_ANTICIPO = 'Pendiente de anticipo';
export const MOTIVO_SOLICITUD_PENDIENTE = 'Solicitud pendiente';
export const MOTIVO_ACEPTADA_SIN_PEDIDO = 'Aceptada, falta crear el pedido';

/**
 * Código estable del motivo para que el panel distinga los tentativos sin comparar textos:
 * - PENDIENTE_ANTICIPO: pedido activo sin el anticipo confirmado (RN-06 propuesta).
 * - SOLICITUD_PENDIENTE: solicitud PENDIENTE o ENVIADA (RF-19).
 * - ACEPTADA_SIN_PEDIDO: solicitud ACEPTADA (su cotización se aceptó) que aún no se ha
 *   convertido en pedido. En cuanto tiene pedido deja de salir: solo sale el pedido.
 */
export type CodigoTentativo = 'PENDIENTE_ANTICIPO' | 'SOLICITUD_PENDIENTE' | 'ACEPTADA_SIN_PEDIDO';

/**
 * - CONFIRMADO: ocupa la agenda principal (RN-03; con RN-06, solo con el anticipo confirmado).
 * - TENTATIVO: se muestra distinto y no ocupa la agenda (RF-19).
 * - ENTREGADO: historial (solo con `incluirEntregados`); nunca cuenta para los cruces.
 */
export type TipoEvento = 'CONFIRMADO' | 'TENTATIVO' | 'ENTREGADO';
export type OrigenEvento = 'PEDIDO' | 'SOLICITUD';

export interface Rango {
  /** AAAA-MM-DD */
  readonly inicio: string;
  /** AAAA-MM-DD (incluido) */
  readonly fin: string;
}

export interface EventoAgenda {
  readonly tipo: TipoEvento;
  readonly origen: OrigenEvento;
  /** Por qué es tentativo; `null` si no lo es. */
  readonly motivoTentativo: string | null;
  /** Código del motivo (ver `CodigoTentativo`); `null` si no es tentativo. */
  readonly codigoTentativo: CodigoTentativo | null;
  readonly pedidoId: string | null;
  readonly solicitudId: string | null;
  readonly cotizacionId: string | null;
  readonly servicio: { readonly id: string; readonly nombre: string } | null;
  readonly cliente: { readonly id: string; readonly nombre: string };
  /** Estado del pedido o de la solicitud. */
  readonly estado: string;
  /** AAAA-MM-DD */
  readonly fechaInicio: string;
  /** AAAA-MM-DD (incluido). En una solicitud coincide con la fecha deseada. */
  readonly fechaFin: string;
  readonly duracionEstimadaDias: number | null;
  /** RN-06 (propuesta): true si el anticipo está confirmado. `null` en las solicitudes. */
  readonly anticipoConfirmado: boolean | null;
}

/** Evento con los días en que se cruza con el rango comprobado. */
export interface Cruce extends EventoAgenda {
  readonly diasCruzados: number;
  /** Primer y último día en común (incluidos). */
  readonly cruceDesde: string;
  readonly cruceHasta: string;
}

/** Aviso de agenda (RF-17, RF-18). Solo informa: nunca bloquea (RN-04). */
export interface AvisoAgenda {
  /** true si el rango se cruza con algún trabajo CONFIRMADO (RF-17). */
  readonly hayConflicto: boolean;
  readonly confirmados: Cruce[];
  /** Cruces con trabajos tentativos: se informan aparte y no cuentan como conflicto. */
  readonly tentativos: Cruce[];
  /** Texto para mostrar a la administradora, o `null` si no hay ningún cruce. */
  readonly mensaje: string | null;
}

/** Pedido tal como lo necesita la agenda. */
export interface PedidoAgenda {
  readonly id: string;
  readonly estado: string;
  readonly fechaInicio: string;
  readonly fechaEntregaPrevista: string;
  readonly duracionEstimadaDias: number;
  readonly anticipoConfirmado: boolean;
  readonly cotizacionId: string | null;
  readonly solicitudId: string | null;
  readonly servicio: { readonly id: string; readonly nombre: string } | null;
  readonly cliente: { readonly id: string; readonly nombre: string };
}

/** Solicitud tal como la necesita la agenda. */
export interface SolicitudAgenda {
  readonly id: string;
  readonly estado: string;
  readonly fechaDeseada: string;
  readonly cotizacionId: string | null;
  readonly servicio: { readonly id: string; readonly nombre: string } | null;
  readonly cliente: { readonly id: string; readonly nombre: string };
}

export interface OpcionesClasificacion {
  /**
   * RN-06 (propuesta del borrador v1.1): un pedido activo solo es CONFIRMADO con el anticipo
   * confirmado; sin él es TENTATIVO («Pendiente de anticipo»). Con `false` se aplica solo RN-03:
   * todo pedido activo es CONFIRMADO.
   */
  readonly exigirAnticipo: boolean;
}

/** Días entre dos fechas, ambos incluidos (`2027-01-10` → `2027-01-12` = 3). */
export function diasIncluidos(inicio: string, fin: string): number {
  const ms = Date.parse(`${fin}T00:00:00.000Z`) - Date.parse(`${inicio}T00:00:00.000Z`);
  return Math.round(ms / 86_400_000) + 1;
}

/** ¿Se cruzan los dos rangos? Inclusivo por días; un rango invertido no se cruza con nada. */
export function seSolapan(a: Rango, b: Rango): boolean {
  if (a.inicio > a.fin || b.inicio > b.fin) {
    return false;
  }
  return a.inicio <= b.fin && b.inicio <= a.fin;
}

/** Tipo de un pedido en la agenda, o `null` si no aparece (cancelado; entregado sin historial). */
export function tipoDePedido(
  pedido: Pick<PedidoAgenda, 'estado' | 'anticipoConfirmado'>,
  { exigirAnticipo }: OpcionesClasificacion,
  incluirEntregados = false,
): TipoEvento | null {
  if (pedido.estado === 'CANCELADO') {
    return null;
  }
  if (pedido.estado === 'ENTREGADO') {
    return incluirEntregados ? 'ENTREGADO' : null;
  }
  return !exigirAnticipo || pedido.anticipoConfirmado ? 'CONFIRMADO' : 'TENTATIVO';
}

/** Evento de un pedido, o `null` si no aparece en la agenda. */
export function eventoDePedido(
  pedido: PedidoAgenda,
  opciones: OpcionesClasificacion,
  incluirEntregados = false,
): EventoAgenda | null {
  const tipo = tipoDePedido(pedido, opciones, incluirEntregados);
  if (tipo === null) {
    return null;
  }
  return {
    tipo,
    origen: 'PEDIDO',
    motivoTentativo: tipo === 'TENTATIVO' ? MOTIVO_PENDIENTE_ANTICIPO : null,
    codigoTentativo: tipo === 'TENTATIVO' ? 'PENDIENTE_ANTICIPO' : null,
    pedidoId: pedido.id,
    solicitudId: pedido.solicitudId,
    cotizacionId: pedido.cotizacionId,
    servicio: pedido.servicio,
    cliente: pedido.cliente,
    estado: pedido.estado,
    fechaInicio: pedido.fechaInicio,
    fechaFin: pedido.fechaEntregaPrevista,
    duracionEstimadaDias: pedido.duracionEstimadaDias,
    anticipoConfirmado: pedido.anticipoConfirmado,
  };
}

/** Evento TENTATIVO de una solicitud pendiente, enviada o aceptada sin pedido (un solo día, su fecha deseada). */
export function eventoDeSolicitud(solicitud: SolicitudAgenda): EventoAgenda | null {
  if (!(ESTADOS_SOLICITUD_TENTATIVA as readonly string[]).includes(solicitud.estado)) {
    return null;
  }
  const aceptada = solicitud.estado === 'ACEPTADA';
  return {
    tipo: 'TENTATIVO',
    origen: 'SOLICITUD',
    motivoTentativo: aceptada ? MOTIVO_ACEPTADA_SIN_PEDIDO : MOTIVO_SOLICITUD_PENDIENTE,
    codigoTentativo: aceptada ? 'ACEPTADA_SIN_PEDIDO' : 'SOLICITUD_PENDIENTE',
    pedidoId: null,
    solicitudId: solicitud.id,
    cotizacionId: solicitud.cotizacionId,
    servicio: solicitud.servicio,
    cliente: solicitud.cliente,
    estado: solicitud.estado,
    fechaInicio: solicitud.fechaDeseada,
    fechaFin: solicitud.fechaDeseada,
    duracionEstimadaDias: null,
    anticipoConfirmado: null,
  };
}

const ORDEN_TIPO: Record<TipoEvento, number> = { CONFIRMADO: 0, TENTATIVO: 1, ENTREGADO: 2 };

/** Orden estable: fecha de inicio, fecha de fin, tipo e id. */
export function ordenarEventos<T extends EventoAgenda>(eventos: readonly T[]): T[] {
  const clave = (e: EventoAgenda) => e.pedidoId ?? e.solicitudId ?? '';
  return [...eventos].sort(
    (a, b) =>
      a.fechaInicio.localeCompare(b.fechaInicio) ||
      a.fechaFin.localeCompare(b.fechaFin) ||
      ORDEN_TIPO[a.tipo] - ORDEN_TIPO[b.tipo] ||
      clave(a).localeCompare(clave(b)),
  );
}

/** Eventos de la agenda de un rango (RF-15, RF-19), ya ordenados. */
export function construirAgenda(
  rango: Rango,
  pedidos: readonly PedidoAgenda[],
  solicitudes: readonly SolicitudAgenda[],
  opciones: OpcionesClasificacion,
  incluirEntregados = false,
): EventoAgenda[] {
  // Sin duplicar (RN-03): una solicitud que ya tiene pedido (directo o por su cotización) no
  // sale como solicitud; solo sale el pedido. El repositorio ya las excluye; esto lo garantiza
  // también cuando el pedido viene en la misma lista.
  const solicitudesConPedido = new Set(pedidos.map((p) => p.solicitudId).filter(Boolean));
  const cotizacionesConPedido = new Set(pedidos.map((p) => p.cotizacionId).filter(Boolean));
  const sinPedido = solicitudes.filter(
    (s) =>
      !solicitudesConPedido.has(s.id) &&
      (s.cotizacionId === null || !cotizacionesConPedido.has(s.cotizacionId)),
  );
  const eventos = [
    ...pedidos.map((p) => eventoDePedido(p, opciones, incluirEntregados)),
    ...sinPedido.map(eventoDeSolicitud),
  ].filter(
    (e): e is EventoAgenda =>
      e !== null && seSolapan(rango, { inicio: e.fechaInicio, fin: e.fechaFin }),
  );
  return ordenarEventos(eventos);
}

function plural(n: number, singular: string, varios: string): string {
  return `${String(n)} ${n === 1 ? singular : varios}`;
}

/** Mensaje del aviso, o `null` si no hay cruces. */
export function mensajeAviso(confirmados: number, tentativos: number): string | null {
  if (confirmados === 0 && tentativos === 0) {
    return null;
  }
  const partes: string[] = [];
  if (confirmados > 0) {
    partes.push(plural(confirmados, 'trabajo confirmado', 'trabajos confirmados'));
  }
  if (tentativos > 0) {
    partes.push(plural(tentativos, 'trabajo tentativo', 'trabajos tentativos'));
  }
  const inicio = `Las fechas se cruzan con ${partes.join(' y ')}.`;
  return confirmados > 0
    ? `${inicio} Puedes registrarlo igualmente, modificar las fechas o reprogramar.`
    : `${inicio} No ocupan todavía la agenda.`;
}

/**
 * Cruces de un rango con la agenda (RF-17). Función pura.
 * - Ignora el pedido `pedidoIdExcluir` (al editar o confirmar el anticipo de un pedido, no se
 *   cruza consigo mismo) y los ENTREGADOS (historial).
 * - Un rango invertido no se cruza con nada (la validación lo rechaza antes).
 * - `hayConflicto` solo con trabajos CONFIRMADOS; los TENTATIVOS se informan aparte.
 */
export function detectarCruces(
  rango: Rango,
  eventos: readonly EventoAgenda[],
  pedidoIdExcluir: string | null = null,
): AvisoAgenda {
  const cruces: Cruce[] = [];
  for (const evento of eventos) {
    const otro = { inicio: evento.fechaInicio, fin: evento.fechaFin };
    if (
      evento.tipo === 'ENTREGADO' ||
      (pedidoIdExcluir !== null && evento.pedidoId === pedidoIdExcluir) ||
      !seSolapan(rango, otro)
    ) {
      continue;
    }
    const cruceDesde = rango.inicio > otro.inicio ? rango.inicio : otro.inicio;
    const cruceHasta = rango.fin < otro.fin ? rango.fin : otro.fin;
    cruces.push({
      ...evento,
      cruceDesde,
      cruceHasta,
      diasCruzados: diasIncluidos(cruceDesde, cruceHasta),
    });
  }
  const ordenados = ordenarEventos(cruces);
  const confirmados = ordenados.filter((c) => c.tipo === 'CONFIRMADO');
  const tentativos = ordenados.filter((c) => c.tipo === 'TENTATIVO');
  return {
    hayConflicto: confirmados.length > 0,
    confirmados,
    tentativos,
    mensaje: mensajeAviso(confirmados.length, tentativos.length),
  };
}
