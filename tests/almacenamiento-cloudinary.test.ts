/**
 * Almacenamiento de fotos en Cloudinary (subfase 2.9; RNF-02, RNF-04, RF-04).
 * El SDK de Cloudinary está SIEMPRE simulado: estas pruebas nunca llaman a Cloudinary ni necesitan
 * credenciales reales. Las credenciales de abajo son ficticias y sirven para comprobar que ningún
 * mensaje ni aviso las contiene.
 */
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const sdk = vi.hoisted(() => ({
  config: vi.fn(),
  uploader: { upload: vi.fn(), destroy: vi.fn() },
  url: vi.fn(),
  utils: { private_download_url: vi.fn() },
}));
vi.mock('cloudinary', () => ({ v2: sdk }));

import {
  cargarConfigAlmacenamiento,
  cargarEnv,
  MENSAJE_FALTA_CLOUDINARY_URL,
} from '../src/config/env.js';
import { crearApp } from '../src/app.js';
import {
  type AlmacenamientoArchivos,
  ErrorAlmacenamientoExterno,
} from '../src/shared/almacenamiento/almacenamiento.js';
import {
  type ClienteCloudinary,
  crearAlmacenamientoCloudinary,
  crearClienteCloudinarySdk,
  describirErrorCloudinary,
  esReferenciaCloudinary,
  leerCloudinaryUrl,
  leerReferencia,
  MENSAJE_BORRADO_FALLIDO,
  MENSAJE_CLOUDINARY_NO_CONFIGURADO,
  MENSAJE_SUBIDA_FALLIDA,
} from '../src/shared/almacenamiento/cloudinary.js';
import { crearAlmacenamientoDisco } from '../src/shared/almacenamiento/disco.js';
import {
  crearAlmacenamientoCombinado,
  crearAlmacenamientoSegunConfig,
} from '../src/shared/almacenamiento/seleccion.js';
import { crearPrismaSinBaseDatos } from './helpers.js';

const UUID = '3f2a1b4c-5d6e-4f70-8a9b-0c1d2e3f4a5b';
const UUID2 = '9e8d7c6b-5a49-4382-b716-05f4e3d2c1b0';
const CREDENCIALES = {
  cloudName: 'nube-ficticia',
  apiKey: '123456789012345',
  apiSecret: 'SECRETO-ficticio-no-debe-salir',
};
const CLOUDINARY_URL = `cloudinary://${CREDENCIALES.apiKey}:${CREDENCIALES.apiSecret}@${CREDENCIALES.cloudName}`;
const BYTES = Buffer.from('bytes-ya-procesados-por-sharp');
const AHORA = new Date('2026-12-08T12:00:00.000Z');

function clienteFalso() {
  return {
    subir: vi.fn<ClienteCloudinary['subir']>((_datos, opciones) =>
      Promise.resolve({
        public_id: `${opciones.folder}/${opciones.public_id}`,
        secure_url: `https://res.cloudinary.com/nube-ficticia/image/${opciones.type}/v1/${opciones.folder}/${opciones.public_id}.jpg`,
      }),
    ),
    borrar: vi.fn<ClienteCloudinary['borrar']>(() => Promise.resolve({ result: 'ok' })),
    url: vi.fn<ClienteCloudinary['url']>(
      (publicId, opciones) =>
        `https://res.cloudinary.com/nube-ficticia/image/upload/${publicId}.${opciones.format}`,
    ),
    urlDescargaPrivada: vi.fn<ClienteCloudinary['urlDescargaPrivada']>(
      (publicId, formato, opciones) =>
        `https://api.cloudinary.com/v1_1/nube-ficticia/image/download?public_id=${publicId}&format=${formato}&expires_at=${String(opciones.expires_at)}&signature=firma`,
    ),
  };
}

function preparar(opciones: { carpeta?: string; caducidad?: number } = {}) {
  const cliente = clienteFalso();
  const avisar = vi.fn<(mensaje: string) => void>();
  const almacenamiento = crearAlmacenamientoCloudinary({
    cliente,
    credenciales: CREDENCIALES,
    ahora: () => AHORA,
    avisar,
    ...(opciones.carpeta ? { carpeta: opciones.carpeta } : {}),
    ...(opciones.caducidad ? { caducidadUrlFirmadaSegundos: opciones.caducidad } : {}),
  });
  return { cliente, avisar, almacenamiento };
}

