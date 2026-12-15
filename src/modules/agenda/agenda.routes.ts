import { Router } from 'express';

import type { PrismaClient } from '../../shared/database/prisma.js';
import { validate } from '../../shared/middlewares/validate.js';
import { crearAgendaController } from './agenda.controller.js';
import { crearAgendaRepository } from './agenda.repository.js';
import { esquemasAgenda, esquemasComprobar } from './agenda.schemas.js';
import { type AgendaService, crearAgendaService } from './agenda.service.js';

export interface OpcionesAgenda {
  /** RN-06 (propuesta): AGENDA_EXIGIR_ANTICIPO. */
  readonly exigirAnticipo: boolean;
  /** AGENDA_RANGO_MAX_DIAS. */
  readonly rangoMaximoDias: number;
}

/** Servicio de la agenda con su repositorio de Prisma. */
export function crearModuloAgenda(
  prisma: PrismaClient,
  opciones: Partial<OpcionesAgenda> = {},
): AgendaService {
  return crearAgendaService({ repositorio: crearAgendaRepository(prisma), ...opciones });
}

/**
 * Agenda de la administradora en `/api/v1/admin/agenda` (RF-15, RF-17, RF-19).
 * NO añade auth ni requireRole: los aplica UNA vez el grupo `/admin` (MODULOS_ADMIN).
 */
export function crearAgendaAdminRouter(servicio: AgendaService): Router {
  const controlador = crearAgendaController(servicio);
  const router = Router();
  router.get('/', validate(esquemasAgenda), controlador.obtener);
  router.post('/comprobar', validate(esquemasComprobar), controlador.comprobar);
  return router;
}
