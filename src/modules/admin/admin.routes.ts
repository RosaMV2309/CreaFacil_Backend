import { Router } from 'express';

import type { AlmacenamientoArchivos } from '../../shared/almacenamiento/almacenamiento.js';
import type { PrismaClient } from '../../shared/database/prisma.js';
import { crearAuth } from '../../shared/middlewares/auth.js';
import { requireRole } from '../../shared/middlewares/require-role.js';
import type { ServicioTokens } from '../../shared/security/tokens.js';
import { crearAgendaAdminRouter, crearModuloAgenda } from '../agenda/agenda.routes.js';
import type { AgendaService } from '../agenda/agenda.service.js';
import { crearCategoriasAdminRouter } from '../categorias/categorias.routes.js';
import { crearConfiguracionPreciosAdminRouter } from '../configuracion-precios/configuracion-precios.routes.js';
import { crearCotizacionesAdminRouter } from '../cotizaciones/cotizaciones.routes.js';
import { crearMaterialesAdminRouter } from '../materiales/materiales.routes.js';
import type { Avisador } from '../notificaciones/avisos.js';
import {
  crearAvisadorPrisma,
  crearModuloNotificaciones,
  crearNotificacionesAdminRouter,
} from '../notificaciones/notificaciones.routes.js';
import type { NotificacionesService } from '../notificaciones/notificaciones.service.js';
import {
  crearConfiguracionPagosAdminRouter,
  crearModuloPagos,
  crearPagosAdminRouter,
  crearPagosDePedidoAdminRouter,
} from '../pagos/pagos.routes.js';
import type { PagosService } from '../pagos/pagos.service.js';
import { crearPedidosAdminRouter } from '../pedidos/pedidos.routes.js';
import { crearServiciosAdminRouter } from '../servicios/servicios.routes.js';
import {
  crearModuloSolicitudes,
  crearSolicitudesAdminRouter,
} from '../solicitudes/solicitudes.routes.js';
import type { SolicitudesService } from '../solicitudes/solicitudes.service.js';
import { crearClientesAdminRouter } from '../usuarios/usuarios.routes.js';

/**
 * Grupo de rutas de la administradora: `/api/v1/admin/*` (RF-02, RNF-03, RN-05).
 *
 * PATRÓN (obligatorio para las fases siguientes):
 * - `auth` + `requireRole('ADMIN')` se aplican UNA SOLA VEZ aquí, a TODO el grupo, antes que
 *   cualquier ruta. Ninguna ruta administrativa puede quedar sin proteger por olvido.
 * - Para añadir una sección (categorías, servicios, materiales, precios, pedidos, agenda, reportes…)
 *   se añade una entrada a {@link MODULOS_ADMIN} con su prefijo y su router. Esos routers NO repiten
 *   auth ni requireRole.
 * - Nunca montes rutas administrativas fuera de este grupo (p. ej. directamente en `src/routes.ts`).
 * - La prueba `tests/admin-rutas.test.ts` recorre todas las rutas de MODULOS_ADMIN y comprueba que
 *   responden 401 sin token y 403 con un token de cliente.
 *
 * Como la protección va antes del enrutado, incluso una ruta inexistente bajo `/admin` responde
 * 401/403 a quien no es administradora (no revela qué rutas existen); la administradora recibe 404.
 */

export interface DependenciasAdmin {
  readonly prisma: PrismaClient;
  readonly tokens: ServicioTokens;
  /** Almacenamiento de las fotos del catálogo (interfaz intercambiable). */
  readonly almacenamiento: AlmacenamientoArchivos;
  /** Tamaño máximo de una foto recibida, en bytes (FOTO_MAX_MB). 10 MB si no se indica. */
  readonly fotoMaxBytes?: number;
  /** Servicio de solicitudes ya configurado (4.1). Si no se indica, uno con valores por defecto. */
  readonly solicitudes?: SolicitudesService;
  /** Servicio de pagos ya configurado (4.4). Si no se indica, uno con valores por defecto. */
  readonly pagos?: PagosService;
  /** Servicio de la agenda ya configurado (5.1). Si no se indica, uno con valores por defecto. */
  readonly agenda?: AgendaService;
  /** Avisos al cliente (6.1, RF-20). Si no se indica, los de la misma base de datos. */
  readonly avisos?: Avisador;
  /** Servicio de avisos ya configurado (6.1). Si no se indica, uno con valores por defecto. */
  readonly notificaciones?: NotificacionesService;
}

