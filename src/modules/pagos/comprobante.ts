import type { RequestHandler } from 'express';
import multer from 'multer';

import { AppError } from '../../shared/errors/index.js';
import { errorDemasiadoGrande } from '../servicios/fotos.service.js';

/**
 * Comprobante de transferencia (borrador DERCAS v1.1; RNF-02, RN-05): UNA imagen en el campo
 * `comprobante`, leída EN MEMORIA con límites. Se procesa como las fotos (2.8b) y se guarda como
 * archivo PRIVADO (como las imágenes de las solicitudes, 4.1): nunca tiene URL pública.
 */

export const CAMPO_COMPROBANTE = 'comprobante';
export const RUTA_ARCHIVOS_COMPROBANTES = '/archivos/comprobantes';
export const MENSAJE_FALTA_COMPROBANTE =
  'Adjunta la imagen del comprobante de la transferencia en el campo «comprobante».';
export const MENSAJE_UN_COMPROBANTE = 'Adjunta una sola imagen en el campo «comprobante».';

const errorComprobante = (mensaje: string) =>
  AppError.validacion([{ campo: CAMPO_COMPROBANTE, ubicacion: 'body', mensaje }], mensaje);

export function traducirErrorComprobante(error: unknown, tamanoMaximo: number): AppError {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return errorDemasiadoGrande(tamanoMaximo);
    }
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      return errorComprobante(MENSAJE_UN_COMPROBANTE);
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

export function crearRecepcionComprobante(tamanoMaximo: number): RequestHandler {
  const subida = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: tamanoMaximo,
      files: 1,
      fields: 10,
      fieldSize: 1024,
      parts: 11,
      headerPairs: 20,
    },
  }).single(CAMPO_COMPROBANTE);

  return (req, res, next) => {
    subida(req, res, (error: unknown) => {
      next(error ? traducirErrorComprobante(error, tamanoMaximo) : undefined);
    });
  };
}
