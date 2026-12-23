import { Router } from 'express';

import { createHash } from 'node:crypto';

import type { DependenciasApp } from './app.js';
import { NOMBRE_API, VERSION_API } from './config/app-info.js';
import type { Env } from './config/env.js';
import { crearAdminRouter } from './modules/admin/admin.routes.js';
import { crearModuloAgenda } from './modules/agenda/agenda.routes.js';
import { crearAuthRouter } from './modules/auth/auth.routes.js';
import { crearCatalogoRouter } from './modules/catalogo/catalogo.routes.js';
import { crearCotizacionesRouter } from './modules/cotizaciones/cotizaciones.routes.js';
import { crearHealthRouter } from './modules/health/health.routes.js';
import {
  crearArchivosComprobantesRouter,
  crearModuloPagos,
  crearPagosClienteRouter,
} from './modules/pagos/pagos.routes.js';
import {
  crearAvisadorPrisma,
  crearModuloNotificaciones,
  crearNotificacionesRouter,
} from './modules/notificaciones/notificaciones.routes.js';
import { crearPedidosRouter } from './modules/pedidos/pedidos.routes.js';
import {
  crearArchivosPrivadosRouter,
  crearModuloSolicitudes,
  crearSolicitudesRouter,
} from './modules/solicitudes/solicitudes.routes.js';
import type { AlmacenamientoArchivos } from './shared/almacenamiento/almacenamiento.js';
import {
  crearLimitadorCalculo,
  crearLimitadorLogin,
} from './shared/middlewares/limite-intentos.js';
import { crearServicioTokens } from './shared/security/tokens.js';

/**
 * Router raíz de la API, montado en `/api/v1` desde `app.ts`.
 * Cada módulo nuevo (auth, categorias, cotizaciones…) se registra aquí y recibe
 * las dependencias que necesite (por ejemplo, el cliente Prisma para su repositorio).
 */
