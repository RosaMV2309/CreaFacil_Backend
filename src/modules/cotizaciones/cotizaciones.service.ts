import { AppError } from '../../shared/errors/index.js';
import { calcularPaginacion, type Paginado } from '../../shared/utils/consultas.js';
import { MENSAJE_NO_DISPONIBLE } from '../catalogo/catalogo.service.js';
import { type Avisador, avisoCotizacionDisponible, SIN_AVISOS } from '../notificaciones/avisos.js';
import { esCotizable } from '../servicios/receta.js';
import { calcularCotizacion, type LineaMaterial, type ResultadoCalculo } from './calculo.js';
import type {
  ConfiguracionVigente,
  CotizacionesRepository,
  CotizacionGuardada,
  NuevaCotizacion,
} from './cotizaciones.repository.js';
import type {
  DatosCalculo,
  DatosCrear,
  DatosEnviar,
  EstadoCotizacion,
  FiltroListado,
} from './cotizaciones.schemas.js';

/**
 * Reglas de negocio de las cotizaciones (RF-06, RF-07, RF-09, RF-11, RN-01, RN-02, RN-05).
 *
 * - RF-07: el valor se calcula SIEMPRE en el servidor con la receta del servicio y la versión
 *   VIGENTE de la configuración de precios (fórmula en `calculo.ts`).
 * - Un servicio sin receta completa (regla «cotizable» de la 3.1) → 422 «Este servicio se cotiza
 *   por WhatsApp.». Un servicio inexistente, inactivo o de una categoría inactiva → 404.
 * - RN-01: toda cotización es `esEstimada: true` hasta que la administradora la envía con un
 *   `precioFinal`.
 * - RN-02: se guardan la versión de precios usada y COPIAS de la tarifa, el factor, las horas y
 *   el precio unitario de cada material; cambiar los precios después no la altera.
 * - RN-05: el cliente solo ve y responde SUS cotizaciones (las ajenas → 404). El cliente ve el
 *   valor estimado SIN desglose; la administradora ve el desglose completo.
 * - Estados: PENDIENTE → ENVIADA → ACEPTADA | RECHAZADA. Otra transición → 409.
 */

export const MENSAJE_NO_COTIZABLE = 'Este servicio se cotiza por WhatsApp.';
export const MENSAJE_DEMASIADO_GRANDE =
  'El encargo es demasiado grande para cotizarlo en la app. Escríbenos por WhatsApp.';
export const MENSAJE_NO_ENCONTRADA = 'La cotización no existe.';
export const MENSAJE_MATERIAL_AJENO =
  'Este material no forma parte de los materiales habituales del servicio';
export const CODIGO_NO_COTIZABLE = 'NO_COTIZABLE';

const NOMBRE_ESTADO: Record<EstadoCotizacion, string> = {
  PENDIENTE: 'pendiente',
  ENVIADA: 'enviada',
  ACEPTADA: 'aceptada',
  RECHAZADA: 'rechazada',
};

/** Mensaje del 409 de una transición no permitida (función pura). */
export function mensajeTransicion(accion: string, requerido: string, actual: EstadoCotizacion) {
  return `Solo se puede ${accion} una cotización ${requerido}. Esta cotización está ${NOMBRE_ESTADO[actual]}.`;
}

export interface ResultadoCalculoPublico {
  readonly valorEstimado: string;
  /** RN-01: siempre true en el cálculo. */
  readonly esEstimada: true;
}

/** Lo que ve el CLIENTE: el valor estimado, sin desglose (decisión de la Fase 3). */
export interface CotizacionCliente {
  readonly id: string;
  readonly servicio: { readonly id: string; readonly nombre: string };
  readonly complejidad: string;
  readonly cantidad: number;
  readonly anchoCm: string | null;
  readonly altoCm: string | null;
  readonly detallesDiseno: string;
  readonly estado: EstadoCotizacion;
  readonly esEstimada: boolean;
  readonly valorEstimado: string;
  readonly precioFinal: string | null;
  readonly observacionesAdmin: string | null;
  readonly creadaEn: string;
  readonly enviadaEn: string | null;
  readonly respondidaEn: string | null;
  /** 4.2 (RF-14): pedido en el que se convirtió, o `null`. */
  readonly pedido: ResumenPedidoCotizacion | null;
}

