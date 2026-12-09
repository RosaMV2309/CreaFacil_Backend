import type { RequestHandler } from 'express';

import { idUsuarioActual } from '../../shared/middlewares/usuario-actual.js';
import { datosValidados } from '../../shared/middlewares/validate.js';
import {
  esquemasCalcular,
  esquemasCrear,
  esquemasEnviar,
  esquemasId,
  esquemasListar,
} from './cotizaciones.schemas.js';
import type { CotizacionesService } from './cotizaciones.service.js';

/**
 * Capa HTTP de las cotizaciones: lee la petición ya validada, llama al servicio y responde.
 * Sin lógica de negocio (RNF-07). El cliente SIEMPRE sale del token (RN-05).
 */
export interface CotizacionesController {
  calcular: RequestHandler;
  crear: RequestHandler;
  listarMias: RequestHandler;
  obtenerMia: RequestHandler;
  aceptar: RequestHandler;
  rechazar: RequestHandler;
  listarAdmin: RequestHandler;
  obtenerAdmin: RequestHandler;
  enviar: RequestHandler;
}

export function crearCotizacionesController(servicio: CotizacionesService): CotizacionesController {
  return {
    calcular: async (_req, res) => {
      const { body } = datosValidados(res, esquemasCalcular);
      res.status(200).json(await servicio.calcular(body));
    },
    crear: async (_req, res) => {
      const { body } = datosValidados(res, esquemasCrear);
      res.status(201).json(await servicio.crear(idUsuarioActual(res), body));
    },
    listarMias: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListar);
      res.status(200).json(await servicio.listarDelCliente(idUsuarioActual(res), query));
    },
    obtenerMia: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.obtenerDelCliente(idUsuarioActual(res), params.id));
    },
    aceptar: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.aceptar(idUsuarioActual(res), params.id));
    },
    rechazar: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.rechazar(idUsuarioActual(res), params.id));
    },
    listarAdmin: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListar);
      res.status(200).json(await servicio.listarAdmin(query));
    },
    obtenerAdmin: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.obtenerAdmin(params.id));
    },
    enviar: async (_req, res) => {
      const { params, body } = datosValidados(res, esquemasEnviar);
      res.status(200).json(await servicio.enviar(params.id, body));
    },
  };
}
