import { type AlmacenamientoArchivos, ErrorAlmacenamientoExterno } from './almacenamiento.js';
import {
  type ClienteCloudinary,
  crearAlmacenamientoCloudinary,
  crearClienteCloudinarySdk,
  type CredencialesCloudinary,
  esReferenciaCloudinary,
  MENSAJE_CLOUDINARY_NO_CONFIGURADO,
} from './cloudinary.js';
import { crearAlmacenamientoDisco } from './disco.js';

/**
 * Almacenamiento que usa la API (2.9): convivencia de proveedores SIN migrar la base de datos.
 *
 * - Las fotos NUEVAS se guardan en el proveedor ACTIVO (ALMACENAMIENTO_FOTOS=local|cloudinary).
 * - La URL, el borrado y el acceso privado de cada foto se resuelven según el PREFIJO de su clave:
 *   `cloudinary:` / `cloudinary-privado:` → Cloudinary; cualquier otra (las 52 fotos antiguas,
 *   `<uuid>.jpg`, y `privado:<uuid>.<ext>`) → disco. Por eso las fotos locales siguen viéndose
 *   aunque se active Cloudinary, y las de Cloudinary aunque se vuelva a `local` (si CLOUDINARY_URL
 *   sigue en el .env; sin ella se usa la URL que se guardó en la BD al subirlas).
 * - La API sigue sirviendo /uploads mientras queden fotos en disco.
 */

export type ProveedorAlmacenamiento = 'local' | 'cloudinary';

export interface OpcionesAlmacenamientoCombinado {
  readonly disco: AlmacenamientoArchivos;
  readonly cloudinary?: AlmacenamientoArchivos;
  readonly activo: ProveedorAlmacenamiento;
}

export function crearAlmacenamientoCombinado({
  disco,
  cloudinary,
  activo,
}: OpcionesAlmacenamientoCombinado): AlmacenamientoArchivos {
  if (activo === 'cloudinary' && !cloudinary) {
    throw new Error('ALMACENAMIENTO_FOTOS=cloudinary necesita CLOUDINARY_URL.');
  }
  /** Proveedor de una referencia guardada. */
  const de = (referencia: string): AlmacenamientoArchivos | undefined =>
    esReferenciaCloudinary(referencia) ? cloudinary : disco;
  const noConfigurado = () =>
    new ErrorAlmacenamientoExterno(MENSAJE_CLOUDINARY_NO_CONFIGURADO, 503);

  return {
    guardar: (archivo) =>
      (activo === 'cloudinary' ? (cloudinary as AlmacenamientoArchivos) : disco).guardar(archivo),

    eliminar: async (referencia) => {
      const proveedor = de(referencia);
      if (!proveedor) {
        throw noConfigurado();
      }
      await proveedor.eliminar(referencia);
    },

    urlPublica: (referencia) => de(referencia)?.urlPublica(referencia) ?? null,

    accesoPrivado: async (referencia) => {
      const proveedor = de(referencia);
      if (!proveedor?.accesoPrivado) {
        throw noConfigurado();
      }
      return proveedor.accesoPrivado(referencia);
    },

    ...(disco.manejadorPublico ? { manejadorPublico: disco.manejadorPublico } : {}),
  };
}

/** Variables de entorno del almacenamiento (ya validadas en `config/env.ts`). */
export interface ConfigAlmacenamiento {
  readonly ALMACENAMIENTO_FOTOS: ProveedorAlmacenamiento;
  readonly UPLOADS_DIR: string;
  readonly PRIVADOS_DIR: string;
  readonly PUBLIC_BASE_URL: string;
  readonly CLOUDINARY: CredencialesCloudinary | undefined;
  readonly CLOUDINARY_CARPETA: string;
  readonly CLOUDINARY_URL_FIRMADA_SEGUNDOS: number;
}

/** Crea el almacenamiento de la API a partir de la configuración. */
export function crearAlmacenamientoSegunConfig(
  config: ConfigAlmacenamiento,
  crearCliente: (
    credenciales: CredencialesCloudinary,
  ) => ClienteCloudinary = crearClienteCloudinarySdk,
): AlmacenamientoArchivos {
  const disco = crearAlmacenamientoDisco({
    carpeta: config.UPLOADS_DIR,
    carpetaPrivada: config.PRIVADOS_DIR,
    urlBase: config.PUBLIC_BASE_URL,
  });
  const credenciales = config.CLOUDINARY;
  const cloudinary = credenciales
    ? crearAlmacenamientoCloudinary({
        cliente: crearCliente(credenciales),
        credenciales,
        carpeta: config.CLOUDINARY_CARPETA,
        caducidadUrlFirmadaSegundos: config.CLOUDINARY_URL_FIRMADA_SEGUNDOS,
      })
    : undefined;
  return crearAlmacenamientoCombinado({
    disco,
    activo: config.ALMACENAMIENTO_FOTOS,
    ...(cloudinary ? { cloudinary } : {}),
  });
}
