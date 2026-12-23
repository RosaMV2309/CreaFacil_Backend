import {
  type AlmacenamientoArchivos,
  detectarTipoImagen,
  generarClave,
  TAMANO_MAXIMO_FOTO,
} from '../../shared/almacenamiento/almacenamiento.js';
import { esReferenciaCloudinary } from '../../shared/almacenamiento/cloudinary.js';
import { AppError } from '../../shared/errors/index.js';
import {
  ErrorImagen,
  type ImagenProcesada,
  procesarImagen,
  type ProcesadorImagen,
} from '../../shared/imagenes/procesar-imagen.js';
import { calcularPaginacion, type Paginado } from '../../shared/utils/consultas.js';
import { MENSAJE_NO_DISPONIBLE } from '../catalogo/catalogo.service.js';
import type { CotizacionesRepository } from '../cotizaciones/cotizaciones.repository.js';
import { type Avisador, avisoCotizacionDisponible, SIN_AVISOS } from '../notificaciones/avisos.js';
import {
  aDetalleAdmin,
  aVistaCliente,
  type CotizacionAdminDetalle,
  type CotizacionCliente,
  type CotizacionesService,
} from '../cotizaciones/cotizaciones.service.js';
import {
  MENSAJE_DEMASIADOS_PIXELES,
  MENSAJE_NO_ES_IMAGEN,
  MENSAJE_NO_SE_PUEDE_LEER,
} from '../servicios/fotos.service.js';
import {
  type FirmadorEnlaces,
  RUTA_ARCHIVOS_SOLICITUDES,
  tipoMimeDeReferencia,
} from './imagenes-solicitud.js';
import type {
  ImagenGuardada,
  SolicitudesRepository,
  SolicitudGuardada,
} from './solicitudes.repository.js';
import {
  type DatosCrearSolicitud,
  type DatosResponder,
  type EstadoSolicitud,
  type FiltroSolicitudes,
  MENSAJE_ENLACE_INVALIDO,
} from './solicitudes.schemas.js';

/**
 * Reglas de negocio de las solicitudes (RF-10, RF-11, RF-21, RN-01, RN-02, RN-05).
 *
 * - RF-10: el CLIENTE envía descripción, fecha deseada (desde mañana o SOLICITUD_MIN_DIAS) e
 *   imágenes de referencia opcionales (hasta SOLICITUD_MAX_IMAGENES, procesadas como las fotos del
 *   catálogo y guardadas como archivos PRIVADOS). Queda PENDIENTE y visible para la administradora.
 * - Servicio cotizable + datos de cotización → en UNA transacción se crean la cotización estimada
 *   (igual que POST /cotizaciones) y la solicitud enlazada. Servicio no cotizable con datos de
 *   cotización → 422 NO_COTIZABLE. Sin datos de cotización → solo la solicitud.
 * - Atomicidad: 1.º se procesan TODAS las imágenes, 2.º se guardan los archivos (si uno falla se
 *   borran los ya guardados), 3.º la BD (si falla se borran los archivos). Nunca queda nada a medias.
 * - El estado de la solicitud sigue al de su cotización (lo sincroniza el repositorio de
 *   cotizaciones en la misma transacción al enviar, aceptar o rechazar).
 * - RF-11: una solicitud SIN cotización se responde con un precio confirmado (cotización MANUAL
 *   ENVIADA, esEstimada=false); después el cliente acepta o rechaza con /cotizaciones/:id.
 * - RN-05: el cliente solo ve las suyas (ajena → 404); las imágenes solo se ofrecen como enlace
 *   temporal a su dueño y a la ADMIN.
 */

export const MENSAJE_SOLICITUD_NO_EXISTE = 'La solicitud no existe.';
export const MENSAJE_YA_TIENE_COTIZACION =
  'Esta solicitud ya tiene una cotización: revísala y envíala desde Cotizaciones.';
export const MENSAJE_SIN_SERVICIO =
  'La solicitud no tiene un servicio del catálogo: respóndela por WhatsApp.';
export const MENSAJE_SIN_CONFIGURACION =
  'Configura primero los precios (mano de obra y factores de complejidad) en el panel.';
export const MENSAJE_IMAGEN_NO_EXISTE = 'La imagen no existe.';
/** Zona horaria del negocio (Ecuador continental) para decidir qué día es «hoy». */
export const ZONA_HORARIA_NEGOCIO = 'America/Guayaquil';
/** Máximo de antelación de la fecha deseada: dos años. */
export const DIAS_MAXIMOS_ANTELACION = 730;

