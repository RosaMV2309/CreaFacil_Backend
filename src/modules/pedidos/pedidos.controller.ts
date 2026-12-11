import type { RequestHandler } from 'express';

import { idUsuarioActual } from '../../shared/middlewares/usuario-actual.js';
import { datosValidados } from '../../shared/middlewares/validate.js';
import {
  esquemasCambiarEstado,
  esquemasCrear,
  esquemasEditar,
  esquemasId,
  esquemasListarAdmin,
  esquemasListarCliente,
} from './pedidos.schemas.js';
import type { PedidosService } from './pedidos.service.js';

/**
 * Capa HTTP de los pedidos: lee la petición ya validada, llama al servicio y responde.
 * Sin lógica de negocio (RNF-07). El usuario SIEMPRE sale del token (RN-05).
 */
export interface PedidosController {
  crear: RequestHandler;
  cambiarEstado: RequestHandler;
  editar: RequestHandler;
  listarAdmin: RequestHandler;
  obtenerAdmin: RequestHandler;
  listarMios: RequestHandler;
  obtenerMio: RequestHandler;
}

export function crearPedidosController(servicio: PedidosService): PedidosController {
  return {
    crear: async (_req, res) => {
      const { body } = datosValidados(res, esquemasCrear);
      res.status(201).json(await servicio.crear(idUsuarioActual(res), body));
    },
    cambiarEstado: async (_req, res) => {
      const { params, body } = datosValidados(res, esquemasCambiarEstado);
      res.status(200).json(await servicio.cambiarEstado(idUsuarioActual(res), params.id, body));
    },
    editar: async (_req, res) => {
      const { params, body } = datosValidados(res, esquemasEditar);
      res.status(200).json(await servicio.editar(params.id, body));
    },
    listarAdmin: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListarAdmin);
      res.status(200).json(await servicio.listarAdmin(query));
    },
    obtenerAdmin: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.obtenerAdmin(params.id));
    },
    listarMios: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListarCliente);
      res.status(200).json(await servicio.listarDelCliente(idUsuarioActual(res), query));
    },
    obtenerMio: async (_req, res) => {
      const { params } = datosValidados(res, esquemasId);
      res.status(200).json(await servicio.obtenerDelCliente(idUsuarioActual(res), params.id));
    },
  };
}
