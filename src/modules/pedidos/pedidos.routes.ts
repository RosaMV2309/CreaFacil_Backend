import { Router } from 'express';

import type { PrismaClient } from '../../shared/database/prisma.js';
import { crearAuth } from '../../shared/middlewares/auth.js';
import { requireRole } from '../../shared/middlewares/require-role.js';
import { validate } from '../../shared/middlewares/validate.js';
import type { ServicioTokens } from '../../shared/security/tokens.js';
import { crearModuloAgenda } from '../agenda/agenda.routes.js';
import type { ComprobadorAgenda } from '../agenda/agenda.service.js';
import type { Avisador } from '../notificaciones/avisos.js';
import { crearAvisadorPrisma } from '../notificaciones/notificaciones.routes.js';
import { crearPedidosController } from './pedidos.controller.js';
import { crearPedidosRepository } from './pedidos.repository.js';
import {
  esquemasCambiarEstado,
  esquemasCrear,
  esquemasEditar,
  esquemasId,
  esquemasListarAdmin,
  esquemasListarCliente,
} from './pedidos.schemas.js';
import { crearPedidosService } from './pedidos.service.js';

function crearControlador(prisma: PrismaClient, agenda?: ComprobadorAgenda, avisos?: Avisador) {
  return crearPedidosController(
    crearPedidosService({
      repositorio: crearPedidosRepository(prisma),
      agenda: agenda ?? crearModuloAgenda(prisma),
      avisos: avisos ?? crearAvisadorPrisma(prisma),
    }),
  );
}

/**
 * Pedidos del CLIENTE en `/api/v1/pedidos` (RF-14, RN-05): solo consulta de los suyos.
 * La administradora usa `/api/v1/admin/pedidos` (aquí → 403).
 */
export function crearPedidosRouter(prisma: PrismaClient, tokens: ServicioTokens): Router {
  const controlador = crearControlador(prisma);
  const router = Router();
  const cliente = [crearAuth(tokens), requireRole('CLIENTE')];
  router.get('/', ...cliente, validate(esquemasListarCliente), controlador.listarMios);
  router.get('/:id', ...cliente, validate(esquemasId), controlador.obtenerMio);
  return router;
}

/**
 * Pedidos de la administradora en `/api/v1/admin/pedidos` (RF-12, RF-13, RF-16; aviso de agenda RF-18).
 * NO añade auth ni requireRole: los aplica UNA vez el grupo `/admin` (MODULOS_ADMIN).
 */
export function crearPedidosAdminRouter(
  prisma: PrismaClient,
  agenda?: ComprobadorAgenda,
  avisos?: Avisador,
): Router {
  const controlador = crearControlador(prisma, agenda, avisos);
  const router = Router();
  router.post('/', validate(esquemasCrear), controlador.crear);
  router.get('/', validate(esquemasListarAdmin), controlador.listarAdmin);
  router.get('/:id', validate(esquemasId), controlador.obtenerAdmin);
  router.patch('/:id', validate(esquemasEditar), controlador.editar);
  router.patch('/:id/estado', validate(esquemasCambiarEstado), controlador.cambiarEstado);
  return router;
}
