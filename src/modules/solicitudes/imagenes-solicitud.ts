import type { RequestHandler } from 'express';
import multer from 'multer';

import { createHmac, timingSafeEqual } from 'node:crypto';

import { AppError } from '../../shared/errors/index.js';
import { errorDemasiadoGrande } from '../servicios/fotos.service.js';

/**
 * Imágenes de referencia de una solicitud (RF-10, RNF-02, RN-05).
 *
 * PRIVACIDAD: se guardan como archivos PRIVADOS (disco fuera de /uploads o Cloudinary
 * «authenticated») y NUNCA tienen URL pública. La API solo da un ENLACE TEMPORAL al cliente dueño
 * y a la ADMIN, después de comprobar el permiso en la consulta de la solicitud:
 * - Cloudinary: URL firmada de Cloudinary que caduca.
 * - Disco: `GET /api/v1/archivos/solicitudes/:imagenId?caduca=<epoch s>&firma=<HMAC>`; la firma
 *   HMAC-SHA256 (secreto derivado de JWT_SECRET) cubre el id y la caducidad, así que no se puede
 *   falsificar ni alargar. Así las dos variantes se usan igual en las apps (sin cabeceras).
 */

export const CAMPO_IMAGENES = 'imagenes';
export const RUTA_ARCHIVOS_SOLICITUDES = '/archivos/solicitudes';

export interface EnlaceFirmado {
  readonly caduca: number;
  readonly firma: string;
  readonly caducaEn: Date;
}

export interface FirmadorEnlaces {
  firmar(imagenId: string): EnlaceFirmado;
  /** true si la firma corresponde al id y a la caducidad, y no ha caducado. */
  verificar(imagenId: string, caduca: number, firma: string): boolean;
}

export interface OpcionesFirmador {
  readonly secreto: string;
  readonly segundos: number;
  readonly ahora?: () => Date;
  /**
   * Ámbito de la firma (forma parte del texto firmado): una firma de un ámbito no sirve en otro.
   * Por defecto `imagen-solicitud` (4.1); los comprobantes de pago usan `comprobante-pago`.
   */
  readonly ambito?: string;
}

export function crearFirmadorEnlaces({
  secreto,
  segundos,
  ahora = () => new Date(),
  ambito = 'imagen-solicitud',
}: OpcionesFirmador): FirmadorEnlaces {
  const calcular = (imagenId: string, caduca: number) =>
    createHmac('sha256', secreto)
      .update(`creafacil:${ambito}:${imagenId}:${String(caduca)}`)
      .digest('base64url');
  return {
    firmar: (imagenId) => {
      const caduca = Math.floor(ahora().getTime() / 1000) + segundos;
      return { caduca, firma: calcular(imagenId, caduca), caducaEn: new Date(caduca * 1000) };
    },
    verificar: (imagenId, caduca, firma) => {
      if (caduca * 1000 <= ahora().getTime()) {
        return false;
      }
      const esperada = Buffer.from(calcular(imagenId, caduca));
      const recibida = Buffer.from(firma);
      return esperada.length === recibida.length && timingSafeEqual(esperada, recibida);
    },
  };
}

/** Tipo de contenido según la extensión de la referencia (la API la eligió por la firma real). */
export function tipoMimeDeReferencia(referencia: string): string {
  if (referencia.endsWith('.png')) {
    return 'image/png';
  }
  return referencia.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
}

export const mensajeMaximoImagenes = (maximo: number) =>
  `Adjunta como máximo ${String(maximo)} imágenes de referencia en el campo «imagenes».`;

const errorImagenes = (mensaje: string) =>
  AppError.validacion([{ campo: CAMPO_IMAGENES, ubicacion: 'body', mensaje }], mensaje);

export function traducirErrorRecepcion(
  error: unknown,
  maximo: number,
  tamanoMaximo: number,
): AppError {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return errorDemasiadoGrande(tamanoMaximo);
    }
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      return errorImagenes(mensajeMaximoImagenes(maximo));
    }
    return AppError.validacion(
      [
        {
          ubicacion: 'body',
          mensaje: 'El formulario tiene demasiados campos o son demasiado largos.',
        },
      ],
      'El formulario tiene demasiados campos o son demasiado largos.',
    );
  }
  return new AppError({
    estado: 400,
    codigo: 'SOLICITUD_INVALIDA',
    mensaje: 'El formulario multipart/form-data no es válido.',
  });
}

/**
 * Lee el formulario `multipart/form-data` EN MEMORIA con límites (máximo de imágenes, tamaño de
 * cada una y número de campos). Si la petición es JSON, no hace nada (solicitud sin imágenes).
 */
export function crearRecepcionImagenes(maximo: number, tamanoMaximo: number): RequestHandler {
  const subida = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: tamanoMaximo,
      files: maximo,
      fields: 70,
      fieldSize: 16 * 1024,
      parts: maximo + 70,
      headerPairs: 20,
    },
  }).array(CAMPO_IMAGENES, maximo);

  return (req, res, next) => {
    subida(req, res, (error: unknown) => {
      next(error ? traducirErrorRecepcion(error, maximo, tamanoMaximo) : undefined);
    });
  };
}
