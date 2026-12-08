import { Router } from 'express';

import type { PrismaClient } from '../../shared/database/prisma.js';
import { validate } from '../../shared/middlewares/validate.js';
import { crearConfiguracionPreciosController } from './configuracion-precios.controller.js';
import { crearConfiguracionPreciosRepository } from './configuracion-precios.repository.js';
import { esquemasCrearConfiguracion } from './configuracion-precios.schemas.js';
import { crearConfiguracionPreciosService } from './configuracion-precios.service.js';

/**
 * Configuración de precios de la administradora, en `/api/v1/admin/configuracion-precios` (RF-08).
 *
 * NO añade auth ni requireRole: los aplica UNA vez el grupo `/admin` (MODULOS_ADMIN).
 * Solo GET (vigente + historial) y POST (versión nueva). No hay PATCH, PUT ni DELETE: una versión
 * no se edita ni se borra (esas rutas responden 404 RUTA_NO_ENCONTRADA).
 */
export function crearConfiguracionPreciosAdminRouter(prisma: PrismaClient): Router {
  const controlador = crearConfiguracionPreciosController(
    crearConfiguracionPreciosService(crearConfiguracionPreciosRepository(prisma)),
  );

  const router = Router();
  router.get('/', controlador.obtener);
  router.post('/', validate(esquemasCrearConfiguracion), controlador.crear);
  return router;
}