export function crearRouterApi(
  env: Env,
  dependencias: DependenciasApp & { almacenamiento: AlmacenamientoArchivos },
): Router {
  const tokens = crearServicioTokens({
    secreto: env.JWT_SECRET,
    duracion: env.JWT_EXPIRES_IN,
    ...(dependencias.reloj ? { reloj: dependencias.reloj } : {}),
  });

  const router = Router();
  // Avisos dentro de la app (6.1, RF-20): un único avisador para todos los módulos.
  const avisos = dependencias.avisos ?? crearAvisadorPrisma(dependencias.prisma);
  const notificaciones = crearModuloNotificaciones(dependencias.prisma, {
    diasEntrega: env.AVISO_ENTREGA_DIAS,
  });

  router.get('/', (_req, res) => {
    res.json({ nombre: NOMBRE_API, version: VERSION_API });
  });
  router.use('/health', crearHealthRouter(env, dependencias.prisma));
  router.use(
    '/auth',
    crearAuthRouter({
      prisma: dependencias.prisma,
      tokens,
      limitadorLogin:
        dependencias.limitadorLogin ??
        crearLimitadorLogin({
          maxIntentos: env.LOGIN_MAX_INTENTOS,
          ventanaMinutos: env.LOGIN_VENTANA_MINUTOS,
        }),
    }),
  );
  // Catálogo PÚBLICO (RF-03, RF-04): sin sesión y sin datos internos. NO va bajo /admin.
  router.use('/catalogo', crearCatalogoRouter(dependencias.prisma, dependencias.almacenamiento));
  // Cotizaciones del cliente (RF-06, RF-07, RF-09). El cálculo es público con límite de peticiones;
  // el resto exige sesión de CLIENTE. Las de la administradora van en /admin/cotizaciones.
  router.use(
    '/cotizaciones',
    crearCotizacionesRouter({
      prisma: dependencias.prisma,
      tokens,
      limitadorCalculo:
        dependencias.limitadorCalculo ??
        crearLimitadorCalculo({
          maxPeticiones: env.COTIZACION_CALCULO_MAX,
          ventanaMinutos: env.COTIZACION_CALCULO_VENTANA_MINUTOS,
        }),
    }),
  );
  // Secreto propio de los enlaces privados derivado de JWT_SECRET (no se reutiliza la clave de los
  // tokens tal cual). Cada tipo de archivo firma con su propio ámbito.
  const secretoEnlaces = createHash('sha256')
    .update(`creafacil:enlaces-privados:${env.JWT_SECRET}`)
    .digest('hex');
  // Solicitudes (4.1, RF-10): del cliente en /solicitudes; de la administradora en /admin/solicitudes.
  // Las imágenes son PRIVADAS: las de disco se sirven solo con un enlace firmado y temporal.
  const solicitudes = crearModuloSolicitudes(dependencias.prisma, dependencias.almacenamiento, {
    minDias: env.SOLICITUD_MIN_DIAS,
    maxImagenes: env.SOLICITUD_MAX_IMAGENES,
    tamanoMaximo: env.FOTO_MAX_MB * 1024 * 1024,
    urlBase: env.PUBLIC_BASE_URL,
    secreto: secretoEnlaces,
    caducidadSegundos: env.CLOUDINARY_URL_FIRMADA_SEGUNDOS,
    avisos,
  });
  router.use('/solicitudes', crearSolicitudesRouter(solicitudes, tokens));
  router.use('/archivos', crearArchivosPrivadosRouter(solicitudes.servicio));
  // Pedidos (4.2, RF-14): el cliente consulta los suyos; la administradora los gestiona en /admin/pedidos.
  router.use('/pedidos', crearPedidosRouter(dependencias.prisma, tokens));
  // Agenda (5.1: RF-15, RF-17, RF-18, RF-19). La usan /admin/agenda, los pedidos y los pagos para
  // avisar de cruces (RN-04: solo avisa). RN-06 (propuesta v1.1) se activa con AGENDA_EXIGIR_ANTICIPO.
  const agenda = crearModuloAgenda(dependencias.prisma, {
    exigirAnticipo: env.AGENDA_EXIGIR_ANTICIPO,
    rangoMaximoDias: env.AGENDA_RANGO_MAX_DIAS,
  });
  // Pagos (4.4–4.5, borrador v1.1): el cliente ve los datos de pago de SU pedido y sube el
  // comprobante del anticipo; los comprobantes son PRIVADOS (enlace firmado y temporal).
  const pagos = crearModuloPagos(dependencias.prisma, dependencias.almacenamiento, {
    tamanoMaximo: env.FOTO_MAX_MB * 1024 * 1024,
    urlBase: env.PUBLIC_BASE_URL,
    secreto: secretoEnlaces,
    caducidadSegundos: env.CLOUDINARY_URL_FIRMADA_SEGUNDOS,
    agenda,
    ladoMaximoComprobante: env.COMPROBANTE_LADO_MAXIMO,
    pesoObjetivoComprobanteKb: env.COMPROBANTE_PESO_OBJETIVO_KB,
    avisos,
  });
  router.use('/pedidos', crearPagosClienteRouter(pagos, tokens));
  router.use('/archivos', crearArchivosComprobantesRouter(pagos.servicio));
  // Avisos del cliente (6.1, RF-20, RN-05): campana y contador.
  router.use('/notificaciones', crearNotificacionesRouter(notificaciones, tokens));

  // Rutas de la administradora: el grupo aplica auth + requireRole('ADMIN') a TODO /admin
  // (RF-02, RNF-03). Las secciones nuevas se registran en MODULOS_ADMIN, nunca aquí.
  router.use(
    '/admin',
    crearAdminRouter({
      prisma: dependencias.prisma,
      tokens,
      almacenamiento: dependencias.almacenamiento,
      fotoMaxBytes: env.FOTO_MAX_MB * 1024 * 1024,
      solicitudes: solicitudes.servicio,
      pagos: pagos.servicio,
      agenda,
      avisos,
      notificaciones,
    }),
  );

  return router;
}
