/**
 * `npm run db:limpiar-pruebas` — borra los clientes de prueba de newman de la BD del .env.
 * Toda la lógica y las protecciones están en `limpieza-datos-prueba.ts` (con pruebas en Vitest);
 * este archivo solo conecta la línea de comandos, el .env y la consola.
 */
import { config } from 'dotenv';

import { cargarConfigAlmacenamiento } from '../src/config/env.js';
import { crearAlmacenamientoSegunConfig } from '../src/shared/almacenamiento/seleccion.js';
import { crearClientePrisma } from '../src/shared/database/prisma.js';
import { ejecutarCli } from './limpieza-datos-prueba.js';

config({ quiet: true });

process.exitCode = await ejecutarCli(process.argv.slice(2), process.env, {
  crearPrisma: crearClientePrisma,
  // Las fotos de los servicios de prueba se borran del mismo almacenamiento que usa la API: las del
  // disco de UPLOADS_DIR y, si CLOUDINARY_URL está en el .env, las de Cloudinary (prefijo cloudinary:).
  crearAlmacenamiento: (entorno) =>
    crearAlmacenamientoSegunConfig({
      ...cargarConfigAlmacenamiento(entorno),
      PUBLIC_BASE_URL: 'http://localhost',
    }),
  escribir: (linea) => {
    console.info(linea);
  },
  escribirError: (linea) => {
    console.error(linea);
  },
});
