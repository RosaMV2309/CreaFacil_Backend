import type { RequestHandler } from 'express';

import { idUsuarioActual } from '../../shared/middlewares/usuario-actual.js';
import { datosValidados } from '../../shared/middlewares/validate.js';
import {
  esquemasArchivoComprobante,
  esquemasComprobanteCliente,
  esquemasConfirmar,
  esquemasGuardarConfiguracion,
  esquemasId,
  esquemasListar,
  esquemasPagoEfectivo,
  esquemasPagoTransferenciaAdmin,
  esquemasRechazar,
  esquemasSubirComprobante,
} from './pagos.schemas.js';
import type { PagosService } from './pagos.service.js';

/**
 * Capa HTTP de los pagos: lee la petición ya validada, llama al servicio y responde.
 * Sin lógica de negocio (RNF-07). El usuario SIEMPRE sale del token (RN-05).
 */
export interface PagosController {
  obtenerConfiguracion: RequestHandler;
  guardarConfiguracion: RequestHandler;
  pagoDelCliente: RequestHandler;
  subirComprobante: RequestHandler;
  enlaceComprobanteCliente: RequestHandler;
  pagoAdmin: RequestHandler;
  registrarEfectivo: RequestHandler;
  registrarTransferencia: RequestHandler;
  listar: RequestHandler;
  confirmar: RequestHandler;
  rechazar: RequestHandler;
  enlaceComprobanteAdmin: RequestHandler;
  archivoComprobante: RequestHandler;
}

export function crearPagosController(servicio: PagosService): PagosController {
  return {
    obtenerConfiguracion: async (_req, res) => {
      res.status(200).json(await servicio.obtenerConfiguracion());
    },
    guardarConfiguracion: async (_req, res) => {
      const { body } = datosValidados(res, esquemasGuardarConfiguracion);
      res.status(200).json(await servicio.guardarConfiguracion(idUsuarioActual(res), body));
    },
    pagoDelCliente: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.pagoDelCliente(idUsuarioActual(res), params.id));
    },
    subirComprobante: async (req, res) => {
      const { params, body } = datosValidados(res, esquemasSubirComprobante);
      // multer deja el archivo del campo «comprobante» en req.file (JSON: no hay).
      const archivo = req.file ? { contenido: req.file.buffer } : null;
      res
        .status(201)
        .json(await servicio.subirComprobante(idUsuarioActual(res), params.id, body, archivo));
    },
    enlaceComprobanteCliente: async (_req, res) => {
      const { params } = datosValidados(res, esquemasComprobanteCliente);
      res
        .status(200)
        .set('Cache-Control', 'no-store')
        .json(
          await servicio.enlaceComprobanteCliente(idUsuarioActual(res), params.id, params.pagoId),
        );
    },
    pagoAdmin: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.pagoAdmin(params.id));
    },
    registrarEfectivo: async (_req, res) => {
      const { params, body } = datosValidados(res, esquemasPagoEfectivo);
      res
        .status(201)
        .json(await servicio.registrarAdmin(idUsuarioActual(res), params.id, 'EFECTIVO', body));
    },
    registrarTransferencia: async (_req, res) => {
      const { params, body } = datosValidados(res, esquemasPagoTransferenciaAdmin);
      res
        .status(201)
        .json(
          await servicio.registrarAdmin(idUsuarioActual(res), params.id, 'TRANSFERENCIA', body),
        );
    },
    listar: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListar);
      res.status(200).json(await servicio.listar(query));
    },
    confirmar: async (_req, res) => {
      const { params } = datosValidados(res, esquemasConfirmar);
      res.status(200).json(await servicio.confirmar(idUsuarioActual(res), params.id));
    },
    rechazar: async (_req, res) => {
      const { params, body } = datosValidados(res, esquemasRechazar);
      res.status(200).json(await servicio.rechazar(idUsuarioActual(res), params.id, body.motivo));
    },
    enlaceComprobanteAdmin: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res
        .status(200)
        .set('Cache-Control', 'no-store')
        .json(await servicio.enlaceComprobanteAdmin(params.id));
    },
    archivoComprobante: async (_req, res) => {
      const { params, query } = datosValidados(res, esquemasArchivoComprobante);
      const archivo = await servicio.leerComprobante(params.pagoId, query.caduca, query.firma);
      res
        .status(200)
        .set({
          'Content-Type': archivo.tipoMime,
          // Privado: ningún proxy ni caché compartida lo guarda, y solo mientras dure el enlace.
          'Cache-Control': `private, max-age=${String(archivo.segundosRestantes)}`,
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Content-Disposition': 'inline',
        })
        .send(archivo.contenido);
    },
  };
}
