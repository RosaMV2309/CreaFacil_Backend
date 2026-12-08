import { Router } from 'express';

import type { DependenciasApp } from './app.js';
import { NOMBRE_API, VERSION_API } from './config/app-info.js';
import type { Env } from './config/env.js';
import { crearAdminRouter } from './modules/admin/admin.routes.js';
import { crearAuthRouter } from './modules/auth/auth.routes.js';
import { crearCatalogoRouter } from './modules/catalogo/catalogo.routes.js';
import { crearHealthRouter } from './modules/health/health.routes.js';
import type { AlmacenamientoArchivos } from './shared/almacenamiento/almacenamiento.js';
import { crearLimitadorLogin } from './shared/middlewares/limite-intentos.js';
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
  // Rutas de la administradora: el grupo aplica auth + requireRole('ADMIN') a TODO /admin
  // (RF-02, RNF-03). Las secciones nuevas se registran en MODULOS_ADMIN, nunca aquí.
  router.use(
    '/admin',
    crearAdminRouter({
      prisma: dependencias.prisma,
      tokens,
      almacenamiento: dependencias.almacenamiento,
      fotoMaxBytes: env.FOTO_MAX_MB * 1024 * 1024,
    }),
  );

  return router;
}
