/**
 * `npm run db:depurar-versiones-precios -- --simular | --aplicar` (RF-08, opción A).
 * Toda la lógica y sus pruebas están en `src/modules/configuracion-precios/depuracion-versiones.ts`;
 * este archivo solo conecta la línea de comandos, el .env (sin imprimir DATABASE_URL) y la consola.
 * Usa SIEMPRE primero --simular.
 */
import { config } from 'dotenv';

import { ejecutarDepuracionCli } from '../src/modules/configuracion-precios/depuracion-versiones.js';
import { crearClientePrisma } from '../src/shared/database/prisma.js';

config({ quiet: true });

process.exitCode = await ejecutarDepuracionCli(process.argv.slice(2), process.env, {
  crearPrisma: crearClientePrisma,
  escribir: (linea) => {
    console.info(linea);
  },
  escribirError: (linea) => {
    console.error(linea);
  },
});
