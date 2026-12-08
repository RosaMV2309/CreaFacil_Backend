/**
 * Configuración de precios por versiones contra PostgreSQL (RF-08).
 * Usa la app real con la base de datos de pruebas. Usuarios del dominio
 * `precios.creafacil.test`. Al terminar se borran las versiones creadas aquí y se vuelve a abrir la
 * versión que estaba vigente al empezar: la BD de pruebas queda como estaba.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  CONFIGURACION_NEWMAN,
  limpiarConfiguracionesDePrueba,
} from '../../scripts/limpieza-configuracion-precios.js';
import { crearApp } from '../../src/app.js';
import { MENSAJE_SIN_VIGENTE } from '../../src/modules/configuracion-precios/configuracion-precios.service.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const DOMINIO = '@precios.creafacil.test';
const PASSWORD = 'Clave-Precios-2026';
const RUTA = '/api/v1/admin/configuracion-precios';

interface Version {
  id: string;
  costoManoObraHora: string;
  factores: { BAJA: string; MEDIA: string; ALTA: string };
  vigenteDesde: string;
  vigenteHasta?: string;
  creadaPor: { nombre: string } | null;
}
interface Configuracion {
  vigente: Version;
  historial: Version[];
}
interface CuerpoError {
  error: { codigo: string; mensaje: string; detalles?: { campo: string; mensaje: string }[] };
}

const valores = (costo: string, BAJA: string, MEDIA: string, ALTA: string) => ({
  costoManoObraHora: costo,
  factores: { BAJA, MEDIA, ALTA },
});
const MARCA = valores(
  CONFIGURACION_NEWMAN.costoManoObraHora,
  CONFIGURACION_NEWMAN.factorComplejidadBaja,
  CONFIGURACION_NEWMAN.factorComplejidadMedia,
  CONFIGURACION_NEWMAN.factorComplejidadAlta,
);

describe('configuración de precios por versiones (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const app = crearApp(envDeIntegracion(), {
    prisma,
    almacenamiento: crearAlmacenamientoMemoria(),
  });
  let tokenAdmin = '';
  let tokenCliente = '';
  /** Ids de las versiones que existían antes de empezar (no se tocan salvo para reabrir). */
  let previas = new Set<string>();
  let vigenteInicial: string | null = null;

  const vigentesEnBd = () => prisma.configuracionPrecios.count({ where: { vigenteHasta: null } });

  function peticion(metodo: 'get' | 'post' | 'patch' | 'delete' | 'put', token = tokenAdmin) {
    const p = request(app)[metodo](RUTA);
    return token ? p.set('Authorization', `Bearer ${token}`) : p;
  }

  async function iniciarSesion(email: string): Promise<string> {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    return (res.body as { token: string }).token;
  }

  /** Borra lo creado aquí y reabre la vigente inicial. */
  async function restaurar(): Promise<void> {
    await prisma.configuracionPrecios.deleteMany({ where: { id: { notIn: [...previas] } } });
    if (vigenteInicial !== null) {
      await prisma.configuracionPrecios.update({
        where: { id: vigenteInicial },
        data: { vigenteHasta: null },
      });
    }
  }

  beforeAll(async () => {
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.create({
      data: { nombre: 'Rosa Precios', email: `admin${DOMINIO}`, passwordHash, rol: 'ADMIN' },
    });
    await prisma.usuario.create({
      data: { nombre: 'Cliente Precios', email: `cliente${DOMINIO}`, passwordHash },
    });
    tokenAdmin = await iniciarSesion(`admin${DOMINIO}`);
    tokenCliente = await iniciarSesion(`cliente${DOMINIO}`);
    // Si la BD de pruebas no tiene ninguna vigente (p. ej. tras vaciarla), se crea una del seed.
    if ((await vigentesEnBd()) === 0) {
      await prisma.configuracionPrecios.create({ data: { ...valoresSeed() } });
    }
    const versiones = await prisma.configuracionPrecios.findMany({
      select: { id: true, vigenteHasta: true },
    });
    previas = new Set(versiones.map((v) => v.id));
    vigenteInicial = versiones.find((v) => v.vigenteHasta === null)?.id ?? null;
  });

  afterAll(async () => {
    await restaurar();
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
    await prisma.$disconnect();
  });

  function valoresSeed() {
    return {
      costoManoObraHora: '5.00',
      factorComplejidadBaja: '1.00',
      factorComplejidadMedia: '1.25',
      factorComplejidadAlta: '1.50',
    };
  }

  describe('permisos heredados del grupo /admin', () => {
    it('401 sin token y 403 con token de cliente (GET y POST); no se crea nada', async () => {
      const antes = await prisma.configuracionPrecios.count();
      const respuestas = [
        await peticion('get', ''),
        await peticion('post', '').send(valores('1', '1', '1', '1')),
        await peticion('get', tokenCliente),
        await peticion('post', tokenCliente).send(valores('1', '1', '1', '1')),
      ];
      expect(respuestas.map((r) => r.status)).toEqual([401, 401, 403, 403]);
      expect((respuestas[3]?.body as CuerpoError).error.codigo).toBe('PROHIBIDO');
      await expect(prisma.configuracionPrecios.count()).resolves.toBe(antes);
    });

    it('no hay PATCH, PUT ni DELETE: una versión no se edita ni se borra', async () => {
      for (const metodo of ['patch', 'put', 'delete'] as const) {
        const res = await peticion(metodo).send(valores('1', '1', '1', '1'));
        expect(res.status).toBe(404);
        expect((res.body as CuerpoError).error.codigo).toBe('RUTA_NO_ENCONTRADA');
      }
    });
  });

  describe('GET y POST', () => {
    let anterior: Version;

    it('GET → 200 con la vigente (texto con 2 decimales) y el historial', async () => {
      const res = await peticion('get');
      expect(res.status).toBe(200);
      const cuerpo = res.body as Configuracion;
      expect(Object.keys(cuerpo).sort()).toEqual(['historial', 'vigente']);
      expect(Object.keys(cuerpo.vigente).sort()).toEqual([
        'costoManoObraHora',
        'creadaPor',
        'factores',
        'id',
        'vigenteDesde',
      ]);
      expect(cuerpo.vigente.id).toBe(vigenteInicial);
      expect(cuerpo.vigente.costoManoObraHora).toMatch(/^\d+\.\d{2}$/);
      expect(cuerpo.vigente.factores.MEDIA).toMatch(/^\d\.\d{2}$/);
      anterior = cuerpo.vigente;
    });

    it('POST → 201: nueva vigente con la autora del token; la anterior queda CERRADA e intacta', async () => {
      const res = await peticion('post').send(valores('7.5', '1', '1.3', '1.8'));
      expect(res.status).toBe(201);
      expect((res.body as { creada: boolean }).creada).toBe(true);
      const { vigente, historial } = res.body as Configuracion;
      expect(vigente).toMatchObject({
        costoManoObraHora: '7.50',
        factores: { BAJA: '1.00', MEDIA: '1.30', ALTA: '1.80' },
        creadaPor: { nombre: 'Rosa Precios' },
      });
      expect(vigente.id).not.toBe(anterior.id);
      // La anterior encabeza el historial, con sus valores sin cambiar y cerrada al empezar la nueva.
      expect(historial[0]).toEqual({ ...anterior, vigenteHasta: vigente.vigenteDesde });
      await expect(vigentesEnBd()).resolves.toBe(1);
      const fila = await prisma.configuracionPrecios.findUniqueOrThrow({
        where: { id: vigente.id },
      });
      const admin = await prisma.usuario.findUniqueOrThrow({ where: { email: `admin${DOMINIO}` } });
      expect(fila.creadaPorId).toBe(admin.id);
    });

    it('el GET posterior devuelve lo mismo que respondió el POST', async () => {
      const res = await peticion('get');
      expect((res.body as Configuracion).vigente.costoManoObraHora).toBe('7.50');
      const historial = (res.body as Configuracion).historial;
      // De la más reciente a la más antigua.
      const fechas = historial.map((v) => v.vigenteDesde);
      expect([...fechas].sort().reverse()).toEqual(fechas);
    });

    it('mismos valores (RF-08) → 200 con creada: false; la vigente y el recuento no cambian', async () => {
      const antes = await prisma.configuracionPrecios.findMany({ orderBy: { id: 'asc' } });
      const { vigente } = (await peticion('get')).body as Configuracion;
      // Mismo valor exacto y con otro formato decimal (7.5 == 7.50, 1 == 1.00).
      for (const cuerpo of [
        valores('7.50', '1.00', '1.30', '1.80'),
        valores('7.5', '1', '1.3', '1.8'),
      ]) {
        const res = await peticion('post').send(cuerpo);
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ creada: false, vigente: { ...vigente } });
      }
      await expect(
        prisma.configuracionPrecios.findMany({ orderBy: { id: 'asc' } }),
      ).resolves.toEqual(antes);
    });

    it('CONCURRENCIA: 4 POST iguales a la vigente a la vez → ninguno crea versión', async () => {
      const antes = await prisma.configuracionPrecios.count();
      const respuestas = await Promise.all(
        [0, 1, 2, 3].map(() => peticion('post').send(valores('7.5', '1', '1.30', '1.80'))),
      );
      expect(respuestas.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      await expect(prisma.configuracionPrecios.count()).resolves.toBe(antes);
      await expect(vigentesEnBd()).resolves.toBe(1);
    });

    it('valores distintos tras un envío igual → 201 y la anterior queda cerrada', async () => {
      const { vigente: anteriorVigente } = (await peticion('get')).body as Configuracion;
      const res = await peticion('post').send(valores('7.51', '1', '1.30', '1.80'));
      expect(res.status).toBe(201);
      const cuerpo = res.body as Configuracion & { creada: boolean };
      expect(cuerpo.creada).toBe(true);
      expect(cuerpo.vigente.id).not.toBe(anteriorVigente.id);
      expect(cuerpo.historial[0]).toMatchObject({
        id: anteriorVigente.id,
        vigenteHasta: cuerpo.vigente.vigenteDesde,
      });
      await expect(vigentesEnBd()).resolves.toBe(1);
    });

    it('400 VALIDACION: rangos, decimales y orden de los factores; no se crea nada', async () => {
      const antes = await prisma.configuracionPrecios.count();
      const casos: [object, string[]][] = [
        [valores('0', '1', '1', '1'), ['costoManoObraHora']],
        [valores('10000', '1', '1', '1'), ['costoManoObraHora']],
        [valores('5.123', '1', '1', '1'), ['costoManoObraHora']],
        [valores('5', '0.49', '1', '5.01'), ['factores.ALTA', 'factores.BAJA']],
        [valores('5', '1.50', '1.25', '1.00'), ['factores.ALTA', 'factores.MEDIA']],
        [{ costoManoObraHora: '5' }, ['factores']],
        [{ ...valores('5', '1', '1', '1'), creadaPorId: vigenteInicial }, ['creadaPorId']],
      ];
      for (const [cuerpo, camposEsperados] of casos) {
        const res = await peticion('post').send(cuerpo);
        expect(res.status).toBe(400);
        expect((res.body as CuerpoError).error.codigo).toBe('VALIDACION');
        expect((res.body as CuerpoError).error.detalles?.map((d) => d.campo).sort()).toEqual(
          camposEsperados,
        );
      }
      await expect(prisma.configuracionPrecios.count()).resolves.toBe(antes);
    });

    it('CONCURRENCIA: 5 POST a la vez → 5 versiones encadenadas y una sola vigente', async () => {
      const antes = await prisma.configuracionPrecios.count();
      const respuestas = await Promise.all(
        ['6.01', '6.02', '6.03', '6.04', '6.05'].map((costo) =>
          peticion('post').send(valores(costo, '1', '1.25', '1.5')),
        ),
      );
      expect(respuestas.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
      await expect(prisma.configuracionPrecios.count()).resolves.toBe(antes + 5);
      await expect(vigentesEnBd()).resolves.toBe(1);
      // Cada versión cerrada termina exactamente cuando empieza la siguiente (sin huecos ni cruces).
      const versiones = await prisma.configuracionPrecios.findMany({
        where: { id: { notIn: [...previas] } },
        orderBy: { vigenteDesde: 'asc' },
      });
      for (let i = 1; i < versiones.length; i += 1) {
        expect(versiones[i - 1]?.vigenteHasta?.getTime()).toBe(
          versiones[i]?.vigenteDesde.getTime(),
        );
      }
    });

    it('sin ninguna vigente → GET 404 con un aviso claro; un POST vuelve a crear una', async () => {
      const vigente = await prisma.configuracionPrecios.findFirstOrThrow({
        where: { vigenteHasta: null },
      });
      await prisma.configuracionPrecios.update({
        where: { id: vigente.id },
        data: { vigenteHasta: new Date() },
      });
      const res = await peticion('get');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: { codigo: 'NO_ENCONTRADO', mensaje: MENSAJE_SIN_VIGENTE },
      });
      const nueva = await peticion('post').send(valores('5', '1', '1.25', '1.5'));
      expect(nueva.status).toBe(201);
      await expect(vigentesEnBd()).resolves.toBe(1);
    });
  });

  describe('limpieza de las versiones de prueba de newman', () => {
    it('versión marca cerrada (newman restauró): se borra solo esa; las reales no se tocan', async () => {
      const real = valores('5.55', '1.00', '1.20', '1.40');
      await peticion('post').send(real);
      await peticion('post').send(MARCA);
      await peticion('post').send(real);
      const antes = await prisma.configuracionPrecios.count();

      const simulacion = await limpiarConfiguracionesDePrueba(prisma, true);
      expect(simulacion).toEqual({ encontradas: 1, borradas: 0, restaurada: false });
      await expect(prisma.configuracionPrecios.count()).resolves.toBe(antes);

      const resultado = await limpiarConfiguracionesDePrueba(prisma, false);
      expect(resultado).toEqual({ encontradas: 1, borradas: 1, restaurada: false });
      await expect(prisma.configuracionPrecios.count()).resolves.toBe(antes - 1);
      await expect(
        prisma.configuracionPrecios.count({ where: { ...CONFIGURACION_NEWMAN } }),
      ).resolves.toBe(0);
      const { vigente } = (await peticion('get')).body as Configuracion;
      expect(vigente).toMatchObject(real);
    });

    it('versión marca VIGENTE (newman se cortó): restaura los valores reales y la borra', async () => {
      const real = valores('5.66', '1.00', '1.10', '1.20');
      await peticion('post').send(real);
      await peticion('post').send(MARCA);

      const resultado = await limpiarConfiguracionesDePrueba(
        prisma,
        false,
        () => new Date('2000-01-01'),
      );
      expect(resultado).toEqual({ encontradas: 1, borradas: 1, restaurada: true });
      const { vigente } = (await peticion('get')).body as Configuracion;
      expect(vigente).toMatchObject({ ...real, creadaPor: { nombre: 'Rosa Precios' } });
      await expect(vigentesEnBd()).resolves.toBe(1);
    });

    it('con el reloj real, la versión restaurada empieza ahora', async () => {
      await peticion('post').send(MARCA);
      const antes = Date.now();
      await expect(limpiarConfiguracionesDePrueba(prisma, false)).resolves.toMatchObject({
        restaurada: true,
      });
      const { vigente } = (await peticion('get')).body as Configuracion;
      expect(vigente).toMatchObject(valores('5.66', '1.00', '1.10', '1.20'));
      expect(new Date(vigente.vigenteDesde).getTime()).toBeGreaterThanOrEqual(antes);
    });

    it('sin versiones de prueba no hace nada', async () => {
      const antes = await prisma.configuracionPrecios.count();
      await expect(limpiarConfiguracionesDePrueba(prisma, false)).resolves.toEqual({
        encontradas: 0,
        borradas: 0,
        restaurada: false,
      });
      await expect(prisma.configuracionPrecios.count()).resolves.toBe(antes);
    });
  });
});
