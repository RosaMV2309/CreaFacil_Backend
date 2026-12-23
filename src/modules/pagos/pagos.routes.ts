import { Router } from 'express';

import { randomBytes, randomUUID } from 'node:crypto';

import {
  type AlmacenamientoArchivos,
  TAMANO_MAXIMO_FOTO,
} from '../../shared/almacenamiento/almacenamiento.js';
import { CADUCIDAD_URL_FIRMADA_POR_DEFECTO } from '../../shared/almacenamiento/cloudinary.js';
import {
  COMPROBANTE_LADO_MAXIMO,
  COMPROBANTE_PESO_OBJETIVO_KB,
  crearProcesadorImagen,
} from '../../shared/imagenes/procesar-imagen.js';
import { crearModuloAgenda } from '../agenda/agenda.routes.js';
import type { ComprobadorAgenda } from '../agenda/agenda.service.js';
import type { Avisador } from '../notificaciones/avisos.js';
import { crearAvisadorPrisma } from '../notificaciones/notificaciones.routes.js';
import type { PrismaClient } from '../../shared/database/prisma.js';
import { crearAuth } from '../../shared/middlewares/auth.js';
import { requireRole } from '../../shared/middlewares/require-role.js';
import { validate } from '../../shared/middlewares/validate.js';
import type { ServicioTokens } from '../../shared/security/tokens.js';
import { crearFirmadorEnlaces } from '../solicitudes/imagenes-solicitud.js';
import { crearRecepcionComprobante } from './comprobante.js';
import { crearPagosController } from './pagos.controller.js';
import { crearPagosRepository } from './pagos.repository.js';
import {
  esquemasArchivoComprobante,
  esquemasComprobanteCliente,
  esquemasConfirmar,
  esquemasGuardarConfiguracion,
  esquemasId,
  esquemasListar,
  esquemasPagoEfectivo,
  esquemasPagoTransferenciaAdmin,
  esquemasRechazar,
  esquemasSubirComprobante,
} from './pagos.schemas.js';
import { crearPagosService, type PagosService } from './pagos.service.js';

export interface OpcionesPagos {
  /** FOTO_MAX_MB en bytes. */
  readonly tamanoMaximo: number;
  /** PUBLIC_BASE_URL */
  readonly urlBase: string;
  /** Secreto de los enlaces temporales (derivado de JWT_SECRET). */
  readonly secreto: string;
  /** CLOUDINARY_URL_FIRMADA_SEGUNDOS */
  readonly caducidadSegundos: number;
  /** Agenda para el aviso de cruces al confirmar el anticipo (RF-18). */
  readonly agenda: ComprobadorAgenda;
  /** COMPROBANTE_LADO_MAXIMO: lado más largo del comprobante guardado, en px. */
  readonly ladoMaximoComprobante: number;
  /** COMPROBANTE_PESO_OBJETIVO_KB: peso objetivo del comprobante guardado, en KB. */
  readonly pesoObjetivoComprobanteKb: number;
  /** Avisos dentro de la app (6.1, RF-20). Por defecto, los de la misma base de datos. */
  readonly avisos: Avisador;
}

export interface ModuloPagos {
  readonly servicio: PagosService;
  readonly tamanoMaximo: number;
}

export function crearModuloPagos(
  prisma: PrismaClient,
  almacenamiento: AlmacenamientoArchivos,
  opciones: Partial<OpcionesPagos> = {},
): ModuloPagos {
  const config = {
    tamanoMaximo: TAMANO_MAXIMO_FOTO,
    urlBase: 'http://localhost:3000',
    caducidadSegundos: CADUCIDAD_URL_FIRMADA_POR_DEFECTO,
    ladoMaximoComprobante: COMPROBANTE_LADO_MAXIMO,
    pesoObjetivoComprobanteKb: COMPROBANTE_PESO_OBJETIVO_KB,
    // Sin secreto explícito (p. ej. en pruebas del grupo /admin), uno aleatorio por proceso.
    secreto: randomBytes(32).toString('hex'),
    ...opciones,
  };
  const servicio = crearPagosService({
    repositorio: crearPagosRepository(prisma),
    almacenamiento,
    firmador: crearFirmadorEnlaces({
      secreto: config.secreto,
      segundos: config.caducidadSegundos,
      ambito: 'comprobante-pago',
    }),
    urlBase: config.urlBase,
    uuid: randomUUID,
    tamanoMaximo: config.tamanoMaximo,
    // Comprobantes legibles: más resolución que las fotos del catálogo y de las solicitudes.
    procesar: crearProcesadorImagen({
      ladoMaximo: config.ladoMaximoComprobante,
      bytesObjetivo: config.pesoObjetivoComprobanteKb * 1024,
    }),
    // Sin agenda explícita (p. ej. pruebas del grupo /admin), la de la misma base de datos.
    agenda: config.agenda ?? crearModuloAgenda(prisma),
    avisos: config.avisos ?? crearAvisadorPrisma(prisma),
  });
  return { servicio, tamanoMaximo: config.tamanoMaximo };
}