const NOMBRE_ESTADO: Record<EstadoSolicitud, string> = {
  PENDIENTE: 'pendiente',
  ENVIADA: 'enviada',
  ACEPTADA: 'aceptada',
  RECHAZADA: 'rechazada',
};

export interface ImagenVista {
  readonly id: string;
  readonly orden: number;
  /** Enlace TEMPORAL (sin cabeceras); `null` si el almacenamiento no está disponible. */
  readonly url: string | null;
  readonly caducaEn: string | null;
}

/** CALCULADA = cotización estimada de la app; MANUAL = precio puesto por la administradora. */
export type OrigenCotizacion = 'CALCULADA' | 'MANUAL';

interface ComunSolicitud {
  readonly id: string;
  readonly servicio: { readonly id: string; readonly nombre: string } | null;
  readonly descripcion: string;
  /** AAAA-MM-DD */
  readonly fechaDeseada: string;
  readonly estado: EstadoSolicitud;
  readonly totalImagenes: number;
  readonly origenCotizacion: OrigenCotizacion | null;
  readonly creadaEn: string;
  readonly actualizadaEn: string;
  /** 4.2 (RF-14): pedido en el que se convirtió, o `null`. */
  readonly pedido: { readonly id: string; readonly estado: string } | null;
}

export interface SolicitudClienteResumen extends ComunSolicitud {
  readonly cotizacion: CotizacionCliente | null;
}
export interface SolicitudCliente extends SolicitudClienteResumen {
  readonly imagenes: ImagenVista[];
}

export interface ClienteSolicitud {
  readonly id: string;
  readonly nombre: string;
  readonly email: string;
  readonly telefono: string | null;
}

export interface CotizacionResumenSolicitud {
  readonly id: string;
  readonly estado: string;
  readonly esEstimada: boolean;
  readonly valorEstimado: string;
  readonly precioFinal: string | null;
}

export interface SolicitudAdminResumen extends ComunSolicitud {
  readonly cliente: ClienteSolicitud;
  readonly cotizacion: CotizacionResumenSolicitud | null;
}
export interface SolicitudAdminDetalle extends ComunSolicitud {
  readonly cliente: ClienteSolicitud;
  readonly cotizacion: CotizacionAdminDetalle | null;
  readonly imagenes: ImagenVista[];
}

export interface ArchivoImagen {
  readonly contenido: Buffer;
}

export interface ImagenPrivadaLeida {
  readonly contenido: Buffer;
  readonly tipoMime: string;
  /** Segundos que le quedan al enlace (para Cache-Control). */
  readonly segundosRestantes: number;
}

export interface SolicitudesService {
  crear(
    clienteId: string,
    datos: DatosCrearSolicitud,
    archivos: readonly ArchivoImagen[],
  ): Promise<SolicitudCliente>;
  listarDelCliente(
    clienteId: string,
    filtro: FiltroSolicitudes,
  ): Promise<Paginado<SolicitudClienteResumen>>;
  obtenerDelCliente(clienteId: string, id: string): Promise<SolicitudCliente>;
  listarAdmin(filtro: FiltroSolicitudes): Promise<Paginado<SolicitudAdminResumen>>;
  obtenerAdmin(id: string): Promise<SolicitudAdminDetalle>;
  responder(id: string, datos: DatosResponder): Promise<SolicitudAdminDetalle>;
  leerImagenPrivada(imagenId: string, caduca: number, firma: string): Promise<ImagenPrivadaLeida>;
}

export interface DependenciasSolicitudes {
  readonly repositorio: SolicitudesRepository;
  readonly cotizaciones: Pick<CotizacionesService, 'preparar'>;
  readonly cotizacionesRepositorio: Pick<
    CotizacionesRepository,
    'obtenerServicioParaCotizar' | 'obtenerConfiguracionVigente'
  >;
  readonly almacenamiento: AlmacenamientoArchivos;
  readonly firmador: FirmadorEnlaces;
  /** Origen público de la API (PUBLIC_BASE_URL) para los enlaces de las imágenes en disco. */
  readonly urlBase: string;
  readonly uuid: () => string;
  readonly minDias: number;
  readonly tamanoMaximo?: number;
  readonly procesar?: ProcesadorImagen;
  readonly ahora?: () => Date;
  readonly avisar?: (mensaje: string, error: unknown) => void;
  /** Avisos dentro de la app (6.1, RF-20). Nunca rompen la operación. */
  readonly avisos?: Avisador;
}

const iso = (fecha: Date) => fecha.toISOString();
const aFecha = (fecha: Date) => fecha.toISOString().slice(0, 10);

/** Día de hoy (AAAA-MM-DD) en la zona del negocio. Función pura. */
export function hoyEnZona(ahora: Date, zona = ZONA_HORARIA_NEGOCIO): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zona,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ahora);
}

