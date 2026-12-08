import { v2 as sdk } from 'cloudinary';

import {
  type AccesoPrivado,
  type AlmacenamientoArchivos,
  ErrorAlmacenamientoExterno,
  esClaveValida,
} from './almacenamiento.js';

/**
 * Almacenamiento en CLOUDINARY (subfase 2.9; RNF-02, RNF-04, RF-04).
 *
 * - Sube el buffer YA PROCESADO por la API (2.8b: ≤ 1280 px, ~500 KB, sin EXIF/GPS) tal cual: sin
 *   transformaciones de entrada ni de entrega, así Cloudinary no vuelve a añadir metadatos.
 * - `public_id` = `<CLOUDINARY_CARPETA>/<uuid>` (nombre aleatorio; nunca el del archivo original).
 * - La referencia que se guarda en la BD lleva un PREFIJO (`cloudinary:` o `cloudinary-privado:`)
 *   para distinguirla de las fotos antiguas del disco (`<uuid>.jpg`) SIN migrar la base de datos.
 * - Públicos: `type: 'upload'` y URL https del CDN (`https://res.cloudinary.com/...`).
 * - Privados: `type: 'authenticated'` (sin URL pública) y URL FIRMADA que caduca
 *   (CLOUDINARY_URL_FIRMADA_SEGUNDOS, 5 minutos por defecto).
 * - Si Cloudinary falla → {@link ErrorAlmacenamientoExterno} (502) con mensaje en español. Los
 *   avisos internos se depuran: NUNCA contienen la clave secreta ni la clave de API.
 */

export const PREFIJO_CLOUDINARY = 'cloudinary:';
export const PREFIJO_CLOUDINARY_PRIVADO = 'cloudinary-privado:';
/** Carpeta por defecto de las fotos del catálogo en Cloudinary. */
export const CARPETA_CLOUDINARY_POR_DEFECTO = 'creafacil/servicios';
/** Caducidad por defecto de las URL firmadas de los archivos privados: 5 minutos. */
export const CADUCIDAD_URL_FIRMADA_POR_DEFECTO = 300;
/** Tiempo máximo de una llamada a Cloudinary. */
export const TIEMPO_MAXIMO_CLOUDINARY_MS = 30_000;

export const MENSAJE_SUBIDA_FALLIDA =
  'No se pudo guardar la foto en Cloudinary. Inténtalo de nuevo en unos minutos.';
export const MENSAJE_BORRADO_FALLIDO =
  'No se pudo borrar la foto en Cloudinary, así que no se ha borrado nada. Inténtalo de nuevo en unos minutos.';
export const MENSAJE_CLOUDINARY_NO_CONFIGURADO =
  'Cloudinary no está configurado en el servidor (falta CLOUDINARY_URL), así que no se puede borrar esta foto.';

/** Carpeta válida: segmentos de letras, números, «_» o «-» separados por «/». */
export const FORMATO_CARPETA_CLOUDINARY = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

const FORMATO_REFERENCIA =
  /^(cloudinary|cloudinary-privado):((?:[A-Za-z0-9_-]+\/)*([0-9a-f-]{36}))\.(jpg|png|webp)$/;

export interface CredencialesCloudinary {
  readonly cloudName: string;
  readonly apiKey: string;
  readonly apiSecret: string;
}

/** Formato de CLOUDINARY_URL: `cloudinary://<api_key>:<api_secret>@<cloud_name>`. */
const FORMATO_CLOUDINARY_URL = /^cloudinary:\/\/([^:@\s/]+):([^@\s/]+)@([A-Za-z0-9_-]+)$/;

/** Lee las credenciales de CLOUDINARY_URL; `null` si el formato no es válido. Nunca las imprime. */
export function leerCloudinaryUrl(valor: string): CredencialesCloudinary | null {
  const partes = FORMATO_CLOUDINARY_URL.exec(valor.trim());
  if (!partes) {
    return null;
  }
  const [, apiKey, apiSecret, cloudName] = partes as unknown as [string, string, string, string];
  return { cloudName, apiKey, apiSecret };
}

export function esReferenciaCloudinary(referencia: string): boolean {
  return (
    referencia.startsWith(PREFIJO_CLOUDINARY) || referencia.startsWith(PREFIJO_CLOUDINARY_PRIVADO)
  );
}

type TipoEntrega = 'upload' | 'authenticated';

