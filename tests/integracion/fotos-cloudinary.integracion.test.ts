/**
 * Fotos en Cloudinary conviviendo con las fotos antiguas en disco (2.9; RNF-02, RF-04), contra
 * PostgreSQL de pruebas. Cloudinary está SIMULADO (cliente falso): nunca se llama al servicio real.
 * Datos de este archivo: prefijo `[cloudinary-test] ` y dominio `cloudinary.creafacil.test`.
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { crearApp } from '../../src/app.js';
import {
  type ClienteCloudinary,
  crearAlmacenamientoCloudinary,
  MENSAJE_BORRADO_FALLIDO,
  MENSAJE_SUBIDA_FALLIDA,
} from '../../src/shared/almacenamiento/cloudinary.js';
import { crearAlmacenamientoDisco } from '../../src/shared/almacenamiento/disco.js';
import { crearAlmacenamientoCombinado } from '../../src/shared/almacenamiento/seleccion.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { jpegConExif } from '../imagenes-prueba.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const P = '[cloudinary-test] ';
const DOMINIO = '@cloudinary.creafacil.test';
const PASSWORD = 'Clave-Cloudinary-2026';
const URL_BASE = 'http://api.cloudinary.test';
const UUID_LOCAL = '11111111-2222-4333-8444-555555555555';
const CREDENCIALES = {
  cloudName: 'nube-ficticia',
  apiKey: '1234567890',
  apiSecret: 'SECRETO-ficticio',
};

interface Foto {
  id: string;
  url: string;
  orden: number;
}

describe('fotos en Cloudinary + fotos locales (integración, Cloudinary simulado)', () => {
  const prisma = crearPrismaDePrueba();
  const carpeta = mkdtempSync(join(tmpdir(), 'creafacil-cloudinary-'));
  const disco = crearAlmacenamientoDisco({ carpeta: join(carpeta, 'uploads'), urlBase: URL_BASE });
  const subidas: Buffer[] = [];
  const cliente = {
    subir: vi.fn<ClienteCloudinary['subir']>((datos, opciones) => {
      subidas.push(Buffer.from(datos.split(',')[1] ?? '', 'base64'));
      return Promise.resolve({
        public_id: `${opciones.folder}/${opciones.public_id}`,
        secure_url: `https://res.cloudinary.com/nube-ficticia/image/upload/v1/${opciones.folder}/${opciones.public_id}.jpg`,
      });
    }),
    borrar: vi.fn<ClienteCloudinary['borrar']>(() => Promise.resolve({ result: 'ok' })),
    url: vi.fn<ClienteCloudinary['url']>(
      (id, o) => `https://res.cloudinary.com/nube-ficticia/image/upload/${id}.${o.format}`,
    ),
    urlDescargaPrivada: vi.fn<ClienteCloudinary['urlDescargaPrivada']>(() => 'https://firmada'),
  };
  const avisar = vi.fn<(mensaje: string) => void>();
  const almacenamiento = crearAlmacenamientoCombinado({
    disco,
    cloudinary: crearAlmacenamientoCloudinary({ cliente, credenciales: CREDENCIALES, avisar }),
    activo: 'cloudinary',
  });
  const app = crearApp(envDeIntegracion(), { prisma, almacenamiento });
  let token = '';
  let servicioId = '';

  async function limpiar(): Promise<void> {
    await prisma.servicio.deleteMany({ where: { nombre: { startsWith: P } } });
    await prisma.categoria.deleteMany({ where: { nombre: { startsWith: P } } });
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
  }

  const admin = (metodo: 'get' | 'post' | 'delete', ruta: string) =>
    request(app)
      [metodo](`/api/v1/admin/servicios/${servicioId}${ruta}`)
      .set('Authorization', `Bearer ${token}`);
  const fotos = async () =>
    ((await admin('get', '')).body as { servicio: { fotos: Foto[] } }).servicio.fotos;

  beforeAll(async () => {
    await limpiar();
    await prisma.usuario.create({
      data: {
        nombre: 'Admin Cloudinary',
        email: `admin${DOMINIO}`,
        passwordHash: await generarHashPassword(PASSWORD),
        rol: 'ADMIN',
      },
    });
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: `admin${DOMINIO}`, password: PASSWORD });
    token = (login.body as { token: string }).token;
    const categoria = await prisma.categoria.create({ data: { nombre: `${P}Murales` } });
    const servicio = await prisma.servicio.create({
      data: { categoriaId: categoria.id, nombre: `${P}Mural` },
    });
    servicioId = servicio.id;
    // Una foto ANTIGUA en disco, como las 52 de la BD real (clave `<uuid>.png`, sin prefijo).
    const local = await disco.guardar({
      clave: `${UUID_LOCAL}.png`,
      contenido: await sharp({
        create: { width: 4, height: 4, channels: 3, background: '#E95778' },
      })
        .png()
        .toBuffer(),
      tipoMime: 'image/png',
    });
    await prisma.imagenServicio.create({
      data: { servicioId, clave: local.clave, url: local.url ?? '', orden: 0 },
    });
  });

  afterAll(async () => {
    await limpiar();
    await prisma.$disconnect();
    rmSync(carpeta, { recursive: true, force: true });
  });

  it('una foto nueva se sube a Cloudinary YA procesada y la API devuelve su url https', async () => {
    const res = await admin('post', '/fotos').attach('foto', await jpegConExif(), 'mural.jpg');
    expect(res.status).toBe(201);
    const { url } = (res.body as { foto: Foto }).foto;
    expect(url).toMatch(
      /^https:\/\/res\.cloudinary\.com\/nube-ficticia\/image\/upload\/creafacil\/servicios\/[0-9a-f-]{36}\.jpg$/,
    );
    // Lo subido es el resultado de la 2.8b: ≤ 1280 px, ≤ ~500 KB y sin EXIF/GPS.
    const meta = await sharp(subidas[0]).metadata();
    expect(Math.max(meta.width, meta.height)).toBeLessThanOrEqual(1280);
    expect(subidas[0]?.length).toBeLessThanOrEqual(512_000);
    expect(meta.exif).toBeUndefined();
    const fila = await prisma.imagenServicio.findFirst({ where: { servicioId, orden: 1 } });
    expect(fila?.clave).toMatch(/^cloudinary:creafacil\/servicios\/[0-9a-f-]{36}\.jpg$/);
    expect(fila?.tamanoBytes).toBe(subidas[0]?.length);
  });

  it('convivencia: la foto antigua sigue en /uploads y la nueva en Cloudinary', async () => {
    const [antigua, nueva] = await fotos();
    expect(antigua?.url).toBe(`${URL_BASE}/uploads/${UUID_LOCAL}.png`);
    expect(nueva?.url).toMatch(/^https:\/\/res\.cloudinary\.com\//);
    expect((await request(app).get(`/uploads/${UUID_LOCAL}.png`)).status).toBe(200);
    const ficha = await request(app).get(`/api/v1/catalogo/servicios/${servicioId}`);
    expect(JSON.stringify(ficha.body)).toContain('https://res.cloudinary.com/');
  });

  it('si Cloudinary falla al subir → 502 y no se crea ningún registro', async () => {
    cliente.subir.mockRejectedValueOnce({ error: { message: 'caído', http_code: 500 } });
    const res = await admin('post', '/fotos').attach('foto', await jpegConExif(64, 48), 'b.jpg');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({
      error: { codigo: 'ALMACENAMIENTO_NO_DISPONIBLE', mensaje: MENSAJE_SUBIDA_FALLIDA },
    });
    expect(await fotos()).toHaveLength(2);
  });

  it('si Cloudinary falla al borrar → 502, la transacción se revierte y la foto sigue intacta', async () => {
    const antes = await fotos();
    cliente.borrar.mockRejectedValueOnce(new Error(`sin red ${CREDENCIALES.apiSecret}`));
    const res = await admin('delete', `/fotos/${antes[1]?.id ?? ''}`);
    expect(res.status).toBe(502);
    expect((res.body as { error: { mensaje: string } }).error.mensaje).toBe(
      MENSAJE_BORRADO_FALLIDO,
    );
    expect(JSON.stringify(res.body)).not.toContain(CREDENCIALES.apiSecret);
    expect(String(avisar.mock.calls.at(-1)?.[0])).not.toContain(CREDENCIALES.apiSecret);
    expect(await fotos()).toEqual(antes);
  });

  it('borrar una foto de Cloudinary borra el recurso; borrar la local borra el archivo del disco', async () => {
    const [antigua, nueva] = await fotos();
    const fila = await prisma.imagenServicio.findUniqueOrThrow({ where: { id: nueva?.id ?? '' } });
    cliente.borrar.mockClear();

    expect((await admin('delete', `/fotos/${nueva?.id ?? ''}`)).status).toBe(200);
    expect(cliente.borrar).toHaveBeenCalledWith(
      (fila.clave ?? '').replace(/^cloudinary:/, '').replace(/\.jpg$/, ''),
      { resource_type: 'image', type: 'upload', invalidate: true },
    );

    expect((await admin('delete', `/fotos/${antigua?.id ?? ''}`)).status).toBe(200);
    expect(existsSync(join(disco.carpeta, `${UUID_LOCAL}.png`))).toBe(false);
    expect(cliente.borrar).toHaveBeenCalledOnce();
    expect(await fotos()).toEqual([]);
  });
});
