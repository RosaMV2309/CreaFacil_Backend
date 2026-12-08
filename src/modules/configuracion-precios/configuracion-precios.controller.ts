import type { RequestHandler } from 'express';

import { idUsuarioActual } from '../../shared/middlewares/usuario-actual.js';
import { datosValidados } from '../../shared/middlewares/validate.js';
import { esquemasCrearConfiguracion } from './configuracion-precios.schemas.js';
import type { ConfiguracionPreciosService } from './configuracion-precios.service.js';

/**
 * Capa HTTP de la configuración de precios: lee la petición ya validada, llama al servicio y
 * responde. Sin lógica de negocio (RNF-07). La autora del cambio sale del token.
 */
export interface ConfiguracionPreciosController {
  obtener: RequestHandler;
  crear: RequestHandler;
}

export function crearConfiguracionPreciosController(
  servicio: ConfiguracionPreciosService,
): ConfiguracionPreciosController {
  return {
    obtener: async (_req, res) => {
      res.status(200).json(await servicio.obtener());
    },
    crear: async (_req, res) => {
      const { body } = datosValidados(res, esquemasCrearConfiguracion);
      const resultado = await servicio.crear(body, idUsuarioActual(res));
      // 201 solo si se creó una versión; 200 si los valores eran los mismos (RF-08, idempotente).
      res.status(resultado.creada ? 201 : 200).json(resultado);
    },
  };
}
