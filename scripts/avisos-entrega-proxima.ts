/**
 * `npm run avisos:entrega-proxima` (6.1, RF-20). Toda la lógica y sus pruebas están en
 * `src/modules/notificaciones/entrega-proxima.cli.ts`; este archivo solo conecta la línea de
 * comandos, el .env (sin imprimir DATABASE_URL) y la consola.
 */
import { config } from 'dotenv';

import { ejecutarEntregaProximaCli } from '../src/modules/notificaciones/entrega-proxima.cli.js';
import { crearClientePrisma } from '../src/shared/database/prisma.js';

config({ quiet: true });

process.exitCode = await ejecutarEntregaProximaCli(process.argv.slice(2), process.env, {
  crearPrisma: crearClientePrisma,
  escribir: (linea) => {
    console.info(linea);
  },
  escribirError: (linea) => {
    console.error(linea);
  },
});