const errorDe = async (promesa: Promise<unknown>) => {
  try {
    await promesa;
  } catch (error) {
    return error as ErrorAlmacenamientoExterno;
  }
  throw new Error('Se esperaba un error');
};

/** Comprueba que un texto no contiene ninguna credencial. */
const sinSecretos = (texto: string) => {
  expect(texto).not.toContain(CREDENCIALES.apiSecret);
  expect(texto).not.toContain(CREDENCIALES.apiKey);
  expect(texto).not.toContain(CLOUDINARY_URL);
};

describe('CLOUDINARY_URL y referencias', () => {
  it('lee las credenciales de cloudinary://<api_key>:<api_secret>@<cloud_name>', () => {
    expect(leerCloudinaryUrl(` ${CLOUDINARY_URL} `)).toEqual(CREDENCIALES);
  });

  it.each([
    'https://res.cloudinary.com/x',
    'cloudinary://sin-secreto@nube',
    'cloudinary://a:b@',
    'cloudinary://a:b@nube/ruta',
    '',
  ])('rechaza %j', (valor) => {
    expect(leerCloudinaryUrl(valor)).toBeNull();
  });

  it('distingue las referencias por su prefijo', () => {
    expect(esReferenciaCloudinary(`cloudinary:creafacil/servicios/${UUID}.jpg`)).toBe(true);
    expect(esReferenciaCloudinary(`cloudinary-privado:c/${UUID}.jpg`)).toBe(true);
    expect(esReferenciaCloudinary(`${UUID}.jpg`)).toBe(false);
    expect(esReferenciaCloudinary(`privado:${UUID}.jpg`)).toBe(false);
  });

  it('descompone y valida las referencias', () => {
    expect(leerReferencia(`cloudinary:creafacil/servicios/${UUID}.webp`)).toEqual({
      publicId: `creafacil/servicios/${UUID}`,
      formato: 'webp',
      tipo: 'upload',
    });
    expect(leerReferencia(`cloudinary-privado:${UUID}.jpg`)).toEqual({
      publicId: UUID,
      formato: 'jpg',
      tipo: 'authenticated',
    });
    for (const mala of [
      `cloudinary:../${UUID}.jpg`,
      `cloudinary:c/${UUID}.gif`,
      'cloudinary:c/no-es-uuid-0000000000000000000000000000.jpg',
      `otro:${UUID}.jpg`,
    ]) {
      expect(() => leerReferencia(mala)).toThrow('Referencia de Cloudinary no válida.');
    }
  });
});