const avisador = ({ avisos, prisma }: DependenciasAdmin): Avisador =>
  avisos ?? crearAvisadorPrisma(prisma);

/** Servicio de la agenda de las dependencias, o uno por defecto (pruebas del grupo /admin). */
const servicioAgenda = ({ agenda, prisma }: DependenciasAdmin): AgendaService =>
  agenda ?? crearModuloAgenda(prisma);

/** Servicio de pagos de las dependencias, o uno por defecto (pruebas del grupo /admin). */
const servicioPagos = ({ pagos, prisma, almacenamiento }: DependenciasAdmin): PagosService =>
  pagos ?? crearModuloPagos(prisma, almacenamiento).servicio;

/** Una sección del panel de la administradora montada bajo `/api/v1/admin`. */
export interface ModuloAdmin {
  /** Prefijo dentro de `/admin`, p. ej. `/clientes`. */
  readonly prefijo: `/${string}`;
  readonly crearRouter: (dependencias: DependenciasAdmin) => Router;
}

/** Registro de las secciones administrativas. Añade aquí las de las fases siguientes. */
export const MODULOS_ADMIN: readonly ModuloAdmin[] = [
  { prefijo: '/clientes', crearRouter: ({ prisma }) => crearClientesAdminRouter(prisma) },
  { prefijo: '/categorias', crearRouter: ({ prisma }) => crearCategoriasAdminRouter(prisma) },
  { prefijo: '/materiales', crearRouter: ({ prisma }) => crearMaterialesAdminRouter(prisma) },
  {
    prefijo: '/servicios',
    crearRouter: ({ prisma, almacenamiento, fotoMaxBytes }) =>
      crearServiciosAdminRouter(prisma, almacenamiento, fotoMaxBytes),
  },
  {
    prefijo: '/configuracion-precios',
    crearRouter: ({ prisma }) => crearConfiguracionPreciosAdminRouter(prisma),
  },
  {
    prefijo: '/cotizaciones',
    crearRouter: (dependencias) =>
      crearCotizacionesAdminRouter(dependencias.prisma, avisador(dependencias)),
  },
  {
    prefijo: '/solicitudes',
    crearRouter: ({ prisma, almacenamiento, solicitudes }) =>
      crearSolicitudesAdminRouter(
        solicitudes ?? crearModuloSolicitudes(prisma, almacenamiento).servicio,
      ),
  },
  {
    prefijo: '/pedidos',
    crearRouter: (dependencias) =>
      crearPedidosAdminRouter(
        dependencias.prisma,
        servicioAgenda(dependencias),
        avisador(dependencias),
      ),
  },
  // Pagos (4.4–4.5, borrador DERCAS v1.1).
  {
    prefijo: '/pedidos',
    crearRouter: (dependencias) => crearPagosDePedidoAdminRouter(servicioPagos(dependencias)),
  },
  {
    prefijo: '/configuracion-pagos',
    crearRouter: (dependencias) => crearConfiguracionPagosAdminRouter(servicioPagos(dependencias)),
  },
  {
    prefijo: '/pagos',
    crearRouter: (dependencias) => crearPagosAdminRouter(servicioPagos(dependencias)),
  },
  // Agenda (5.1: RF-15, RF-17, RF-19).
  {
    prefijo: '/agenda',
    crearRouter: (dependencias) => crearAgendaAdminRouter(servicioAgenda(dependencias)),
  },
  // Avisos (6.1): lo pendiente de la administradora (comprobantes y solicitudes).
  {
    prefijo: '/notificaciones',
    crearRouter: ({ notificaciones, prisma }) =>
      crearNotificacionesAdminRouter(notificaciones ?? crearModuloNotificaciones(prisma)),
  },
];

export function crearAdminRouter(
  dependencias: DependenciasAdmin,
  modulos: readonly ModuloAdmin[] = MODULOS_ADMIN,
): Router {
  const router = Router();
  // Protección de TODO el grupo: primero el token (401) y después el rol (403).
  router.use(crearAuth(dependencias.tokens), requireRole('ADMIN'));
  for (const { prefijo, crearRouter } of modulos) {
    router.use(prefijo, crearRouter(dependencias));
  }
  return router;
}
