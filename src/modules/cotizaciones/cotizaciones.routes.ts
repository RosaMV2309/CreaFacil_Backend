import { type RequestHandler, Router } from 'express';

import type { PrismaClient } from '../../shared/database/prisma.js';
import { crearAuth } from '../../shared/middlewares/auth.js';
import { requireRole } from '../../shared/middlewares/require-role.js';
import { validate } from '../../shared/middlewares/validate.js';
import type { ServicioTokens } from '../../shared/security/tokens.js';
import type { Avisador } from '../notificaciones/avisos.js';
import { crearAvisadorPrisma } from '../notificaciones/notificaciones.routes.js';
import { crearCotizacionesController } from './cotizaciones.controller.js';
import { crearCotizacionesRepository } from './cotizaciones.repository.js';
import {
  esquemasCalcular,
  esquemasCrear,
  esquemasEnviar,
  esquemasId,
  esquemasListar,
} from './cotizaciones.schemas.js';
import { crearCotizacionesService } from './cotizaciones.service.js';

function crearControlador(prisma: PrismaClient, avisos?: Avisador) {
  return crearCotizacionesController(
    crearCotizacionesService(crearCotizacionesRepository(prisma), avisos),
  );
}

export interface DependenciasCotizaciones {
  readonly prisma: PrismaClient;
  readonly tokens: ServicioTokens;
  /** Límite de peticiones del cálculo público (COTIZACION_CALCULO_*). */
  readonly limitadorCalculo: RequestHandler;
}

/**
 * Cotizaciones del CLIENTE en `/api/v1/cotizaciones` (RF-06, RF-07, RF-09, RF-11, RN-05).
 * - `POST /calcular` es PÚBLICO (sin sesión) y con límite de peticiones: solo devuelve el valor.
 * - El resto exige sesión de CLIENTE (la administradora usa `/api/v1/admin/cotizaciones` → 403).
 *   `auth` y el rol van ANTES de validar: sin token → 401, no 400.
 */
export function crearCotizacionesRouter({
  prisma,
  tokens,
  limitadorCalculo,
}: DependenciasCotizaciones): Router {
  const controlador = crearControlador(prisma);
  const router = Router();
  router.post('/calcular', limitadorCalculo, validate(esquemasCalcular), controlador.calcular);

  const cliente = [crearAuth(tokens), requireRole('CLIENTE')];
  router.post('/', ...cliente, validate(esquemasCrear), controlador.crear);
  router.get('/', ...cliente, validate(esquemasListar), controlador.listarMias);
  router.get('/:id', ...cliente, validate(esquemasId), controlador.obtenerMia);
  router.patch('/:id/aceptar', ...cliente, validate(esquemasId), controlador.aceptar);
  router.patch('/:id/rechazar', ...cliente, validate(esquemasId), controlador.rechazar);
  return router;
}

/**
 * Cotizaciones de la administradora en `/api/v1/admin/cotizaciones` (RF-09, RF-11, RN-01).
 * NO añade auth ni requireRole: los aplica UNA vez el grupo `/admin` (MODULOS_ADMIN).
 */
export function crearCotizacionesAdminRouter(prisma: PrismaClient, avisos?: Avisador): Router {
  // RF-20: al enviar, aviso «cotización disponible» al cliente.
  const controlador = crearControlador(prisma, avisos ?? crearAvisadorPrisma(prisma));
  const router = Router();
  router.get('/', validate(esquemasListar), controlador.listarAdmin);
  router.get('/:id', validate(esquemasId), controlador.obtenerAdmin);
  router.patch('/:id/enviar', validate(esquemasEnviar), controlador.enviar);
  return router;
}
