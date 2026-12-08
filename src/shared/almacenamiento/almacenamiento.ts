import type { RequestHandler } from 'express';

import { AppError } from '../errors/app-error.js';

/**
 * Almacenamiento de archivos de la API (fotos del catálogo, RF-04) detrás de una INTERFAZ
 * INTERCAMBIABLE (decisión de la Fase 2).
 *
 * Los servicios de negocio solo conocen esta interfaz: guardan bytes, borran por clave y piden la
 * URL pública. La implementación por defecto es el disco local ({@link crearAlmacenamientoDisco});
 * se inyecta en `crearApp` (`DependenciasApp.almacenamiento`).
 *
 * IMPLEMENTACIONES (2.9):
 * - `disco.ts`: disco del servidor (UPLOADS_DIR), servido en /uploads. Claves `<uuid>.<ext>`.
 * - `cloudinary.ts`: Cloudinary. Claves con prefijo `cloudinary:` (ver `cloudinary.ts`).
 * - `seleccion.ts`: la que usa la API. Guarda las fotos NUEVAS en el proveedor elegido con
 *   ALMACENAMIENTO_FOTOS y resuelve la URL y el borrado de cada foto según el prefijo de su clave,
 *   así las fotos antiguas en disco siguen funcionando aunque se active Cloudinary (sin migración).
 *
 * Contrato de una implementación:
 * - `guardar`: sube los bytes con el nombre `clave` que recibe (ya es aleatorio y seguro) y
 *   devuelve la referencia que se guarda en la BD y la URL pública (o `null` si es privado).
 * - `eliminar`: borra por referencia; si no existe, NO falla (idempotente).
 * - `urlPublica`: URL ABSOLUTA del archivo (la del CDN en un proveedor externo).
 * - `manejadorPublico`: solo si la propia API sirve los archivos (disco).
 * Las apps no cambian: la API siempre devuelve `url` absoluta en cada foto.
 */

/** Tipos de imagen admitidos (por su CONTENIDO real). */
export type TipoImagen = 'image/jpeg' | 'image/png' | 'image/webp';

export interface ImagenDetectada {
  readonly tipoMime: TipoImagen;
  /** Extensión según el tipo DETECTADO (nunca la del nombre que envía el cliente). */
  readonly extension: 'jpg' | 'png' | 'webp';
}

/**
 * Visibilidad de un archivo (2.9):
 * - `publica`: fotos del catálogo, con URL pública permanente.
 * - `privada`: archivos que solo deben ver su dueño y la ADMIN (p. ej. comprobantes de la Fase 4).
 *   NUNCA tienen URL pública: en disco se guardan fuera de la carpeta servida en /uploads y en
 *   Cloudinary con `type: 'authenticated'`; se accede a ellos con `accesoPrivado`.
 */
export type Visibilidad = 'publica' | 'privada';

export interface ArchivoAGuardar {
  /** Nombre interno aleatorio y validado (ver {@link generarClave}). */
  readonly clave: string;
  readonly contenido: Buffer;
  readonly tipoMime: TipoImagen;
  /** Por defecto `publica`. */
  readonly visibilidad?: Visibilidad;
}

/** Resultado de guardar un archivo. */
export interface ArchivoGuardado {
  /**
   * Referencia que se guarda en la BD (columna `clave`) y con la que después se pide la URL o se
   * borra. En disco es la clave tal cual (`<uuid>.jpg`, como las fotos antiguas); en Cloudinary
   * lleva el prefijo `cloudinary:`. Así los proveedores conviven sin cambiar la base de datos.
   */
  readonly clave: string;
  /** URL pública absoluta, o `null` si el archivo es privado. */
  readonly url: string | null;
}

/** Acceso temporal a un archivo privado (la API lo usará solo tras comprobar los permisos). */
export type AccesoPrivado =
  /** URL firmada que caduca (Cloudinary). */
  | { readonly tipo: 'url'; readonly url: string; readonly caducaEn: Date }
  /** Contenido leído del disco, para enviarlo en la respuesta (almacenamiento local). */
  | { readonly tipo: 'contenido'; readonly contenido: Buffer };