export interface ResumenPedidoCotizacion {
  readonly id: string;
  readonly estado: string;
}

const resumenPedido = (c: CotizacionGuardada): ResumenPedidoCotizacion | null =>
  c.pedido ? { id: c.pedido.id, estado: c.pedido.estado } : null;

export interface CotizacionAdminResumen {
  readonly id: string;
  readonly cliente: { readonly id: string; readonly nombre: string; readonly email: string };
  readonly servicio: { readonly id: string; readonly nombre: string };
  readonly complejidad: string;
  readonly cantidad: number;
  readonly estado: EstadoCotizacion;
  readonly esEstimada: boolean;
  readonly valorEstimado: string;
  readonly precioFinal: string | null;
  readonly creadaEn: string;
  readonly enviadaEn: string | null;
  readonly respondidaEn: string | null;
  readonly pedido: ResumenPedidoCotizacion | null;
}

export interface DesgloseCotizacion {
  readonly materiales: LineaMaterial[];
  readonly subtotalMateriales: string;
  readonly horasManoObra: string;
  readonly costoManoObraHora: string;
  readonly costoManoObra: string;
  readonly factorComplejidad: string;
  readonly valorEstimado: string;
  readonly configuracionPrecios: { readonly id: string; readonly vigenteDesde: string };
}

export interface CotizacionAdminDetalle extends CotizacionAdminResumen {
  readonly anchoCm: string | null;
  readonly altoCm: string | null;
  readonly detallesDiseno: string;
  readonly observacionesAdmin: string | null;
  readonly desglose: DesgloseCotizacion;
}

export interface CotizacionesService {
  calcular(datos: DatosCalculo): Promise<ResultadoCalculoPublico>;
  /**
   * Calcula y arma una cotización nueva SIN guardarla (404 servicio, 422 no cotizable, 400
   * materiales). La usa `crear` y la solicitud con cotización (4.1), que la guarda en su transacción.
   */
  preparar(clienteId: string, datos: DatosCrear): Promise<NuevaCotizacion>;
  crear(clienteId: string, datos: DatosCrear): Promise<CotizacionCliente>;
  listarDelCliente(clienteId: string, filtro: FiltroListado): Promise<Paginado<CotizacionCliente>>;
  obtenerDelCliente(clienteId: string, id: string): Promise<CotizacionCliente>;
  aceptar(clienteId: string, id: string): Promise<CotizacionCliente>;
  rechazar(clienteId: string, id: string): Promise<CotizacionCliente>;
  listarAdmin(filtro: FiltroListado): Promise<Paginado<CotizacionAdminResumen>>;
  obtenerAdmin(id: string): Promise<CotizacionAdminDetalle>;
  enviar(id: string, datos: DatosEnviar): Promise<CotizacionAdminDetalle>;
}

const iso = (fecha: Date | null) => (fecha === null ? null : fecha.toISOString());

export function aVistaCliente(c: CotizacionGuardada): CotizacionCliente {
  return {
    id: c.id,
    servicio: { id: c.servicio.id, nombre: c.servicio.nombre },
    complejidad: c.complejidad,
    cantidad: c.cantidad,
    anchoCm: c.anchoCm,
    altoCm: c.altoCm,
    detallesDiseno: c.detallesDiseno,
    estado: c.estado,
    esEstimada: c.esEstimada,
    valorEstimado: c.valorEstimado,
    precioFinal: c.precioFinal,
    observacionesAdmin: c.observacionesAdmin,
    creadaEn: c.createdAt.toISOString(),
    enviadaEn: iso(c.enviadaEn),
    respondidaEn: iso(c.respondidaEn),
    pedido: resumenPedido(c),
  };
}