describe('almacenamiento en Cloudinary (SDK simulado)', () => {
  it('sube el buffer YA procesado, con el UUID como public_id, en la carpeta y sin transformaciones', async () => {
    const { cliente, almacenamiento } = preparar();
    const guardado = await almacenamiento.guardar({
      clave: `${UUID}.jpg`,
      contenido: BYTES,
      tipoMime: 'image/jpeg',
    });

    expect(guardado).toEqual({
      clave: `cloudinary:creafacil/servicios/${UUID}.jpg`,
      url: `https://res.cloudinary.com/nube-ficticia/image/upload/v1/creafacil/servicios/${UUID}.jpg`,
    });
    expect(guardado.url?.startsWith('https://')).toBe(true);
    const [datos, opciones] = cliente.subir.mock.calls[0] ?? [];
    expect(datos).toBe(`data:image/jpeg;base64,${BYTES.toString('base64')}`);
    expect(Buffer.from(String(datos).split(',')[1] ?? '', 'base64').equals(BYTES)).toBe(true);
    expect(opciones).toEqual({
      public_id: UUID,
      folder: 'creafacil/servicios',
      resource_type: 'image',
      type: 'upload',
      overwrite: false,
      unique_filename: false,
      use_filename: false,
      timeout: 30_000,
    });
    // Nada que reprocese la imagen ni le añada metadatos.
    expect(Object.keys(opciones ?? {})).not.toEqual(
      expect.arrayContaining(['transformation', 'eager', 'format', 'image_metadata']),
    );
  });

  it('usa la carpeta configurada y, si falta secure_url, construye la URL https del CDN', async () => {
    const { cliente, almacenamiento } = preparar({ carpeta: 'otra/carpeta' });
    cliente.subir.mockResolvedValueOnce({ public_id: `otra/carpeta/${UUID}` });
    const guardado = await almacenamiento.guardar({
      clave: `${UUID}.webp`,
      contenido: BYTES,
      tipoMime: 'image/webp',
    });
    expect(guardado).toEqual({
      clave: `cloudinary:otra/carpeta/${UUID}.webp`,
      url: `https://res.cloudinary.com/nube-ficticia/image/upload/otra/carpeta/${UUID}.webp`,
    });
    expect(cliente.url).toHaveBeenCalledWith(`otra/carpeta/${UUID}`, {
      secure: true,
      resource_type: 'image',
      type: 'upload',
      format: 'webp',
    });
  });

  it('acepta cuentas con carpetas dinámicas (public_id sin carpeta)', async () => {
    const { cliente, almacenamiento } = preparar();
    cliente.subir.mockResolvedValueOnce({ public_id: UUID, secure_url: 'http://inseguro' });
    const guardado = await almacenamiento.guardar({
      clave: `${UUID}.jpg`,
      contenido: BYTES,
      tipoMime: 'image/jpeg',
    });
    expect(guardado.clave).toBe(`cloudinary:${UUID}.jpg`);
    expect(guardado.url).toBe(`https://res.cloudinary.com/nube-ficticia/image/upload/${UUID}.jpg`);
  });

  it('si Cloudinary falla al subir → 502 en español y un aviso SIN secretos', async () => {
    const { cliente, avisar, almacenamiento } = preparar();
    cliente.subir.mockRejectedValueOnce({
      error: {
        message: `Invalid Signature for ${CREDENCIALES.apiSecret} y ${CREDENCIALES.apiKey}`,
        http_code: 401,
      },
    });
    const error = await errorDe(
      almacenamiento.guardar({ clave: `${UUID}.jpg`, contenido: BYTES, tipoMime: 'image/jpeg' }),
    );
    expect(error).toBeInstanceOf(ErrorAlmacenamientoExterno);
    expect([error.estado, error.codigo, error.message]).toEqual([
      502,
      'ALMACENAMIENTO_NO_DISPONIBLE',
      MENSAJE_SUBIDA_FALLIDA,
    ]);
    expect(avisar).toHaveBeenCalledOnce();
    const aviso = String(avisar.mock.calls[0]?.[0]);
    expect(aviso).toContain('HTTP 401');
    sinSecretos(aviso);
    sinSecretos(JSON.stringify(error));
  });

  it('una respuesta que no corresponde al archivo subido → 502', async () => {
    const { cliente, avisar, almacenamiento } = preparar();
    cliente.subir.mockResolvedValueOnce({ public_id: `creafacil/servicios/${UUID2}` });
    const error = await errorDe(
      almacenamiento.guardar({ clave: `${UUID}.jpg`, contenido: BYTES, tipoMime: 'image/jpeg' }),
    );
    expect(error.estado).toBe(502);
    expect(String(avisar.mock.calls[0]?.[0])).toContain('public_id no coincide');
  });

  it('rechaza una clave que no es <uuid>.<ext> antes de llamar a Cloudinary', async () => {
    const { cliente, almacenamiento } = preparar();
    await expect(
      almacenamiento.guardar({ clave: '../x.jpg', contenido: BYTES, tipoMime: 'image/jpeg' }),
    ).rejects.toThrow('Clave de archivo no válida.');
    expect(cliente.subir).not.toHaveBeenCalled();
  });

  it('rechaza una carpeta no válida', () => {
    expect(() => preparar({ carpeta: '../fuera' })).toThrow('CLOUDINARY_CARPETA');
  });

  it('borrar: destruye el recurso (idempotente con «not found»)', async () => {
    const { cliente, almacenamiento } = preparar();
    await almacenamiento.eliminar(`cloudinary:creafacil/servicios/${UUID}.jpg`);
    expect(cliente.borrar).toHaveBeenCalledWith(`creafacil/servicios/${UUID}`, {
      resource_type: 'image',
      type: 'upload',
      invalidate: true,
    });
    cliente.borrar.mockResolvedValueOnce({ result: 'not found' });
    await expect(almacenamiento.eliminar(`cloudinary:c/${UUID}.jpg`)).resolves.toBeUndefined();
  });

  it.each([
    ['rechazo del SDK', () => Promise.reject(new Error(`timeout ${CREDENCIALES.apiSecret}`))],
    ['resultado inesperado', () => Promise.resolve({ result: 'error' })],
  ])('borrar: %s → 502 y aviso sin secretos', async (_caso, respuesta) => {
    const { cliente, avisar, almacenamiento } = preparar();
    cliente.borrar.mockImplementationOnce(respuesta);
    const error = await errorDe(almacenamiento.eliminar(`cloudinary:c/${UUID}.jpg`));
    expect([error.estado, error.message]).toEqual([502, MENSAJE_BORRADO_FALLIDO]);
    sinSecretos(String(avisar.mock.calls[0]?.[0]));
  });

  it('urlPublica: URL https del CDN para los públicos y null para los privados', () => {
    const { almacenamiento } = preparar();
    expect(almacenamiento.urlPublica(`cloudinary:c/${UUID}.png`)).toBe(
      `https://res.cloudinary.com/nube-ficticia/image/upload/c/${UUID}.png`,
    );
    expect(almacenamiento.urlPublica(`cloudinary-privado:c/${UUID}.png`)).toBeNull();
  });

  it('privados: se suben como «authenticated», sin URL pública, y se leen con una URL firmada que caduca', async () => {
    const { cliente, almacenamiento } = preparar();
    const guardado = await almacenamiento.guardar({
      clave: `${UUID}.jpg`,
      contenido: BYTES,
      tipoMime: 'image/jpeg',
      visibilidad: 'privada',
    });
    expect(guardado).toEqual({
      clave: `cloudinary-privado:creafacil/servicios/${UUID}.jpg`,
      url: null,
    });
    expect(cliente.subir.mock.calls[0]?.[1].type).toBe('authenticated');

    const acceso = await almacenamiento.accesoPrivado(guardado.clave);
    const caducaEn = new Date(AHORA.getTime() + 5 * 60 * 1000);
    expect(acceso).toEqual({
      tipo: 'url',
      url: expect.stringContaining('signature=') as string,
      caducaEn,
    });
    expect(cliente.urlDescargaPrivada).toHaveBeenCalledWith(`creafacil/servicios/${UUID}`, 'jpg', {
      resource_type: 'image',
      type: 'authenticated',
      expires_at: caducaEn.getTime() / 1000,
    });
    sinSecretos(acceso.tipo === 'url' ? acceso.url.replace(/^.*\?/, '') : '');

    await almacenamiento.eliminar(guardado.clave);
    expect(cliente.borrar).toHaveBeenCalledWith(`creafacil/servicios/${UUID}`, {
      resource_type: 'image',
      type: 'authenticated',
      invalidate: true,
    });
  });

  it('privados: la caducidad es configurable y un archivo público no da acceso privado', async () => {
    const { almacenamiento } = preparar({ caducidad: 60 });
    const acceso = await almacenamiento.accesoPrivado(`cloudinary-privado:c/${UUID}.jpg`);
    expect(acceso.tipo === 'url' && acceso.caducaEn.getTime() - AHORA.getTime()).toBe(60_000);
    await expect(almacenamiento.accesoPrivado(`cloudinary:c/${UUID}.jpg`)).rejects.toThrow(
      'El archivo no es privado.',
    );
  });

  it('describirErrorCloudinary: solo mensaje y código, con las credenciales tachadas', () => {
    const cred = { apiKey: CREDENCIALES.apiKey, apiSecret: CREDENCIALES.apiSecret };
    expect(describirErrorCloudinary(new Error(`fallo ${CREDENCIALES.apiSecret}`), cred)).toBe(
      'fallo ***',
    );
    expect(describirErrorCloudinary({ error: { message: 'x', http_code: 500 } }, cred)).toBe(
      'x (HTTP 500)',
    );
    expect(describirErrorCloudinary({ error: 'texto' }, cred)).toBe('texto');
    expect(describirErrorCloudinary(42, cred)).toBe('error desconocido');
    expect(describirErrorCloudinary({ message: 7 }, { apiKey: '', apiSecret: '' })).toBe(
      'error desconocido',
    );
  });

  it('el aviso por defecto usa console.warn', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const cliente = clienteFalso();
    cliente.borrar.mockRejectedValueOnce(new Error('caído'));
    const almacenamiento = crearAlmacenamientoCloudinary({ cliente, credenciales: CREDENCIALES });
    await expect(almacenamiento.eliminar(`cloudinary:c/${UUID}.jpg`)).rejects.toThrow(
      MENSAJE_BORRADO_FALLIDO,
    );
    expect(aviso).toHaveBeenCalledWith('Cloudinary falló al borrar un archivo: caído');
    aviso.mockRestore();
  });

  it('la caducidad por defecto usa el reloj real', async () => {
    const almacenamiento = crearAlmacenamientoCloudinary({
      cliente: clienteFalso(),
      credenciales: CREDENCIALES,
    });
    const antes = Date.now();
    const acceso = await almacenamiento.accesoPrivado(`cloudinary-privado:c/${UUID}.jpg`);
    expect(acceso.tipo === 'url' && acceso.caducaEn.getTime()).toBeGreaterThanOrEqual(
      antes + 300_000,
    );
  });
});

