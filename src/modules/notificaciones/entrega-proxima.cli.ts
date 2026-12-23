import { cargarEnvAvisos } from '../../config/env.js';
import type { PrismaClient } from '../../shared/database/prisma.js';
import { crearNotificacionesRepository } from './notificaciones.repository.js';
import { crearNotificacionesService } from './notificaciones.service.js';

/**
 * `npm run avisos:entrega-proxima` (6.1, RF-20): crea los avisos de entrega próxima de TODOS los
 * clientes (pedidos activos con la entrega entre hoy y hoy + AVISO_ENTREGA_DIAS). Es idempotente:
 * se puede ejecutar a mano o programarlo (Programador de tareas, cron…) las veces que haga falta.
 * La app también los genera al consultar los avisos de cada cliente.
 */

export const AYUDA_ENTREGA_PROXIMA = [
  'Uso: npm run avisos:entrega-proxima',
  '',
  'Crea los avisos de entrega próxima de los pedidos activos (pendiente, en proceso o listo) cuya',
  'entrega prevista es entre hoy y hoy + AVISO_ENTREGA_DIAS días (por defecto 2). Uno por pedido',
  'y fecha de entrega: repetirlo no duplica avisos.',
  '  --ayuda  Muestra esta ayuda.',
].join('\n');

export interface DependenciasCli {
  readonly crearPrisma: (url: string) => PrismaClient;
  readonly escribir: (linea: string) => void;
  readonly escribirError: (linea: string) => void;
  readonly ahora?: () => Date;
}

/** Devuelve el código de salida (0 bien, 1 error). Nunca imprime DATABASE_URL. */
export async function ejecutarEntregaProximaCli(
  argumentos: readonly string[],
  entorno: NodeJS.ProcessEnv,
  { crearPrisma, escribir, escribirError, ahora }: DependenciasCli,
): Promise<number> {
  if (argumentos.includes('--ayuda')) {
    escribir(AYUDA_ENTREGA_PROXIMA);
    return 0;
  }
  if (argumentos.length > 0) {
    escribirError(`Argumento desconocido: «${argumentos[0] ?? ''}».\n\n${AYUDA_ENTREGA_PROXIMA}`);
    return 1;
  }
  let config;
  try {
    config = cargarEnvAvisos(entorno);
  } catch (error) {
    escribirError((error as Error).message);
    return 1;
  }
  const prisma = crearPrisma(config.DATABASE_URL);
  try {
    const servicio = crearNotificacionesService({
      repositorio: crearNotificacionesRepository(prisma),
      diasEntrega: config.AVISO_ENTREGA_DIAS,
      ...(ahora ? { ahora } : {}),
    });
    const { revisados, creados } = await servicio.generarEntregaProxima(null);
    escribir(
      `Avisos de entrega próxima (AVISO_ENTREGA_DIAS=${String(config.AVISO_ENTREGA_DIAS)}): ` +
        `${String(revisados)} pedido(s) revisado(s), ${String(creados)} aviso(s) nuevo(s).`,
    );
    return 0;
  } catch (error) {
    escribirError(
      `No se pudieron generar los avisos: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}