export function aResumenAdmin(c: CotizacionGuardada): CotizacionAdminResumen {
  return {
    id: c.id,
    cliente: { id: c.cliente.id, nombre: c.cliente.nombre, email: c.cliente.email },
    servicio: { id: c.servicio.id, nombre: c.servicio.nombre },
    complejidad: c.complejidad,
    cantidad: c.cantidad,
    estado: c.estado,
    esEstimada: c.esEstimada,
    valorEstimado: c.valorEstimado,
    precioFinal: c.precioFinal,
    creadaEn: c.createdAt.toISOString(),
    enviadaEn: iso(c.enviadaEn),
    respondidaEn: iso(c.respondidaEn),
    pedido: resumenPedido(c),
  };
}

export function aDetalleAdmin(c: CotizacionGuardada): CotizacionAdminDetalle {
  return {
    ...aResumenAdmin(c),
    anchoCm: c.anchoCm,
    altoCm: c.altoCm,
    detallesDiseno: c.detallesDiseno,
    observacionesAdmin: c.observacionesAdmin,
    desglose: {
      materiales: c.materiales.map((linea) => ({ ...linea })),
      subtotalMateriales: c.subtotalMateriales,
      horasManoObra: c.horasManoObra,
      costoManoObraHora: c.costoManoObraHora,
      costoManoObra: c.costoManoObra,
      factorComplejidad: c.factorComplejidad,
      valorEstimado: c.valorEstimado,
      configuracionPrecios: {
        id: c.configuracionPrecios.id,
        vigenteDesde: c.configuracionPrecios.vigenteDesde.toISOString(),
      },
    },
  };
}

interface CalculoCompleto {
  readonly resultado: ResultadoCalculo;
  readonly configuracion: ConfiguracionVigente;
}