describe('cliente real (SDK oficial simulado con vi.mock)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('configura el SDK con las credenciales y delega cada operación', async () => {
    const cliente = crearClienteCloudinarySdk(CREDENCIALES);
    expect(sdk.config).toHaveBeenCalledWith({
      cloud_name: 'nube-ficticia',
      api_key: CREDENCIALES.apiKey,
      api_secret: CREDENCIALES.apiSecret,
      secure: true,
    });
    sdk.uploader.upload.mockResolvedValueOnce({ public_id: 'p', secure_url: 'https://x' });
    sdk.uploader.destroy.mockResolvedValueOnce({ result: 'ok' });
    sdk.url.mockReturnValueOnce('https://url');
    sdk.utils.private_download_url.mockReturnValueOnce('https://firmada');

    const opcionesSubida = {
      public_id: UUID,
      folder: 'c',
      resource_type: 'image',
      type: 'upload',
      overwrite: false,
      unique_filename: false,
      use_filename: false,
      timeout: 1,
    } as const;
    await expect(cliente.subir('data:', opcionesSubida)).resolves.toEqual({
      public_id: 'p',
      secure_url: 'https://x',
    });
    expect(sdk.uploader.upload).toHaveBeenCalledWith('data:', opcionesSubida);
    const opcionesBorrar = { resource_type: 'image', type: 'upload', invalidate: true } as const;
    await expect(cliente.borrar('p', opcionesBorrar)).resolves.toEqual({ result: 'ok' });
    expect(sdk.uploader.destroy).toHaveBeenCalledWith('p', opcionesBorrar);
    const opcionesUrl = {
      secure: true,
      resource_type: 'image',
      type: 'upload',
      format: 'jpg',
    } as const;
    expect(cliente.url('p', opcionesUrl)).toBe('https://url');
    const opcionesFirma = { resource_type: 'image', type: 'authenticated', expires_at: 9 } as const;
    expect(cliente.urlDescargaPrivada('p', 'jpg', opcionesFirma)).toBe('https://firmada');
    expect(sdk.utils.private_download_url).toHaveBeenCalledWith('p', 'jpg', opcionesFirma);
  });
});