interface ReferenciaCloudinary {
  readonly publicId: string;
  readonly formato: string;
  readonly tipo: TipoEntrega;
}

/** Descompone y VALIDA una referencia `cloudinary[-privado]:<carpeta>/<uuid>.<ext>`. */
export function leerReferencia(referencia: string): ReferenciaCloudinary {
  const partes = FORMATO_REFERENCIA.exec(referencia);
  if (!partes || !esClaveValida(`${partes[3]}.${partes[4]}`)) {
    throw new Error('Referencia de Cloudinary no válida.');
  }
  return {
    publicId: partes[2] as string,
    formato: partes[4] as string,
    tipo: partes[1] === 'cloudinary-privado' ? 'authenticated' : 'upload',
  };
}

export interface OpcionesSubidaCloudinary {
  readonly public_id: string;
  readonly folder: string;
  readonly resource_type: 'image';
  readonly type: TipoEntrega;
  readonly overwrite: false;
  readonly unique_filename: false;
  readonly use_filename: false;
  readonly timeout: number;
}

/** Lo único que la API usa del SDK de Cloudinary (se sustituye por un simulado en las pruebas). */
export interface ClienteCloudinary {
  subir(
    datos: string,
    opciones: OpcionesSubidaCloudinary,
  ): Promise<{ public_id: string; secure_url?: string }>;
  borrar(
    publicId: string,
    opciones: { resource_type: 'image'; type: TipoEntrega; invalidate: boolean },
  ): Promise<{ result?: string }>;
  url(
    publicId: string,
    opciones: { secure: true; resource_type: 'image'; type: 'upload'; format: string },
  ): string;
  urlDescargaPrivada(
    publicId: string,
    formato: string,
    opciones: { resource_type: 'image'; type: 'authenticated'; expires_at: number },
  ): string;
}

/** Cliente REAL: el SDK oficial `cloudinary` con las credenciales de CLOUDINARY_URL. */
export function crearClienteCloudinarySdk(credenciales: CredencialesCloudinary): ClienteCloudinary {
  sdk.config({
    cloud_name: credenciales.cloudName,
    api_key: credenciales.apiKey,
    api_secret: credenciales.apiSecret,
    secure: true,
  });
  return {
    subir: (datos, opciones) => sdk.uploader.upload(datos, opciones),
    borrar: (publicId, opciones) =>
      sdk.uploader.destroy(publicId, opciones) as Promise<{ result?: string }>,
    url: (publicId, opciones) => sdk.url(publicId, opciones),
    urlDescargaPrivada: (publicId, formato, opciones) =>
      sdk.utils.private_download_url(publicId, formato, opciones),
  };
}

export interface OpcionesAlmacenamientoCloudinary {
  readonly cliente: ClienteCloudinary;
  /** Solo para quitarlas de los avisos (nunca se imprimen). */
  readonly credenciales: CredencialesCloudinary;
  readonly carpeta?: string;
  readonly caducidadUrlFirmadaSegundos?: number;
  readonly ahora?: () => Date;
  /** Aviso interno (sin secretos) cuando Cloudinary falla. */
  readonly avisar?: (mensaje: string) => void;
}

/**
 * Texto del error de Cloudinary para los registros, SIN secretos. El SDK rechaza con objetos
 * `{ error: { message, http_code } }` o con `Error`; se toma solo el mensaje y el código HTTP y se
 * tachan la clave secreta y la de API por si el mensaje las repitiera.
 */
export function describirErrorCloudinary(
  error: unknown,
  credenciales: Pick<CredencialesCloudinary, 'apiKey' | 'apiSecret'>,
): string {
  const interno =
    typeof error === 'object' && error !== null && 'error' in error
      ? (error).error
      : error;
  let mensaje = 'error desconocido';
  let codigo: unknown;
  if (typeof interno === 'object' && interno !== null) {
    const { message, http_code } = interno as { message?: unknown; http_code?: unknown };
    mensaje = typeof message === 'string' ? message : mensaje;
    codigo = http_code;
  } else if (typeof interno === 'string') {
    mensaje = interno;
  }
  for (const secreto of [credenciales.apiSecret, credenciales.apiKey]) {
    if (secreto) {
      mensaje = mensaje.split(secreto).join('***');
    }
  }
  return typeof codigo === 'number' ? `${mensaje} (HTTP ${String(codigo)})` : mensaje;
}