export interface AlmacenamientoArchivos {
  /** Guarda el archivo y devuelve la referencia que hay que guardar en la BD. */
  guardar(archivo: ArchivoAGuardar): Promise<ArchivoGuardado>;
  /** Borra el archivo. Idempotente: si no existe, no falla. */
  eliminar(clave: string): Promise<void>;
  /**
   * URL pública y ABSOLUTA del archivo (la que reciben las apps). `null` si el archivo es privado o
   * si su proveedor no está configurado (entonces se usa la URL guardada en la BD).
   */
  urlPublica(clave: string): string | null;
  /** Acceso temporal a un archivo PRIVADO. Falla si la referencia no es de un archivo privado. */
  accesoPrivado?(clave: string): Promise<AccesoPrivado>;
  /**
   * Solo para los almacenamientos que sirven los archivos desde la propia API (disco local):
   * manejador que `crearApp` monta, SIN autenticación, en {@link RUTA_PUBLICA_ARCHIVOS}.
   */
  readonly manejadorPublico?: RequestHandler;
}

/**
 * Fallo de un proveedor EXTERNO de almacenamiento (Cloudinary): caído, credenciales rechazadas o
 * sin configurar. Llega a las apps como 502/503 con un mensaje en español y SIN detalles internos
 * (el mensaje nunca contiene credenciales).
 */
export class ErrorAlmacenamientoExterno extends AppError {
  constructor(mensaje: string, estado: 502 | 503 = 502) {
    super({ estado, codigo: 'ALMACENAMIENTO_NO_DISPONIBLE', mensaje });
    this.name = 'ErrorAlmacenamientoExterno';
  }
}

/** Ruta pública (fuera de /api/v1) desde la que la API sirve los archivos guardados en disco. */
export const RUTA_PUBLICA_ARCHIVOS = '/uploads';

/** Tamaño máximo de una foto recibida por defecto: 10 MB (2.8b; configurable con FOTO_MAX_MB). */
export const FOTO_MAX_MB_POR_DEFECTO = 10;
export const TAMANO_MAXIMO_FOTO = FOTO_MAX_MB_POR_DEFECTO * 1024 * 1024;

/**
 * Formato de las claves: UUID v4 en minúsculas + extensión del tipo detectado. Se usa para generar
 * Y para validar (antes de tocar el disco o de servir un archivo): así no hay path traversal posible.
 */
export const FORMATO_CLAVE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/;

export function esClaveValida(clave: string): boolean {
  return FORMATO_CLAVE.test(clave);
}

/** Nombre aleatorio para un archivo nuevo: `<uuid>.<extensión detectada>`. */
export function generarClave(imagen: ImagenDetectada, uuid: () => string): string {
  const clave = `${uuid().toLowerCase()}.${imagen.extension}`;
  if (!esClaveValida(clave)) {
    throw new Error('El generador de nombres devolvió un identificador no válido.');
  }
  return clave;
}

const FIRMA_JPEG = [0xff, 0xd8, 0xff];
const FIRMA_PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const RIFF = [0x52, 0x49, 0x46, 0x46];
const WEBP = [0x57, 0x45, 0x42, 0x50];

function empiezaCon(contenido: Uint8Array, firma: readonly number[], desde = 0): boolean {
  return (
    contenido.length >= desde + firma.length &&
    firma.every((byte, i) => contenido[desde + i] === byte)
  );
}

/**
 * Detecta el tipo de imagen por su FIRMA («magic bytes»), no por la extensión ni por el
 * Content-Type que envía el cliente. Función pura.
 * - JPEG: FF D8 FF
 * - PNG: 89 50 4E 47 0D 0A 1A 0A
 * - WebP: «RIFF» + 4 bytes de tamaño + «WEBP»
 * Devuelve `null` si no es ninguno de los tres.
 */
export function detectarTipoImagen(contenido: Uint8Array): ImagenDetectada | null {
  if (empiezaCon(contenido, FIRMA_JPEG)) {
    return { tipoMime: 'image/jpeg', extension: 'jpg' };
  }
  if (empiezaCon(contenido, FIRMA_PNG)) {
    return { tipoMime: 'image/png', extension: 'png' };
  }
  if (empiezaCon(contenido, RIFF) && empiezaCon(contenido, WEBP, 8)) {
    return { tipoMime: 'image/webp', extension: 'webp' };
  }
  return null;
}