describe('archivos privados en disco', () => {
  const raiz = mkdtempSync(join(tmpdir(), 'creafacil-privados-'));
  afterAll(() => {
    rmSync(raiz, { recursive: true, force: true });
  });
  const disco = crearAlmacenamientoDisco({
    carpeta: join(raiz, 'uploads'),
    carpetaPrivada: join(raiz, 'privados'),
    urlBase: 'http://api.test',
  });

  it('se guardan FUERA de la carpeta pública, sin URL, y no se sirven en /uploads', async () => {
    const guardado = await disco.guardar({
      clave: `${UUID}.jpg`,
      contenido: BYTES,
      tipoMime: 'image/jpeg',
      visibilidad: 'privada',
    });
    expect(guardado).toEqual({ clave: `privado:${UUID}.jpg`, url: null });
    expect(readdirSync(join(raiz, 'privados'))).toEqual([`${UUID}.jpg`]);
    expect(existsSync(join(raiz, 'uploads', `${UUID}.jpg`))).toBe(false);
    expect(disco.urlPublica(guardado.clave)).toBeNull();
    await expect(disco.accesoPrivado(guardado.clave)).resolves.toEqual({
      tipo: 'contenido',
      contenido: BYTES,
    });

    const app = crearApp(
      cargarEnv({
        DATABASE_URL: 'postgresql://x@localhost/x',
        JWT_SECRET: 'x'.repeat(32),
        NODE_ENV: 'test',
      }),
      {
        prisma: crearPrismaSinBaseDatos(),
        almacenamiento: disco,
      },
    );
    expect((await request(app).get(`/uploads/${UUID}.jpg`)).status).toBe(404);
    expect((await request(app).get(`/uploads/privado:${UUID}.jpg`)).status).toBe(404);

    await disco.eliminar(guardado.clave);
    expect(readdirSync(join(raiz, 'privados'))).toEqual([]);
  });

  it('un archivo público no da acceso privado y sin PRIVADOS_DIR no se guardan privados', async () => {
    await expect(disco.accesoPrivado(`${UUID}.jpg`)).rejects.toThrow('El archivo no es privado.');
    const sinPrivados = crearAlmacenamientoDisco({
      carpeta: join(raiz, 'u2'),
      urlBase: 'http://a',
    });
    await expect(
      sinPrivados.guardar({
        clave: `${UUID}.jpg`,
        contenido: BYTES,
        tipoMime: 'image/jpeg',
        visibilidad: 'privada',
      }),
    ).rejects.toThrow('PRIVADOS_DIR');
    await expect(sinPrivados.eliminar(`privado:../${UUID}.jpg`)).rejects.toThrow('PRIVADOS_DIR');
    await expect(disco.eliminar(`privado:../${UUID}.jpg`)).rejects.toThrow(
      'Clave de archivo no válida.',
    );
  });

  it('la carpeta privada no puede ser ni contener la pública', () => {
    for (const [carpeta, carpetaPrivada] of [
      [join(raiz, 'a'), join(raiz, 'a')],
      [join(raiz, 'a'), join(raiz, 'a', 'privados')],
      [join(raiz, 'a', 'uploads'), join(raiz, 'a')],
    ] as const) {
      expect(() =>
        crearAlmacenamientoDisco({ carpeta, carpetaPrivada, urlBase: 'http://a' }),
      ).toThrow('La carpeta de archivos privados');
    }
  });
});

