// Ejecuta la colección «Demo» de Postman con newman (npm run demo:postman).
//
// Igual que scripts/postman.js: lee ADMIN_EMAIL y ADMIN_PASSWORD del .env (o del entorno), los
// escribe en una copia TEMPORAL del entorno de ejemplo y la borra al terminar, así la contraseña
// no aparece en la línea de comandos, en el historial ni en el repositorio.
// Los argumentos extra se pasan a newman, p. ej.:
//   npm run demo:postman -- --env-var baseUrl=http://localhost:3100/api/v1
//
// Al terminar (pase o falle) ejecuta `npm run db:limpiar-pruebas`, que borra el cliente
// «[newman] Cliente Demo» (@newman.creafacil.test) y su cotización. El código de salida es el de newman.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { config } from 'dotenv';

config({ quiet: true });

const NEWMAN = 'newman@6.2.3';
const COLECCION = 'postman/CreaFacil-Demo.postman_collection.json';
const ENTORNO = 'postman/demo.postman_environment.example.json';

const entorno = JSON.parse(readFileSync(ENTORNO, 'utf8'));
const valores = { adminEmail: process.env.ADMIN_EMAIL, adminPassword: process.env.ADMIN_PASSWORD };
for (const variable of entorno.values) {
  const valor = valores[variable.key];
  if (valor !== undefined && valor !== '') {
    variable.value = valor;
  }
}
if (!valores.adminEmail || !valores.adminPassword) {
  console.warn(
    'Aviso: faltan ADMIN_EMAIL o ADMIN_PASSWORD en el .env; pásalos con --env-var adminEmail=… --env-var adminPassword=…',
  );
}

const enWindows = process.platform === 'win32';
const ruta = (valor) => (enWindows ? `"${valor}"` : valor);

const carpeta = mkdtempSync(join(tmpdir(), 'creafacil-demo-'));
const entornoTemporal = join(carpeta, 'entorno.json');
let codigo;
try {
  writeFileSync(entornoTemporal, JSON.stringify(entorno), { encoding: 'utf8', mode: 0o600 });
  const resultado = spawnSync(
    'npx',
    [
      '--yes',
      NEWMAN,
      'run',
      ruta(COLECCION),
      '-e',
      ruta(entornoTemporal),
      ...process.argv.slice(2),
    ],
    { stdio: 'inherit', shell: enWindows },
  );
  codigo = resultado.status ?? 1;
} finally {
  rmSync(carpeta, { recursive: true, force: true });
  console.info('\nBorrando los datos de la demo (npm run db:limpiar-pruebas)…');
  const limpieza = spawnSync('npm', ['run', '--silent', 'db:limpiar-pruebas'], {
    stdio: 'inherit',
    shell: enWindows,
  });
  if (limpieza.status !== 0) {
    console.warn('Aviso: la limpieza falló; ejecútala a mano con `npm run db:limpiar-pruebas`.');
  }
}
process.exit(codigo ?? 1);