export function crearAlmacenamientoCloudinary({
  cliente,
  credenciales,
  carpeta = CARPETA_CLOUDINARY_POR_DEFECTO,
  caducidadUrlFirmadaSegundos = CADUCIDAD_URL_FIRMADA_POR_DEFECTO,
  ahora = () => new Date(),
  avisar = (mensaje) => {
    console.warn(mensaje);
  },
}: OpcionesAlmacenamientoCloudinary): AlmacenamientoArchivos & {
  accesoPrivado(clave: string): Promise<AccesoPrivado>;
} {
  if (!FORMATO_CARPETA_CLOUDINARY.test(carpeta)) {
    throw new Error('CLOUDINARY_CARPETA no es una carpeta válida.');
  }
  const aviso = (operacion: string, error: unknown) => {
    avisar(`Cloudinary falló al ${operacion}: ${describirErrorCloudinary(error, credenciales)}`);
  };
  const urlPublica = ({ publicId, formato }: ReferenciaCloudinary) =>
    cliente.url(publicId, {
      secure: true,
      resource_type: 'image',
      type: 'upload',
      format: formato,
    });

  return {
    guardar: async ({ clave, contenido, tipoMime, visibilidad = 'publica' }) => {
      if (!esClaveValida(clave)) {
        throw new Error('Clave de archivo no válida.');
      }
      const [uuid, formato] = clave.split('.') as [string, string];
      const privada = visibilidad === 'privada';
      let respuesta;
      try {
        respuesta = await cliente.subir(`data:${tipoMime};base64,${contenido.toString('base64')}`, {
          public_id: uuid,
          folder: carpeta,
          resource_type: 'image',
          type: privada ? 'authenticated' : 'upload',
          overwrite: false,
          unique_filename: false,
          use_filename: false,
          timeout: TIEMPO_MAXIMO_CLOUDINARY_MS,
        });
      } catch (error) {
        aviso('subir un archivo', error);
        throw new ErrorAlmacenamientoExterno(MENSAJE_SUBIDA_FALLIDA);
      }
      const prefijo = privada ? PREFIJO_CLOUDINARY_PRIVADO : PREFIJO_CLOUDINARY;
      const referencia = `${prefijo}${respuesta.public_id}.${formato}`;
      // La respuesta debe corresponder al archivo subido (mismo uuid) y ser una referencia válida.
      if (!respuesta.public_id.endsWith(uuid) || !FORMATO_REFERENCIA.test(referencia)) {
        aviso('subir un archivo', new Error('respuesta inesperada (public_id no coincide)'));
        throw new ErrorAlmacenamientoExterno(MENSAJE_SUBIDA_FALLIDA);
      }
      if (privada) {
        return { clave: referencia, url: null };
      }
      const url = respuesta.secure_url?.startsWith('https://')
        ? respuesta.secure_url
        : urlPublica(leerReferencia(referencia));
      return { clave: referencia, url };
    },

    eliminar: async (referencia) => {
      const { publicId, tipo } = leerReferencia(referencia);
      let resultado;
      try {
        resultado = await cliente.borrar(publicId, {
          resource_type: 'image',
          type: tipo,
          invalidate: true,
        });
      } catch (error) {
        aviso('borrar un archivo', error);
        throw new ErrorAlmacenamientoExterno(MENSAJE_BORRADO_FALLIDO);
      }
      // Idempotente: «not found» también es un éxito (ya no existe).
      if (resultado.result !== 'ok' && resultado.result !== 'not found') {
        aviso('borrar un archivo', new Error(`resultado «${String(resultado.result)}»`));
        throw new ErrorAlmacenamientoExterno(MENSAJE_BORRADO_FALLIDO);
      }
    },

    urlPublica: (referencia) => {
      const datos = leerReferencia(referencia);
      return datos.tipo === 'authenticated' ? null : urlPublica(datos);
    },

    accesoPrivado: (referencia) => {
      const { publicId, formato, tipo } = leerReferencia(referencia);
      if (tipo !== 'authenticated') {
        return Promise.reject(new Error('El archivo no es privado.'));
      }
      const caducaEn = new Date(ahora().getTime() + caducidadUrlFirmadaSegundos * 1000);
      const url = cliente.urlDescargaPrivada(publicId, formato, {
        resource_type: 'image',
        type: 'authenticated',
        expires_at: Math.floor(caducaEn.getTime() / 1000),
      });
      return Promise.resolve({ tipo: 'url', url, caducaEn });
    },
  };
}