describe('convivencia de proveedores (almacenamiento combinado)', () => {
  function memoria(nombre: string) {
    const almacen = {
      guardar: vi.fn<AlmacenamientoArchivos['guardar']>(({ clave }) =>
        Promise.resolve({ clave: `${nombre}:${clave}`, url: `https://${nombre}/${clave}` }),
      ),
      eliminar: vi.fn<AlmacenamientoArchivos['eliminar']>(() => Promise.resolve()),
      urlPublica: (clave: string) => `https://${nombre}/${clave}`,
      accesoPrivado: () =>
        Promise.resolve({ tipo: 'contenido' as const, contenido: Buffer.from(nombre) }),
    };
    return almacen satisfies AlmacenamientoArchivos;
  }
  const local = `${UUID}.jpg`;
  const nube = `cloudinary:creafacil/servicios/${UUID2}.jpg`;
  const archivo = { clave: `${UUID}.jpg`, contenido: BYTES, tipoMime: 'image/jpeg' } as const;

  it('las fotos NUEVAS van al proveedor activo', async () => {
    const disco = memoria('disco');
    const cloudinary = memoria('cloudinary');
    await crearAlmacenamientoCombinado({ disco, cloudinary, activo: 'local' }).guardar(archivo);
    expect(disco.guardar).toHaveBeenCalledOnce();
    await crearAlmacenamientoCombinado({ disco, cloudinary, activo: 'cloudinary' }).guardar(
      archivo,
    );
    expect(cloudinary.guardar).toHaveBeenCalledOnce();
  });

  it('URL, borrado y acceso privado de cada foto según el prefijo de su clave', async () => {
    const disco = memoria('disco');
    const cloudinary = memoria('cloudinary');
    const combinado = crearAlmacenamientoCombinado({ disco, cloudinary, activo: 'cloudinary' });
    expect(combinado.urlPublica(local)).toBe(`https://disco/${local}`);
    expect(combinado.urlPublica(nube)).toBe(`https://cloudinary/${nube}`);
    await combinado.eliminar(local);
    await combinado.eliminar(nube);
    expect(disco.eliminar).toHaveBeenCalledWith(local);
    expect(cloudinary.eliminar).toHaveBeenCalledWith(nube);
    await expect(combinado.accesoPrivado?.(`privado:${UUID}.jpg`)).resolves.toEqual({
      tipo: 'contenido',
      contenido: Buffer.from('disco'),
    });
    await expect(combinado.accesoPrivado?.(`cloudinary-privado:c/${UUID}.jpg`)).resolves.toEqual({
      tipo: 'contenido',
      contenido: Buffer.from('cloudinary'),
    });
  });

  it('sin Cloudinary configurado: las fotos locales funcionan; las de Cloudinary no tienen URL calculada y no se pueden borrar (503)', async () => {
    const disco = memoria('disco');
    const combinado = crearAlmacenamientoCombinado({ disco, activo: 'local' });
    expect(combinado.urlPublica(local)).toBe(`https://disco/${local}`);
    expect(combinado.urlPublica(nube)).toBeNull();
    const error = await errorDe(combinado.eliminar(nube));
    expect([error.estado, error.codigo, error.message]).toEqual([
      503,
      'ALMACENAMIENTO_NO_DISPONIBLE',
      MENSAJE_CLOUDINARY_NO_CONFIGURADO,
    ]);
    expect(
      (
        await errorDe(
          combinado.accesoPrivado?.(`cloudinary-privado:c/${UUID}.jpg`) ?? Promise.resolve(),
        )
      ).estado,
    ).toBe(503);
    expect(disco.eliminar).not.toHaveBeenCalled();
  });

  it('ALMACENAMIENTO_FOTOS=cloudinary sin Cloudinary es un error de programación', () => {
    expect(() =>
      crearAlmacenamientoCombinado({ disco: memoria('d'), activo: 'cloudinary' }),
    ).toThrow('CLOUDINARY_URL');
  });
});

