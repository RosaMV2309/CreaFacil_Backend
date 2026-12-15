import type { RequestHandler } from 'express';

import { datosValidados } from '../../shared/middlewares/validate.js';
import { esquemasAgenda, esquemasComprobar } from './agenda.schemas.js';
import type { AgendaService } from './agenda.service.js';

/** Capa HTTP de la agenda: sin lógica de negocio (RNF-07). */
export interface AgendaController {
  obtener: RequestHandler;
  comprobar: RequestHandler;
}

export function crearAgendaController(servicio: AgendaService): AgendaController {
  return {
    obtener: async (_req, res) => {
      const { query } = datosValidados(res, esquemasAgenda);
      res.status(200).json(await servicio.obtener(query));
    },
    comprobar: async (_req, res) => {
      const { body } = datosValidados(res, esquemasComprobar);
      res.status(200).json(await servicio.comprobarFechas(body));
    },
  };
}
