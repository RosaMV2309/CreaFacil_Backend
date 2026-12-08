import {
  type AlmacenamientoArchivos,
  detectarTipoImagen,
  generarClave,
  TAMANO_MAXIMO_FOTO,
} from '../../shared/almacenamiento/almacenamiento.js';
import { AppError } from '../../shared/errors/index.js';
import {
  ErrorImagen,
  procesarImagen,
  type ProcesadorImagen,
} from '../../shared/imagenes/procesar-imagen.js';
import type { FotosRepository } from './fotos.repository.js';
import type { FotoGuardada } from './servicios.repository.js';
import { MAX_FOTOS } from './servicios.schemas.js';
import { fotoARespuesta, type FotoRespuesta, MENSAJE_NO_EXISTE } from './servicios.service.js';

/**
 * Reglas de negocio de las fotos de referencia de un servicio (RF-04).
 *
 * - Tipo por CONTENIDO real (firma JPEG/PNG/WebP), nunca por la extensión ni por el Content-Type
 *   del cliente. Si no es una imagen admitida → 400 VALIDACION (el mismo código que el resto de
 *   errores de un formulario, para que las apps lo muestren junto al campo «foto»).
 * - Máximo FOTO_MAX_MB (10 MB por defecto; 413, lo corta antes multer y aquí se comprueba otra vez)
 *   y 8 fotos (409).
 * - Después de validar la firma, la foto se PROCESA (2.8b): orientación EXIF aplicada, lado más
 *   largo ≤ 1280 px, ~500 KB, JPEG o WebP (si tiene transparencia) y SIN metadatos (EXIF, GPS…).
 *   Si sharp no puede leerla o es desproporcionada → 400 VALIDACION. Se guardan el tipo y el
 *   tamaño REALES del resultado.
 * - Nombre del archivo ALEATORIO (`<uuid>.<ext. del formato final>`): el nombre original no se usa.
 * - Orden 0..n-1 sin huecos; la 0 es la portada. Las fotos SÍ se borran (registro y archivo).
 */

export const MENSAJE_SIN_FOTO =
  'Envía la foto en el campo «foto» de un formulario multipart/form-data.';
export const MENSAJE_NO_ES_IMAGEN =
  'El archivo no es una imagen JPG, PNG o WebP válida (se comprueba su contenido, no su extensión).';
export const MENSAJE_NO_SE_PUEDE_LEER =
  'No se pudo leer la imagen: el archivo está dañado o incompleto. Prueba con otra foto.';
export const MENSAJE_DEMASIADOS_PIXELES =
  'La imagen tiene demasiados píxeles (máximo 50 megapíxeles). Usa una foto de menor resolución.';

/** Texto en MB para los mensajes (10 → «10», 0,5 → «0,5»). */
const formatearMb = (bytes: number) =>
  new Intl.NumberFormat('es', { maximumFractionDigits: 2 }).format(bytes / (1024 * 1024));
export const mensajeDemasiadoGrande = (bytesMaximos: number) =>
  `La foto supera el máximo de ${formatearMb(bytesMaximos)} MB.`;
export const MENSAJE_DEMASIADO_GRANDE = mensajeDemasiadoGrande(TAMANO_MAXIMO_FOTO);
export const MENSAJE_LIMITE = `El servicio ya tiene ${MAX_FOTOS} fotos, el máximo. Borra alguna antes de subir otra.`;
export const MENSAJE_FOTO_NO_EXISTE = 'La foto no existe en este servicio.';
export const MENSAJE_ORDEN_NO_COINCIDE =
  'fotoIds debe tener exactamente los ids de todas las fotos del servicio, sin repetir.';

export interface ArchivoRecibido {
  readonly contenido: Buffer;
}

export interface FotosService {
  subir(servicioId: string, archivo: ArchivoRecibido | undefined): Promise<FotoRespuesta>;
  ordenar(servicioId: string, fotoIds: readonly string[]): Promise<FotoRespuesta[]>;
  eliminar(servicioId: string, fotoId: string): Promise<FotoRespuesta[]>;
}

export interface DependenciasFotos {
  readonly repositorio: FotosRepository;
  readonly almacenamiento: AlmacenamientoArchivos;
  /** Generador de UUID para los nombres (se inyecta en las pruebas). */
  readonly uuid: () => string;
  /** Aviso cuando un archivo no se pudo borrar del almacenamiento (no hace fallar la petición). */
  readonly avisar?: (mensaje: string, error: unknown) => void;
  /** Procesador de la imagen (sharp por defecto; se sustituye en algunas pruebas unitarias). */
  readonly procesar?: ProcesadorImagen;
  /** Tamaño máximo del archivo recibido, en bytes (FOTO_MAX_MB). */
  readonly tamanoMaximo?: number;
}