export function crearCotizacionesService(
  repositorio: CotizacionesRepository,
  /** Avisos dentro de la app (6.1, RF-20). Nunca rompen la operación. */
  avisos: Avisador = SIN_AVISOS,
): CotizacionesService {
  /** Lee la receta y la versión vigente y calcula (común a calcular y crear). */
  async function calcularConReceta(datos: DatosCalculo): Promise<CalculoCompleto> {
    const servicio = await repositorio.obtenerServicioParaCotizar(datos.servicioId);
    if (!servicio?.disponible) {
      throw AppError.noEncontrado(MENSAJE_NO_DISPONIBLE);
    }
    if (!esCotizable(servicio.horasManoObra, servicio.materiales.length)) {
      throw AppError.noProcesable(MENSAJE_NO_COTIZABLE, CODIGO_NO_COTIZABLE);
    }
    const configuracion = await repositorio.obtenerConfiguracionVigente();
    if (!configuracion) {
      // Sin tarifa vigente no hay forma de calcular: se atiende por WhatsApp.
      throw AppError.noProcesable(MENSAJE_NO_COTIZABLE, CODIGO_NO_COTIZABLE);
    }
    let materiales = servicio.materiales;
    if (datos.materialIds) {
      const deReceta = new Set(materiales.map((material) => material.materialId));
      const ajenos = datos.materialIds.flatMap((materialId, indice) =>
        deReceta.has(materialId) ? [] : [indice],
      );
      if (ajenos.length > 0) {
        throw AppError.validacion(
          ajenos.map((indice) => ({
            campo: `materialIds.${String(indice)}`,
            ubicacion: 'body' as const,
            mensaje: MENSAJE_MATERIAL_AJENO,
          })),
        );
      }
      const elegidos = new Set(datos.materialIds);
      materiales = materiales.filter((material) => elegidos.has(material.materialId));
    }
    const resultado = calcularCotizacion({
      materiales,
      // esCotizable ya comprobó que hay horas > 0.
      horasManoObra: servicio.horasManoObra ?? '0.00',
      costoManoObraHora: configuracion.costoManoObraHora,
      factorComplejidad: configuracion.factores[datos.complejidad],
      cantidad: datos.cantidad,
    });
    if (!resultado.cabeEnBaseDatos) {
      throw AppError.noProcesable(MENSAJE_DEMASIADO_GRANDE, CODIGO_NO_COTIZABLE);
    }
    return { resultado, configuracion };
  }

  async function obtenerOFallar(id: string, clienteId: string | null) {
    const cotizacion = await repositorio.obtener(id, clienteId);
    if (!cotizacion) {
      throw AppError.noEncontrado(MENSAJE_NO_ENCONTRADA);
    }
    return cotizacion;
  }

  /** Respuesta del cliente (aceptar o rechazar), solo desde ENVIADA y solo la suya. */
  async function responder(
    clienteId: string,
    id: string,
    estado: 'ACEPTADA' | 'RECHAZADA',
    accion: string,
  ): Promise<CotizacionCliente> {
    const aplicado = await repositorio.cambiarEstado({
      id,
      desde: 'ENVIADA',
      clienteId,
      datos: { estado, respondidaEn: new Date() },
    });
    const cotizacion = await obtenerOFallar(id, clienteId);
    if (!aplicado) {
      throw AppError.conflicto(mensajeTransicion(accion, 'enviada', cotizacion.estado));
    }
    return aVistaCliente(cotizacion);
  }

  async function preparar(clienteId: string, datos: DatosCrear): Promise<NuevaCotizacion> {
    const { resultado, configuracion } = await calcularConReceta(datos);
    return {
      clienteId,
      servicioId: datos.servicioId,
      configuracionPreciosId: configuracion.id,
      anchoCm: datos.anchoCm ?? null,
      altoCm: datos.altoCm ?? null,
      cantidad: datos.cantidad,
      detallesDiseno: datos.detallesDiseno,
      complejidad: datos.complejidad,
      horasManoObra: resultado.horasManoObra,
      costoManoObraHora: resultado.costoManoObraHora,
      factorComplejidad: resultado.factorComplejidad,
      subtotalMateriales: resultado.subtotalMateriales,
      costoManoObra: resultado.costoManoObra,
      valorEstimado: resultado.valorEstimado,
      materiales: resultado.materiales,
    };
  }

  return {
    calcular: async (datos) => {
      const { resultado } = await calcularConReceta(datos);
      return { valorEstimado: resultado.valorEstimado, esEstimada: true };
    },

    preparar,

    crear: async (clienteId, datos) => {
      const id = await repositorio.crear(await preparar(clienteId, datos));
      return aVistaCliente(await obtenerOFallar(id, clienteId));
    },

    listarDelCliente: async (clienteId, filtro) => {
      const { filas, total } = await repositorio.listar(clienteId, filtro);
      return {
        datos: filas.map(aVistaCliente),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerDelCliente: async (clienteId, id) => aVistaCliente(await obtenerOFallar(id, clienteId)),

    aceptar: (clienteId, id) => responder(clienteId, id, 'ACEPTADA', 'aceptar'),
    rechazar: (clienteId, id) => responder(clienteId, id, 'RECHAZADA', 'rechazar'),

    listarAdmin: async (filtro) => {
      const { filas, total } = await repositorio.listar(null, filtro);
      return {
        datos: filas.map(aResumenAdmin),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerAdmin: async (id) => aDetalleAdmin(await obtenerOFallar(id, null)),

    enviar: async (id, { precioFinal, observacionesAdmin }) => {
      const conPrecio = precioFinal !== undefined && precioFinal !== null;
      const aplicado = await repositorio.cambiarEstado({
        id,
        desde: 'PENDIENTE',
        datos: {
          estado: 'ENVIADA',
          enviadaEn: new Date(),
          observacionesAdmin,
          // RN-01: con precio final confirmado deja de ser estimada.
          ...(conPrecio ? { precioFinal, esEstimada: false } : {}),
        },
      });
      const cotizacion = await obtenerOFallar(id, null);
      if (!aplicado) {
        throw AppError.conflicto(mensajeTransicion('enviar', 'pendiente', cotizacion.estado));
      }
      // RF-20: «cotización disponible» al cliente dueño.
      await avisos.notificar(
        avisoCotizacionDisponible({
          clienteId: cotizacion.clienteId,
          cotizacionId: cotizacion.id,
          servicio: cotizacion.servicio.nombre,
          valorEstimado: cotizacion.valorEstimado,
          precioFinal: cotizacion.precioFinal,
        }),
      );
      return aDetalleAdmin(cotizacion);
    },
  };
}