/** Suma días a una fecha AAAA-MM-DD. Función pura. */
export function sumarDias(fecha: string, dias: number): string {
  const base = new Date(`${fecha}T00:00:00.000Z`);
  base.setUTCDate(base.getUTCDate() + dias);
  return aFecha(base);
}

/** «2027-01-05» → «05/01/2027» (para los mensajes). */
const formatoLocal = (fecha: string) => fecha.split('-').reverse().join('/');

/** 400 si la fecha deseada es anterior al mínimo o demasiado lejana. Función pura. */
export function validarFechaDeseada(fecha: string, ahora: Date, minDias: number): void {
  const hoy = hoyEnZona(ahora);
  const minima = sumarDias(hoy, minDias);
  const maxima = sumarDias(hoy, DIAS_MAXIMOS_ANTELACION);
  let mensaje: string | null = null;
  if (fecha < minima) {
    mensaje = `La fecha deseada debe ser a partir del ${formatoLocal(minima)}.`;
  } else if (fecha > maxima) {
    mensaje = `La fecha deseada no puede ser posterior al ${formatoLocal(maxima)}.`;
  }
  if (mensaje !== null) {
    throw AppError.validacion([{ campo: 'fechaDeseada', ubicacion: 'body', mensaje }], mensaje);
  }
}

function origenDe(solicitud: SolicitudGuardada): OrigenCotizacion | null {
  if (!solicitud.cotizacion) {
    return null;
  }
  // Las calculadas siempre tienen horas > 0 (regla «cotizable»); las manuales, 0.
  return solicitud.cotizacion.horasManoObra === '0.00' ? 'MANUAL' : 'CALCULADA';
}

function comun(solicitud: SolicitudGuardada): ComunSolicitud {
  return {
    id: solicitud.id,
    servicio: solicitud.servicio,
    descripcion: solicitud.descripcion,
    fechaDeseada: aFecha(solicitud.fechaDeseada),
    estado: solicitud.estado,
    totalImagenes: solicitud.imagenes.length,
    origenCotizacion: origenDe(solicitud),
    creadaEn: iso(solicitud.createdAt),
    actualizadaEn: iso(solicitud.updatedAt),
    pedido: solicitud.pedido ? { id: solicitud.pedido.id, estado: solicitud.pedido.estado } : null,
  };
}

export function aResumenCliente(solicitud: SolicitudGuardada): SolicitudClienteResumen {
  return {
    ...comun(solicitud),
    cotizacion: solicitud.cotizacion ? aVistaCliente(solicitud.cotizacion) : null,
  };
}

export function aResumenAdmin(solicitud: SolicitudGuardada): SolicitudAdminResumen {
  const cotizacion = solicitud.cotizacion;
  return {
    ...comun(solicitud),
    cliente: { ...solicitud.cliente },
    cotizacion: cotizacion
      ? {
          id: cotizacion.id,
          estado: cotizacion.estado,
          esEstimada: cotizacion.esEstimada,
          valorEstimado: cotizacion.valorEstimado,
          precioFinal: cotizacion.precioFinal,
        }
      : null,
  };
}

const ERROR_IMAGEN: Record<ErrorImagen['motivo'], string> = {
  'demasiados-pixeles': MENSAJE_DEMASIADOS_PIXELES,
  'no-decodificable': MENSAJE_NO_SE_PUEDE_LEER,
};

const errorDeImagen = (indice: number, mensaje: string) =>
  AppError.validacion(
    [{ campo: `imagenes.${String(indice)}`, ubicacion: 'body', mensaje }],
    `Imagen ${String(indice + 1)}: ${mensaje}`,
  );