export const errorDemasiadoGrande = (bytesMaximos = TAMANO_MAXIMO_FOTO) =>
  new AppError({
    estado: 413,
    codigo: 'ARCHIVO_DEMASIADO_GRANDE',
    mensaje: mensajeDemasiadoGrande(bytesMaximos),
  });

export const errorFoto = (mensaje: string) =>
  AppError.validacion([{ campo: 'foto', ubicacion: 'body', mensaje }], mensaje);

export function crearFotosService({
  repositorio,
  almacenamiento,
  uuid,
  avisar = (mensaje, error) => {
    console.warn(mensaje, error);
  },
  procesar = procesarImagen,
  tamanoMaximo = TAMANO_MAXIMO_FOTO,
}: DependenciasFotos): FotosService {
  const aRespuesta = (fotos: FotoGuardada[]) =>
    fotos.map((foto) => fotoARespuesta(foto, almacenamiento));

  /** Borra un archivo sin hacer fallar la petición: un archivo huérfano es menos grave que un registro sin archivo. */
  async function borrarArchivo(clave: string | null): Promise<void> {
    if (clave === null) {
      return;
    }
    try {
      await almacenamiento.eliminar(clave);
    } catch (error) {
      avisar(`No se pudo borrar el archivo ${clave} del almacenamiento.`, error);
    }
  }

  return {
    subir: async (servicioId, archivo) => {
      if (!archivo || archivo.contenido.length === 0) {
        throw errorFoto(MENSAJE_SIN_FOTO);
      }
      if (archivo.contenido.length > tamanoMaximo) {
        throw errorDemasiadoGrande(tamanoMaximo);
      }
      if (!detectarTipoImagen(archivo.contenido)) {
        throw errorFoto(MENSAJE_NO_ES_IMAGEN);
      }
      // Comprobación rápida antes de procesar y escribir (la definitiva va en la transacción).
      if ((await repositorio.contar(servicioId)) >= MAX_FOTOS) {
        throw AppError.conflicto(MENSAJE_LIMITE);
      }

      let imagen;
      try {
        imagen = await procesar(archivo.contenido);
      } catch (error) {
        if (error instanceof ErrorImagen) {
          throw errorFoto(
            error.motivo === 'demasiados-pixeles'
              ? MENSAJE_DEMASIADOS_PIXELES
              : MENSAJE_NO_SE_PUEDE_LEER,
          );
        }
        throw error;
      }

      const clave = generarClave(imagen, uuid);
      await almacenamiento.guardar({
        clave,
        contenido: imagen.contenido,
        tipoMime: imagen.tipoMime,
      });
      try {
        const resultado = await repositorio.agregar(
          servicioId,
          {
            clave,
            url: almacenamiento.urlPublica(clave),
            tipoMime: imagen.tipoMime,
            tamanoBytes: imagen.contenido.length,
          },
          MAX_FOTOS,
        );
        if (resultado.ok) {
          return fotoARespuesta(resultado.foto, almacenamiento);
        }
        throw resultado.motivo === 'limite'
          ? AppError.conflicto(MENSAJE_LIMITE)
          : AppError.noEncontrado(MENSAJE_NO_EXISTE);
      } catch (error) {
        // Sin registro, el archivo sobra.
        await borrarArchivo(clave);
        throw error;
      }
    },

    ordenar: async (servicioId, fotoIds) => {
      const resultado = await repositorio.ordenar(servicioId, fotoIds);
      if (resultado.ok) {
        return aRespuesta(resultado.fotos);
      }
      if (resultado.motivo === 'no-existe') {
        throw AppError.noEncontrado(MENSAJE_NO_EXISTE);
      }
      throw AppError.validacion([
        { campo: 'fotoIds', ubicacion: 'body', mensaje: MENSAJE_ORDEN_NO_COINCIDE },
      ]);
    },

    eliminar: async (servicioId, fotoId) => {
      const resultado = await repositorio.eliminar(servicioId, fotoId);
      if (!resultado.ok) {
        throw AppError.noEncontrado(
          resultado.motivo === 'no-existe' ? MENSAJE_NO_EXISTE : MENSAJE_FOTO_NO_EXISTE,
        );
      }
      // Primero el registro (ya confirmado) y después el archivo.
      await borrarArchivo(resultado.borrada.clave);
      return aRespuesta(resultado.fotos);
    },
  };
}