describe('selección por configuración (ALMACENAMIENTO_FOTOS)', () => {
  const ENV = {
    DATABASE_URL: 'postgresql://u:c@localhost:5432/creafacil',
    JWT_SECRET: 'x'.repeat(32),
  };
  const raiz = mkdtempSync(join(tmpdir(), 'creafacil-seleccion-'));
  afterAll(() => {
    rmSync(raiz, { recursive: true, force: true });
  });

  it('por defecto: local, carpeta creafacil/servicios, privados en «privados», 300 s, sin Cloudinary', () => {
    const env = cargarEnv(ENV);
    expect(env.ALMACENAMIENTO_FOTOS).toBe('local');
    expect(env.CLOUDINARY).toBeUndefined();
    expect(env.CLOUDINARY_CARPETA).toBe('creafacil/servicios');
    expect(env.CLOUDINARY_URL_FIRMADA_SEGUNDOS).toBe(300);
    expect(env.PRIVADOS_DIR).toBe('privados');
    expect(cargarEnv({ ...ENV, CLOUDINARY_URL: '  ' }).CLOUDINARY).toBeUndefined();
  });

  it('cloudinary con CLOUDINARY_URL: guarda las credenciales separadas y NO la URL', () => {
    const env = cargarEnv({ ...ENV, ALMACENAMIENTO_FOTOS: 'cloudinary', CLOUDINARY_URL });
    expect(env.ALMACENAMIENTO_FOTOS).toBe('cloudinary');
    expect(env.CLOUDINARY).toEqual(CREDENCIALES);
    expect('CLOUDINARY_URL' in env).toBe(false);
  });

  it('cloudinary SIN CLOUDINARY_URL: el servidor no arranca, con un mensaje claro', () => {
    expect(() => cargarEnv({ ...ENV, ALMACENAMIENTO_FOTOS: 'cloudinary' })).toThrow(
      MENSAJE_FALTA_CLOUDINARY_URL,
    );
  });

  it.each([
    [
      'CLOUDINARY_URL mal formada',
      { CLOUDINARY_URL: `https://${CREDENCIALES.apiKey}:${CREDENCIALES.apiSecret}@x` },
      'CLOUDINARY_URL no tiene el formato',
    ],
    ['ALMACENAMIENTO_FOTOS desconocido', { ALMACENAMIENTO_FOTOS: 's3' }, '«local» o «cloudinary»'],
    ['carpeta con ..', { CLOUDINARY_CARPETA: '../x' }, 'CLOUDINARY_CARPETA solo admite'],
    ['caducidad corta', { CLOUDINARY_URL_FIRMADA_SEGUNDOS: '10' }, 'al menos 30'],
    ['caducidad larga', { CLOUDINARY_URL_FIRMADA_SEGUNDOS: '3601' }, 'no puede superar 3600'],
    [
      'privados dentro de uploads',
      { UPLOADS_DIR: 'uploads', PRIVADOS_DIR: 'uploads/privados' },
      'PRIVADOS_DIR debe ser',
    ],
    ['privados igual a uploads', { UPLOADS_DIR: 'x', PRIVADOS_DIR: 'x' }, 'PRIVADOS_DIR debe ser'],
  ])('%s → error claro y sin secretos', (_caso, extra, mensaje) => {
    let texto = '';
    try {
      cargarEnv({ ...ENV, ...extra });
    } catch (error) {
      texto = (error as Error).message;
    }
    expect(texto).toContain(mensaje);
    sinSecretos(texto);
  });

  it('cargarConfigAlmacenamiento solo exige las variables del almacenamiento', () => {
    expect(cargarConfigAlmacenamiento({ CLOUDINARY_URL }).CLOUDINARY).toEqual(CREDENCIALES);
    expect(() => cargarConfigAlmacenamiento({ ALMACENAMIENTO_FOTOS: 'cloudinary' })).toThrow(
      MENSAJE_FALTA_CLOUDINARY_URL,
    );
  });

  const config = (extra: Record<string, string> = {}) => ({
    ...cargarConfigAlmacenamiento({
      UPLOADS_DIR: join(raiz, 'uploads'),
      PRIVADOS_DIR: join(raiz, 'privados'),
      ...extra,
    }),
    PUBLIC_BASE_URL: 'http://api.test',
  });

  it('local: guarda en disco y sirve /uploads; no crea el cliente de Cloudinary', async () => {
    const crearCliente = vi.fn(clienteFalso);
    const almacenamiento = crearAlmacenamientoSegunConfig(config(), crearCliente);
    expect(crearCliente).not.toHaveBeenCalled();
    expect(almacenamiento.manejadorPublico).toBeDefined();
    const guardado = await almacenamiento.guardar({
      clave: `${UUID}.jpg`,
      contenido: BYTES,
      tipoMime: 'image/jpeg',
    });
    expect(guardado).toEqual({ clave: `${UUID}.jpg`, url: `http://api.test/uploads/${UUID}.jpg` });
    expect(readdirSync(join(raiz, 'uploads'))).toContain(`${UUID}.jpg`);
  });

  it('cloudinary: las nuevas van a Cloudinary y las locales siguen sirviéndose y borrándose del disco', async () => {
    const cliente = clienteFalso();
    const crearCliente = vi.fn(() => cliente);
    const almacenamiento = crearAlmacenamientoSegunConfig(
      config({
        ALMACENAMIENTO_FOTOS: 'cloudinary',
        CLOUDINARY_URL,
        CLOUDINARY_CARPETA: 'pruebas/fotos',
      }),
      crearCliente,
    );
    expect(crearCliente).toHaveBeenCalledWith(CREDENCIALES);
    const nueva = await almacenamiento.guardar({
      clave: `${UUID2}.jpg`,
      contenido: BYTES,
      tipoMime: 'image/jpeg',
    });
    expect(nueva.clave).toBe(`cloudinary:pruebas/fotos/${UUID2}.jpg`);
    expect(nueva.url).toMatch(/^https:\/\/res\.cloudinary\.com\//);
    // La foto local del caso anterior sigue igual.
    expect(almacenamiento.urlPublica(`${UUID}.jpg`)).toBe(`http://api.test/uploads/${UUID}.jpg`);
    expect(almacenamiento.manejadorPublico).toBeDefined();
    await almacenamiento.eliminar(`${UUID}.jpg`);
    expect(readdirSync(join(raiz, 'uploads'))).not.toContain(`${UUID}.jpg`);
    expect(cliente.borrar).not.toHaveBeenCalled();
    await almacenamiento.eliminar(nueva.clave);
    expect(cliente.borrar).toHaveBeenCalledWith(`pruebas/fotos/${UUID2}`, expect.any(Object));
  });

  it('local con CLOUDINARY_URL: las fotos de Cloudinary siguen resolviéndose', () => {
    const almacenamiento = crearAlmacenamientoSegunConfig(config({ CLOUDINARY_URL }), clienteFalso);
    expect(almacenamiento.urlPublica(`cloudinary:c/${UUID}.jpg`)).toMatch(/^https:\/\//);
  });

  it('sin cliente inyectado usa el SDK oficial (simulado)', () => {
    sdk.config.mockClear();
    crearAlmacenamientoSegunConfig(config({ ALMACENAMIENTO_FOTOS: 'cloudinary', CLOUDINARY_URL }));
    expect(sdk.config).toHaveBeenCalledOnce();
  });
});
