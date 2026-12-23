import type { RequestHandler } from 'express';

import { idUsuarioActual } from '../../shared/middlewares/usuario-actual.js';
import { datosValidados } from '../../shared/middlewares/validate.js';
import {
  esquemasListar,
  esquemasMarcarLeida,
  esquemasPendientesAdmin,
} from './notificaciones.schemas.js';
import type { NotificacionesService } from './notificaciones.service.js';

/**
 * Capa HTTP de los avisos (6.1, RF-20). Sin lógica de negocio (RNF-07).
 * El usuario SIEMPRE sale del token (RN-05).
 */
export interface NotificacionesController {
  listar: RequestHandler;
  contador: RequestHandler;
  marcarLeida: RequestHandler;
  marcarTodas: RequestHandler;
  pendientesAdmin: RequestHandler;
}

export function crearNotificacionesController(
  servicio: NotificacionesService,
): NotificacionesController {
  return {
    listar: async (_req, res) => {
      const { query } = datosValidados(res, esquemasListar);
      res.status(200).json(await servicio.listar(idUsuarioActual(res), query));
    },
    contador: async (_req, res) => {
      res.status(200).json(await servicio.contador(idUsuarioActual(res)));
    },
    marcarLeida: async (_req, res) => {
      const { params } = datosValidados(res, esquemasMarcarLeida);
      res.status(200).json(await servicio.marcarLeida(idUsuarioActual(res), params.id));
    },
    marcarTodas: async (_req, res) => {
      res.status(200).json(await servicio.marcarTodas(idUsuarioActual(res)));
    },
    pendientesAdmin: async (_req, res) => {
      const { query } = datosValidados(res, esquemasPendientesAdmin);
      res.status(200).json(await servicio.pendientesAdmin(query.limite));
    },
  };
}
