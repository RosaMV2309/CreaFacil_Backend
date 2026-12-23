import { Router } from 'express';

import type { PrismaClient } from '../../shared/database/prisma.js';
import { crearAuth } from '../../shared/middlewares/auth.js';
import { requireRole } from '../../shared/middlewares/require-role.js';
import { validate } from '../../shared/middlewares/validate.js';
import type { ServicioTokens } from '../../shared/security/tokens.js';
import { type Avisador, crearAvisador } from './avisos.js';
import { crearNotificacionesController } from './notificaciones.controller.js';
import { crearNotificacionesRepository } from './notificaciones.repository.js';
import {
  esquemasListar,
  esquemasMarcarLeida,
  esquemasMarcarTodas,
  esquemasPendientesAdmin,
} from './notificaciones.schemas.js';
import {
  crearNotificacionesService,
  type NotificacionesService,
} from './notificaciones.service.js';

/** Avisador que guarda en la tabla `notificaciones` (lo usan los demás módulos). */
export function crearAvisadorPrisma(prisma: PrismaClient): Avisador {
  const repositorio = crearNotificacionesRepository(prisma);
  return crearAvisador({ guardar: (aviso) => repositorio.crear(aviso) });
}

export function crearModuloNotificaciones(
  prisma: PrismaClient,
  opciones: { diasEntrega?: number } = {},
): NotificacionesService {
  return crearNotificacionesService({
    repositorio: crearNotificacionesRepository(prisma),
    ...(opciones.diasEntrega === undefined ? {} : { diasEntrega: opciones.diasEntrega }),
  });
}

/**
 * Avisos del CLIENTE en `/api/v1/notificaciones` (RF-20, RN-05). La administradora → 403.
 * `auth` y el rol van ANTES de validar: sin token → 401, no 400.
 */
export function crearNotificacionesRouter(
  servicio: NotificacionesService,
  tokens: ServicioTokens,
): Router {
  const controlador = crearNotificacionesController(servicio);
  const router = Router();
  router.use(crearAuth(tokens), requireRole('CLIENTE'));
  router.get('/', validate(esquemasListar), controlador.listar);
  router.get('/contador', controlador.contador);
  router.patch('/leidas', validate(esquemasMarcarTodas), controlador.marcarTodas);
  router.patch('/:id/leida', validate(esquemasMarcarLeida), controlador.marcarLeida);
  return router;
}

/**
 * Pendientes de la administradora en `/api/v1/admin/notificaciones` (comprobantes por revisar y
 * solicitudes por responder). NO añade auth ni requireRole: los aplica el grupo `/admin`.
 */
export function crearNotificacionesAdminRouter(servicio: NotificacionesService): Router {
  const controlador = crearNotificacionesController(servicio);
  const router = Router();
  router.get('/', validate(esquemasPendientesAdmin), controlador.pendientesAdmin);
  return router;
}