/**
 * Pagos del CLIENTE bajo `/api/v1/pedidos` (RN-05): datos de pago de SU pedido, subida del
 * comprobante del anticipo y enlace temporal a sus comprobantes. `auth` y el rol van ANTES de leer
 * el formulario: sin token → 401 sin recibir el archivo.
 */
export function crearPagosClienteRouter(modulo: ModuloPagos, tokens: ServicioTokens): Router {
  const controlador = crearPagosController(modulo.servicio);
  const router = Router();
  const cliente = [crearAuth(tokens), requireRole('CLIENTE')];
  router.get('/:id/pago', ...cliente, validate(esquemasId), controlador.pagoDelCliente);
  router.post(
    '/:id/pagos',
    ...cliente,
    crearRecepcionComprobante(modulo.tamanoMaximo),
    validate(esquemasSubirComprobante),
    controlador.subirComprobante,
  );
  router.get(
    '/:id/pagos/:pagoId/comprobante',
    ...cliente,
    validate(esquemasComprobanteCliente),
    controlador.enlaceComprobanteCliente,
  );
  return router;
}

/** `/api/v1/admin/configuracion-pagos` (sin auth propia: la aplica el grupo `/admin`). */
export function crearConfiguracionPagosAdminRouter(servicio: PagosService): Router {
  const controlador = crearPagosController(servicio);
  const router = Router();
  router.get('/', controlador.obtenerConfiguracion);
  router.put('/', validate(esquemasGuardarConfiguracion), controlador.guardarConfiguracion);
  return router;
}

/** `/api/v1/admin/pagos`: bandeja de comprobantes, verificación y enlace al comprobante. */
export function crearPagosAdminRouter(servicio: PagosService): Router {
  const controlador = crearPagosController(servicio);
  const router = Router();
  router.get('/', validate(esquemasListar), controlador.listar);
  router.get('/:id/comprobante', validate(esquemasId), controlador.enlaceComprobanteAdmin);
  router.patch('/:id/confirmar', validate(esquemasConfirmar), controlador.confirmar);
  router.patch('/:id/rechazar', validate(esquemasRechazar), controlador.rechazar);
  return router;
}

/** `/api/v1/admin/pedidos/:id/pago(s)`: datos de pago del pedido y pagos que registra la admin. */
export function crearPagosDePedidoAdminRouter(servicio: PagosService): Router {
  const controlador = crearPagosController(servicio);
  const router = Router();
  router.get('/:id/pago', validate(esquemasId), controlador.pagoAdmin);
  router.post('/:id/pagos/efectivo', validate(esquemasPagoEfectivo), controlador.registrarEfectivo);
  router.post(
    '/:id/pagos/transferencia',
    validate(esquemasPagoTransferenciaAdmin),
    controlador.registrarTransferencia,
  );
  return router;
}

/**
 * Enlaces temporales de los comprobantes guardados en disco: `/api/v1/archivos/comprobantes`.
 * Sin sesión: la protección es la FIRMA (solo la API la genera, tras comprobar el permiso).
 */
export function crearArchivosComprobantesRouter(servicio: PagosService): Router {
  const controlador = crearPagosController(servicio);
  const router = Router();
  router.get(
    '/comprobantes/:pagoId',
    validate(esquemasArchivoComprobante),
    controlador.archivoComprobante,
  );
  return router;
}