export function crearSolicitudesService({
  repositorio,
  cotizaciones,
  cotizacionesRepositorio,
  almacenamiento,
  firmador,
  urlBase,
  uuid,
  minDias,
  tamanoMaximo = TAMANO_MAXIMO_FOTO,
  procesar = procesarImagen,
  ahora = () => new Date(),
  avisar = (mensaje, error) => {
    console.warn(mensaje, error);
  },
  avisos = SIN_AVISOS,
}: DependenciasSolicitudes): SolicitudesService {
  async function enlace(imagen: ImagenGuardada): Promise<ImagenVista> {
    const base = { id: imagen.id, orden: imagen.orden };
    if (!esReferenciaCloudinary(imagen.referencia)) {
      const { caduca, firma, caducaEn } = firmador.firmar(imagen.id);
      return {
        ...base,
        url: `${urlBase}/api/v1${RUTA_ARCHIVOS_SOLICITUDES}/${imagen.id}?caduca=${String(caduca)}&firma=${firma}`,
        caducaEn: iso(caducaEn),
      };
    }
    try {
      if (!almacenamiento.accesoPrivado) {
        throw new Error('El almacenamiento no admite archivos privados.');
      }
      const acceso = await almacenamiento.accesoPrivado(imagen.referencia);
      return acceso.tipo === 'url'
        ? { ...base, url: acceso.url, caducaEn: iso(acceso.caducaEn) }
        : { ...base, url: null, caducaEn: null };
    } catch (error) {
      // Sin Cloudinary configurado la solicitud se sigue viendo; solo falta la imagen.
      avisar(`No se pudo generar el enlace de la imagen ${imagen.id}.`, error);
      return { ...base, url: null, caducaEn: null };
    }
  }

  const enlaces = (solicitud: SolicitudGuardada) => Promise.all(solicitud.imagenes.map(enlace));

  async function aDetalleCliente(solicitud: SolicitudGuardada): Promise<SolicitudCliente> {
    return { ...aResumenCliente(solicitud), imagenes: await enlaces(solicitud) };
  }

  async function aDetalleAdminSolicitud(
    solicitud: SolicitudGuardada,
  ): Promise<SolicitudAdminDetalle> {
    return {
      ...aResumenAdmin(solicitud),
      cotizacion: solicitud.cotizacion ? aDetalleAdmin(solicitud.cotizacion) : null,
      imagenes: await enlaces(solicitud),
    };
  }

  async function obtenerOFallar(id: string, clienteId: string | null) {
    const solicitud = await repositorio.obtener(id, clienteId);
    if (!solicitud) {
      throw AppError.noEncontrado(MENSAJE_SOLICITUD_NO_EXISTE);
    }
    return solicitud;
  }

  /** Valida el contenido de TODAS las imágenes y las procesa (sin guardar nada todavía). */
  async function procesarTodas(archivos: readonly ArchivoImagen[]): Promise<ImagenProcesada[]> {
    const procesadas: ImagenProcesada[] = [];
    for (const [indice, archivo] of archivos.entries()) {
      if (archivo.contenido.length === 0 || !detectarTipoImagen(archivo.contenido)) {
        throw errorDeImagen(indice, MENSAJE_NO_ES_IMAGEN);
      }
      if (archivo.contenido.length > tamanoMaximo) {
        throw new AppError({
          estado: 413,
          codigo: 'ARCHIVO_DEMASIADO_GRANDE',
          mensaje: `La imagen ${String(indice + 1)} es demasiado grande.`,
        });
      }
      try {
        procesadas.push(await procesar(archivo.contenido));
      } catch (error) {
        if (error instanceof ErrorImagen) {
          throw errorDeImagen(indice, ERROR_IMAGEN[error.motivo]);
        }
        throw error;
      }
    }
    return procesadas;
  }

  /** Borra archivos sin hacer fallar la petición (un huérfano se avisa en el registro). */
  async function borrarArchivos(referencias: readonly string[]): Promise<void> {
    for (const referencia of referencias) {
      try {
        await almacenamiento.eliminar(referencia);
      } catch (error) {
        avisar(`No se pudo borrar el archivo privado ${referencia}.`, error);
      }
    }
  }

  /** Guarda las imágenes como PRIVADAS; si una falla, borra las ya guardadas y relanza. */
  async function guardarTodas(imagenes: readonly ImagenProcesada[]): Promise<string[]> {
    const guardadas: string[] = [];
    try {
      for (const imagen of imagenes) {
        const { clave } = await almacenamiento.guardar({
          clave: generarClave(imagen, uuid),
          contenido: imagen.contenido,
          tipoMime: imagen.tipoMime,
          visibilidad: 'privada',
        });
        guardadas.push(clave);
      }
      return guardadas;
    } catch (error) {
      await borrarArchivos(guardadas);
      throw error;
    }
  }

  /** Servicio activo (404) y, si hay datos de cotización, la cotización preparada (422/400). */
  async function prepararCotizacion(clienteId: string, datos: DatosCrearSolicitud) {
    if (datos.cotizacion) {
      return cotizaciones.preparar(clienteId, {
        servicioId: datos.servicioId,
        detallesDiseno: datos.descripcion,
        ...datos.cotizacion,
      });
    }
    const servicio = await cotizacionesRepositorio.obtenerServicioParaCotizar(datos.servicioId);
    if (!servicio?.disponible) {
      throw AppError.noEncontrado(MENSAJE_NO_DISPONIBLE);
    }
    return null;
  }

  return {
    crear: async (clienteId, datos, archivos) => {
      validarFechaDeseada(datos.fechaDeseada, ahora(), minDias);
      const cotizacion = await prepararCotizacion(clienteId, datos);
      const imagenes = await procesarTodas(archivos);
      const referencias = await guardarTodas(imagenes);
      let id: string;
      try {
        id = await repositorio.crear({
          clienteId,
          servicioId: datos.servicioId,
          descripcion: datos.descripcion,
          fechaDeseada: new Date(`${datos.fechaDeseada}T00:00:00.000Z`),
          cotizacion,
          imagenes: referencias,
        });
      } catch (error) {
        // Sin registro, los archivos sobran.
        await borrarArchivos(referencias);
        throw error;
      }
      return aDetalleCliente(await obtenerOFallar(id, clienteId));
    },

    listarDelCliente: async (clienteId, filtro) => {
      const { filas, total } = await repositorio.listar(clienteId, filtro);
      return {
        datos: filas.map(aResumenCliente),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerDelCliente: async (clienteId, id) =>
      aDetalleCliente(await obtenerOFallar(id, clienteId)),

    listarAdmin: async (filtro) => {
      const { filas, total } = await repositorio.listar(null, filtro);
      return {
        datos: filas.map(aResumenAdmin),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    obtenerAdmin: async (id) => aDetalleAdminSolicitud(await obtenerOFallar(id, null)),

    responder: async (id, { precioFinal, observacionesAdmin, complejidad }) => {
      const solicitud = await obtenerOFallar(id, null);
      if (solicitud.cotizacion) {
        throw AppError.conflicto(MENSAJE_YA_TIENE_COTIZACION);
      }
      if (solicitud.estado !== 'PENDIENTE') {
        throw AppError.conflicto(
          `Solo se puede responder una solicitud pendiente. Esta solicitud está ${NOMBRE_ESTADO[solicitud.estado]}.`,
        );
      }
      if (!solicitud.servicio) {
        throw AppError.conflicto(MENSAJE_SIN_SERVICIO);
      }
      const configuracion = await cotizacionesRepositorio.obtenerConfiguracionVigente();
      if (!configuracion) {
        throw AppError.noProcesable(MENSAJE_SIN_CONFIGURACION, 'SIN_CONFIGURACION');
      }
      const aplicado = await repositorio.responderConPrecio(id, {
        clienteId: solicitud.clienteId,
        servicioId: solicitud.servicio.id,
        configuracionPreciosId: configuracion.id,
        detallesDiseno: solicitud.descripcion,
        complejidad,
        precioFinal,
        observacionesAdmin,
        enviadaEn: ahora(),
      });
      if (!aplicado) {
        throw AppError.conflicto(MENSAJE_YA_TIENE_COTIZACION);
      }
      const respondida = await obtenerOFallar(id, null);
      // RF-20: «cotización disponible» (la respuesta con precio crea una cotización ENVIADA).
      if (respondida.cotizacion) {
        await avisos.notificar(
          avisoCotizacionDisponible({
            clienteId: respondida.clienteId,
            cotizacionId: respondida.cotizacion.id,
            servicio: respondida.cotizacion.servicio.nombre,
            valorEstimado: respondida.cotizacion.valorEstimado,
            precioFinal: respondida.cotizacion.precioFinal,
          }),
        );
      }
      return aDetalleAdminSolicitud(respondida);
    },

    leerImagenPrivada: async (imagenId, caduca, firma) => {
      if (!firmador.verificar(imagenId, caduca, firma)) {
        throw AppError.prohibido(MENSAJE_ENLACE_INVALIDO);
      }
      const imagen = await repositorio.obtenerImagen(imagenId);
      // Las de Cloudinary se sirven con su propia URL firmada, nunca por esta ruta.
      if (!imagen || esReferenciaCloudinary(imagen.referencia) || !almacenamiento.accesoPrivado) {
        throw AppError.noEncontrado(MENSAJE_IMAGEN_NO_EXISTE);
      }
      let acceso;
      try {
        acceso = await almacenamiento.accesoPrivado(imagen.referencia);
      } catch (error) {
        avisar(`No se pudo leer el archivo privado de la imagen ${imagenId}.`, error);
        throw AppError.noEncontrado(MENSAJE_IMAGEN_NO_EXISTE);
      }
      if (acceso.tipo !== 'contenido') {
        throw AppError.noEncontrado(MENSAJE_IMAGEN_NO_EXISTE);
      }
      return {
        contenido: acceso.contenido,
        tipoMime: tipoMimeDeReferencia(imagen.referencia),
        segundosRestantes: Math.max(0, caduca - Math.floor(ahora().getTime() / 1000)),
      };
    },
  };
}
