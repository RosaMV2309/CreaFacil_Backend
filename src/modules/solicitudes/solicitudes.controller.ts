import type { RequestHandler } from 'express';

import { idUsuarioActual } from '../../shared/middlewares/usuario-actual.js';
import { datosValidados } from '../../shared/middlewares/validate.js';
import {
  esquemasCrear,
  esquemasId,
  esquemasImagenPrivada,
  esquemasListar,
  esquemasResponder,
} from './solicitudes.schemas.js';
import type { SolicitudesService } from './solicitudes.service.js';

/**
 * Capa HTTP de las solicitudes: lee la petición ya validada, llama al servicio y responde.
 * Sin lógica de negocio (RNF-07). El cliente SIEMPRE sale del token (RN-05).
 */
export interface SolicitudesController {
  crear: RequestHandler;
  listarMias: RequestHandler;
  obtenerMia: RequestHandler;
  listarAdmin: RequestHandler;
  obtenerAdmin: RequestHandler;
  responder: RequestHandler;
  imagenPrivada: RequestHandler;
}

export function crearSolicitudesController(servicio: SolicitudesService): SolicitudesController {
  return {
    crear: async (req, res) => {
      const { body } = datosValidados(res, esquemasCrear);
      // multer deja los archivos del campo «imagenes» en req.files (lista); en JSON no hay.
      const archivos = Array.isArray(req.files) ? req.files : [];
      res.status(201).json(
        await servicio.crear(
          idUsuarioActual(res),
          body,
          archivos.map((archivo) => ({ contenido: archivo.buffer })),
        ),
      );
    },
    listarMias: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListar);
      res.status(200).json(await servicio.listarDelCliente(idUsuarioActual(res), query));
    },
    obtenerMia: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.obtenerDelCliente(idUsuarioActual(res), params.id));
    },
    listarAdmin: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListar);
      res.status(200).json(await servicio.listarAdmin(query));
    },
    obtenerAdmin: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.obtenerAdmin(params.id));
    },
    responder: async (_req, res) => {
      const { params, body } = datosValidados(res, esquemasResponder);
      res.status(200).json(await servicio.responder(params.id, body));
    },
    imagenPrivada: async (_req, res) => {
      const { params, query } = datosValidados(res, esquemasImagenPrivada);
      const imagen = await servicio.leerImagenPrivada(params.imagenId, query.caduca, query.firma);
      res
        .status(200)
        .set({
          'Content-Type': imagen.tipoMime,
          // Privada: ningún proxy ni caché compartida la guarda, y solo mientras dure el enlace.
          'Cache-Control': `private, max-age=${String(imagen.segundosRestantes)}`,
          // Las apps Flutter web (otro origen) la muestran con <img>.
          'Cross-Origin-Resource-Policy': 'cross-origin',
          'Content-Disposition': 'inline',
        })
        .send(imagen.contenido);
    },
  };
}
