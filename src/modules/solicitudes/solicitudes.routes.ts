import { Router } from 'express';

import { randomBytes, randomUUID } from 'node:crypto';

import {
  type AlmacenamientoArchivos,
  TAMANO_MAXIMO_FOTO,
} from '../../shared/almacenamiento/almacenamiento.js';
import { CADUCIDAD_URL_FIRMADA_POR_DEFECTO } from '../../shared/almacenamiento/cloudinary.js';
import type { PrismaClient } from '../../shared/database/prisma.js';
import { crearAuth } from '../../shared/middlewares/auth.js';
import { requireRole } from '../../shared/middlewares/require-role.js';
import { validate } from '../../shared/middlewares/validate.js';
import type { ServicioTokens } from '../../shared/security/tokens.js';
import { crearCotizacionesRepository } from '../cotizaciones/cotizaciones.repository.js';
import { crearCotizacionesService } from '../cotizaciones/cotizaciones.service.js';
import type { Avisador } from '../notificaciones/avisos.js';
import { crearAvisadorPrisma } from '../notificaciones/notificaciones.routes.js';
import { crearFirmadorEnlaces, crearRecepcionImagenes } from './imagenes-solicitud.js';
import { crearSolicitudesController } from './solicitudes.controller.js';
import { crearSolicitudesRepository } from './solicitudes.repository.js';
import {
  esquemasCrear,
  esquemasId,
  esquemasImagenPrivada,
  esquemasListar,
  esquemasResponder,
} from './solicitudes.schemas.js';
import { crearSolicitudesService, type SolicitudesService } from './solicitudes.service.js';

export interface OpcionesSolicitudes {
  /** SOLICITUD_MIN_DIAS */
  readonly minDias: number;
  /** SOLICITUD_MAX_IMAGENES */
  readonly maxImagenes: number;
  /** FOTO_MAX_MB en bytes. */
  readonly tamanoMaximo: number;
  /** PUBLIC_BASE_URL */
  readonly urlBase: string;
  /** Secreto de los enlaces temporales (derivado de JWT_SECRET). */
  readonly secreto: string;
  /** CLOUDINARY_URL_FIRMADA_SEGUNDOS: caducidad de los enlaces temporales. */
  readonly caducidadSegundos: number;
  /** Avisos dentro de la app (6.1, RF-20). Por defecto, los de la misma base de datos. */
  readonly avisos: Avisador;
}

/** Módulo de solicitudes ya montado: el servicio y el límite de imágenes de la recepción. */
export interface ModuloSolicitudes {
  readonly servicio: SolicitudesService;
  readonly maxImagenes: number;
  readonly tamanoMaximo: number;
}

export const OPCIONES_SOLICITUDES_POR_DEFECTO = {
  minDias: 1,
  maxImagenes: 5,
  tamanoMaximo: TAMANO_MAXIMO_FOTO,
  urlBase: 'http://localhost:3000',
  caducidadSegundos: CADUCIDAD_URL_FIRMADA_POR_DEFECTO,
} as const;

export function crearModuloSolicitudes(
  prisma: PrismaClient,
  almacenamiento: AlmacenamientoArchivos,
  opciones: Partial<OpcionesSolicitudes> = {},
): ModuloSolicitudes {
  const config = {
    ...OPCIONES_SOLICITUDES_POR_DEFECTO,
    // Sin secreto explícito (p. ej. en pruebas del grupo /admin), uno aleatorio por proceso.
    secreto: randomBytes(32).toString('hex'),
    ...opciones,
  };
  const cotizacionesRepositorio = crearCotizacionesRepository(prisma);
  const servicio = crearSolicitudesService({
    repositorio: crearSolicitudesRepository(prisma),
    cotizaciones: crearCotizacionesService(cotizacionesRepositorio),
    cotizacionesRepositorio,
    almacenamiento,
    firmador: crearFirmadorEnlaces({
      secreto: config.secreto,
      segundos: config.caducidadSegundos,
    }),
    urlBase: config.urlBase,
    uuid: randomUUID,
    minDias: config.minDias,
    tamanoMaximo: config.tamanoMaximo,
    avisos: config.avisos ?? crearAvisadorPrisma(prisma),
  });
  return { servicio, maxImagenes: config.maxImagenes, tamanoMaximo: config.tamanoMaximo };
}

/**
 * Solicitudes del CLIENTE en `/api/v1/solicitudes` (RF-10, RF-14, RN-05). Todo exige sesión de
 * CLIENTE (la administradora usa `/api/v1/admin/solicitudes` → 403). `auth` y el rol van ANTES de
 * leer el formulario: sin token → 401 sin recibir los archivos.
 */
export function crearSolicitudesRouter(modulo: ModuloSolicitudes, tokens: ServicioTokens): Router {
  const controlador = crearSolicitudesController(modulo.servicio);
  const router = Router();
  const cliente = [crearAuth(tokens), requireRole('CLIENTE')];
  router.post(
    '/',
    ...cliente,
    crearRecepcionImagenes(modulo.maxImagenes, modulo.tamanoMaximo),
    validate(esquemasCrear),
    controlador.crear,
  );
  router.get('/', ...cliente, validate(esquemasListar), controlador.listarMias);
  router.get('/:id', ...cliente, validate(esquemasId), controlador.obtenerMia);
  return router;
}

/**
 * Solicitudes de la administradora en `/api/v1/admin/solicitudes` (RF-11, RF-21).
 * NO añade auth ni requireRole: los aplica UNA vez el grupo `/admin` (MODULOS_ADMIN).
 */
export function crearSolicitudesAdminRouter(servicio: SolicitudesService): Router {
  const controlador = crearSolicitudesController(servicio);
  const router = Router();
  router.get('/', validate(esquemasListar), controlador.listarAdmin);
  router.get('/:id', validate(esquemasId), controlador.obtenerAdmin);
  router.patch('/:id/responder', validate(esquemasResponder), controlador.responder);
  return router;
}

/**
 * Enlaces temporales de las imágenes privadas guardadas en disco: `/api/v1/archivos/solicitudes`.
 * Sin sesión: la protección es la FIRMA (solo la API la genera, tras comprobar el permiso).
 */
export function crearArchivosPrivadosRouter(servicio: SolicitudesService): Router {
  const controlador = crearSolicitudesController(servicio);
  const router = Router();
  router.get('/solicitudes/:imagenId', validate(esquemasImagenPrivada), controlador.imagenPrivada);
  return router;
}
