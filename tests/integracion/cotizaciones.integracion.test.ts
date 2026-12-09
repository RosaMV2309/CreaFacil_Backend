/**
 * Cotizaciones contra PostgreSQL (RF-06, RF-07, RF-09, RF-11, RN-01, RN-02, RN-05).
 * Usuarios del dominio `cotizaciones.creafacil.test` y catálogo con el prefijo `[cotiz-int] `.
 * Al terminar se borra todo lo creado y se reabre la versión de precios que estaba vigente.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { crearApp } from '../../src/app.js';
import { MENSAJE_NO_COTIZABLE } from '../../src/modules/cotizaciones/cotizaciones.service.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const DOMINIO = '@cotizaciones.creafacil.test';
const PASSWORD = 'Clave-Cotizaciones-2026';
const PREFIJO = '[cotiz-int] ';

interface CuerpoError {
  error: { codigo: string; mensaje: string; detalles?: { campo: string; mensaje: string }[] };
}
interface VistaCliente {
  id: string;
  estado: string;
  esEstimada: boolean;
  valorEstimado: string;
  precioFinal: string | null;
  [clave: string]: unknown;
}
interface DetalleAdmin extends VistaCliente {
  cliente: { email: string };
  desglose: {
    materiales: {
      materialId: string;
      cantidad: string;
      precioUnitario: string;
      subtotal: string;
    }[];
    subtotalMateriales: string;
    horasManoObra: string;
    costoManoObraHora: string;
    costoManoObra: string;
    factorComplejidad: string;
    valorEstimado: string;
    configuracionPrecios: { id: string };
  };
}

describe('cotizaciones (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const app = crearApp(envDeIntegracion(), {
    prisma,
    almacenamiento: crearAlmacenamientoMemoria(),
  });
  const tokens = { admin: '', cliente: '', otro: '' };
  const ids = {
    servicio: '',
    sinReceta: '',
    inactivo: '',
    materialA: '',
    materialB: '',
    categoria: '',
  };
  let previas = new Set<string>();
  let vigenteInicial: string | null = null;
  let configuracionUsada = '';

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function iniciarSesion(email: string): Promise<string> {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    return (res.body as { token: string }).token;
  }

  async function borrarDatos(): Promise<void> {
    await prisma.cotizacion.deleteMany({ where: { cliente: { email: { endsWith: DOMINIO } } } });
    await prisma.servicio.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.material.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.categoria.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
  }

  beforeAll(async () => {
    await borrarDatos();
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.createMany({
      data: [
        { nombre: 'Admin Cotiz', email: `admin${DOMINIO}`, passwordHash, rol: 'ADMIN' },
        { nombre: 'Cliente Cotiz', email: `cliente${DOMINIO}`, passwordHash },
        { nombre: 'Otro Cotiz', email: `otro${DOMINIO}`, passwordHash },
      ],
    });
    tokens.admin = await iniciarSesion(`admin${DOMINIO}`);
    tokens.cliente = await iniciarSesion(`cliente${DOMINIO}`);
    tokens.otro = await iniciarSesion(`otro${DOMINIO}`);

    if ((await prisma.configuracionPrecios.count({ where: { vigenteHasta: null } })) === 0) {
      await prisma.configuracionPrecios.create({
        data: {
          costoManoObraHora: '5.00',
          factorComplejidadBaja: '1.00',
          factorComplejidadMedia: '1.25',
          factorComplejidadAlta: '1.50',
        },
      });
    }
    const versiones = await prisma.configuracionPrecios.findMany({
      select: { id: true, vigenteHasta: true },
    });
    previas = new Set(versiones.map((v) => v.id));
    vigenteInicial = versiones.find((v) => v.vigenteHasta === null)?.id ?? null;

    // Versión propia y conocida para la prueba (se borra al final y se reabre la inicial).
    const res = await request(app)
      .post('/api/v1/admin/configuracion-precios')
      .set(auth(tokens.admin))
      .send({ costoManoObraHora: '6.00', factores: { BAJA: '1.00', MEDIA: '1.20', ALTA: '1.50' } });
    expect([200, 201]).toContain(res.status);
    configuracionUsada = (res.body as { vigente: { id: string } }).vigente.id;

    const categoria = await prisma.categoria.create({ data: { nombre: `${PREFIJO}Categoría` } });
    ids.categoria = categoria.id;
    const a = await prisma.material.create({
      data: { nombre: `${PREFIJO}Cartulina`, unidad: 'pliego', precioUnitario: '0.75' },
    });
    const b = await prisma.material.create({
      data: { nombre: `${PREFIJO}Pintura`, unidad: 'frasco', precioUnitario: '3.10' },
    });
    ids.materialA = a.id;
    ids.materialB = b.id;
    const crearServicio = (nombre: string, horas: string | null, activo = true) =>
      prisma.servicio.create({
        data: {
          nombre: `${PREFIJO}${nombre}`,
          categoriaId: categoria.id,
          activo,
          horasManoObraReferencia: horas,
          materialesHabituales: {
            create: [
              { materialId: a.id, cantidadReferencial: '2.50' },
              { materialId: b.id, cantidadReferencial: '1.00' },
            ],
          },
        },
      });
    ids.servicio = (await crearServicio('Piñata', '4.00')).id;
    ids.sinReceta = (await crearServicio('Mural sin horas', null)).id;
    ids.inactivo = (await crearServicio('Inactivo', '1.00', false)).id;
  });

  afterAll(async () => {
    await borrarDatos();
    await prisma.configuracionPrecios.deleteMany({ where: { id: { notIn: [...previas] } } });
    if (vigenteInicial !== null) {
      await prisma.configuracionPrecios.update({
        where: { id: vigenteInicial },
        data: { vigenteHasta: null },
      });
    }
    await prisma.$disconnect();
  });

  const pedido = (extra: Record<string, unknown> = {}) => ({
    servicioId: ids.servicio,
    complejidad: 'MEDIA',
    cantidad: 2,
    anchoCm: 60,
    altoCm: '40.5',
    detallesDiseno: 'Piñata de unicornio con arcoíris',
    ...extra,
  });

  it('calcular es público, devuelve solo el estimado y no guarda nada (RF-07, RN-01)', async () => {
    const antes = await prisma.cotizacion.count();
    const res = await request(app).post('/api/v1/cotizaciones/calcular').send(pedido());
    // A: 2.50×2=5.00×0.75=3.75 ; B: 2.00×3.10=6.20 → 9.95 ; 4×2×6=48 ; 57.95×1.20=69.54
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ valorEstimado: '69.54', esEstimada: true });
    // RF-07: mismos parámetros → mismo valor.
    const otra = await request(app).post('/api/v1/cotizaciones/calcular').send(pedido());
    expect(otra.body).toEqual(res.body);
    expect(await prisma.cotizacion.count()).toBe(antes);
  });

  it('sin receta completa → 422 WhatsApp; inactivo o inexistente → 404', async () => {
    const sin = await request(app)
      .post('/api/v1/cotizaciones/calcular')
      .send(pedido({ servicioId: ids.sinReceta }));
    expect(sin.status).toBe(422);
    expect((sin.body as CuerpoError).error).toEqual({
      codigo: 'NO_COTIZABLE',
      mensaje: MENSAJE_NO_COTIZABLE,
    });
    for (const servicioId of [ids.inactivo, '00000000-0000-4000-8000-000000000999']) {
      const res = await request(app)
        .post('/api/v1/cotizaciones/calcular')
        .send(pedido({ servicioId }));
      expect(res.status).toBe(404);
    }
    const ajeno = await request(app)
      .post('/api/v1/cotizaciones/calcular')
      .send(pedido({ materialIds: ['00000000-0000-4000-8000-000000000998'] }));
    expect(ajeno.status).toBe(400);
  });

  it('flujo completo con RN-02, RN-05, RN-01 y transiciones', async () => {
    // Guardar exige sesión de cliente y detalles.
    expect((await request(app).post('/api/v1/cotizaciones').send(pedido())).status).toBe(401);
    const sinDetalles = await request(app)
      .post('/api/v1/cotizaciones')
      .set(auth(tokens.cliente))
      .send(pedido({ detallesDiseno: undefined }));
    expect(sinDetalles.status).toBe(400);

    const creada = await request(app)
      .post('/api/v1/cotizaciones')
      .set(auth(tokens.cliente))
      .send(pedido());
    expect(creada.status).toBe(201);
    const vista = creada.body as VistaCliente;
    expect(vista).toMatchObject({
      estado: 'PENDIENTE',
      esEstimada: true,
      valorEstimado: '69.54',
      precioFinal: null,
      anchoCm: '60.00',
      altoCm: '40.50',
    });
    expect(vista).not.toHaveProperty('desglose');
    expect(vista).not.toHaveProperty('materiales');
    const id = vista.id;

    // Detalles guardados con el precio copiado (RN-02).
    const detalles = await prisma.detalleCotizacionMaterial.findMany({
      where: { cotizacionId: id },
      orderBy: { precioUnitario: 'asc' },
    });
    expect(
      detalles.map((d) => [
        d.cantidad.toFixed(2),
        d.precioUnitario.toFixed(2),
        d.subtotal.toFixed(2),
      ]),
    ).toEqual([
      ['5.00', '0.75', '3.75'],
      ['2.00', '3.10', '6.20'],
    ]);

    // RN-02: cambian los precios, las horas y la configuración → la cotización NO cambia.
    await prisma.material.update({
      where: { id: ids.materialA },
      data: { precioUnitario: '9.99' },
    });
    await prisma.servicio.update({
      where: { id: ids.servicio },
      data: { horasManoObraReferencia: '9.00' },
    });
    const cambio = await request(app)
      .post('/api/v1/admin/configuracion-precios')
      .set(auth(tokens.admin))
      .send({ costoManoObraHora: '8.00', factores: { BAJA: '1.00', MEDIA: '1.40', ALTA: '1.60' } });
    expect(cambio.status).toBe(201);

    const detalleAdmin = await request(app)
      .get(`/api/v1/admin/cotizaciones/${id}`)
      .set(auth(tokens.admin));
    expect(detalleAdmin.status).toBe(200);
    const admin = detalleAdmin.body as DetalleAdmin;
    expect(admin.cliente.email).toBe(`cliente${DOMINIO}`);
    expect(admin.desglose).toMatchObject({
      subtotalMateriales: '9.95',
      horasManoObra: '4.00',
      costoManoObraHora: '6.00',
      costoManoObra: '48.00',
      factorComplejidad: '1.20',
      valorEstimado: '69.54',
      configuracionPrecios: { id: configuracionUsada },
    });
    expect(admin.desglose.materiales.map((m) => m.precioUnitario).sort()).toEqual(['0.75', '3.10']);
    // Una cotización NUEVA sí usa los valores nuevos (RF-08).
    const nueva = await request(app).post('/api/v1/cotizaciones/calcular').send(pedido());
    // A: 5.00×9.99=49.95 ; B 6.20 → 56.15 ; 9×2×8=144 ; 200.15×1.40=280.21
    expect(nueva.body).toEqual({ valorEstimado: '280.21', esEstimada: true });

    // RN-05: el otro cliente no la ve (404) ni la lista.
    const ajena = await request(app).get(`/api/v1/cotizaciones/${id}`).set(auth(tokens.otro));
    expect(ajena.status).toBe(404);
    const listaOtro = await request(app).get('/api/v1/cotizaciones').set(auth(tokens.otro));
    expect((listaOtro.body as { datos: unknown[] }).datos).toEqual([]);
    const listaMia = await request(app).get('/api/v1/cotizaciones').set(auth(tokens.cliente));
    expect(listaMia.body).toMatchObject({ paginacion: { total: 1 }, datos: [{ id }] });
    // Admin en rutas del cliente → 403; cliente en rutas admin → 403.
    expect((await request(app).get('/api/v1/cotizaciones').set(auth(tokens.admin))).status).toBe(
      403,
    );
    expect(
      (await request(app).get('/api/v1/admin/cotizaciones').set(auth(tokens.cliente))).status,
    ).toBe(403);

    // Aceptar antes de enviar → 409.
    const pronto = await request(app)
      .patch(`/api/v1/cotizaciones/${id}/aceptar`)
      .set(auth(tokens.cliente));
    expect(pronto.status).toBe(409);
    expect((pronto.body as CuerpoError).error.codigo).toBe('CONFLICTO');

    // Admin lista con filtro y envía con precio final (RN-01: deja de ser estimada).
    const pendientes = await request(app)
      .get('/api/v1/admin/cotizaciones?estado=PENDIENTE&porPagina=100')
      .set(auth(tokens.admin));
    expect((pendientes.body as { datos: { id: string }[] }).datos.map((c) => c.id)).toContain(id);
    const enviada = await request(app)
      .patch(`/api/v1/admin/cotizaciones/${id}/enviar`)
      .set(auth(tokens.admin))
      .send({ precioFinal: '75.00', observacionesAdmin: 'Incluye entrega' });
    expect(enviada.status).toBe(200);
    expect(enviada.body).toMatchObject({
      estado: 'ENVIADA',
      esEstimada: false,
      precioFinal: '75.00',
      observacionesAdmin: 'Incluye entrega',
    });
    const otraVez = await request(app)
      .patch(`/api/v1/admin/cotizaciones/${id}/enviar`)
      .set(auth(tokens.admin));
    expect(otraVez.status).toBe(409);

    // El otro cliente no puede responderla (404).
    const ajenaAceptar = await request(app)
      .patch(`/api/v1/cotizaciones/${id}/aceptar`)
      .set(auth(tokens.otro));
    expect(ajenaAceptar.status).toBe(404);

    // Dos respuestas a la vez: solo una gana (sin carreras).
    const [r1, r2] = await Promise.all([
      request(app).patch(`/api/v1/cotizaciones/${id}/aceptar`).set(auth(tokens.cliente)),
      request(app).patch(`/api/v1/cotizaciones/${id}/rechazar`).set(auth(tokens.cliente)),
    ]);
    expect([r1.status, r2.status].sort()).toEqual([200, 409]);
    const final = await prisma.cotizacion.findUniqueOrThrow({ where: { id } });
    expect(['ACEPTADA', 'RECHAZADA']).toContain(final.estado);
    expect(final.respondidaEn).not.toBeNull();
    expect(final.enviadaEn).not.toBeNull();
  });

  it('enviar sin precio final mantiene la cotización estimada (RN-01)', async () => {
    const creada = await request(app)
      .post('/api/v1/cotizaciones')
      .set(auth(tokens.otro))
      .send(pedido({ complejidad: 'BAJA', cantidad: 1, anchoCm: null, altoCm: undefined }));
    expect(creada.status).toBe(201);
    const id = (creada.body as VistaCliente).id;
    const enviada = await request(app)
      .patch(`/api/v1/admin/cotizaciones/${id}/enviar`)
      .set(auth(tokens.admin))
      .send({});
    expect(enviada.body).toMatchObject({ estado: 'ENVIADA', esEstimada: true, precioFinal: null });
    const rechazada = await request(app)
      .patch(`/api/v1/cotizaciones/${id}/rechazar`)
      .set(auth(tokens.otro));
    expect(rechazada.status).toBe(200);
    expect(rechazada.body).toMatchObject({ estado: 'RECHAZADA', esEstimada: true });
    const noExiste = await request(app)
      .get('/api/v1/admin/cotizaciones/00000000-0000-4000-8000-000000000997')
      .set(auth(tokens.admin));
    expect(noExiste.status).toBe(404);
  });

  it('RF-06: los materialesCotizables de la ficha son exactamente los que aceptan las cotizaciones', async () => {
    const material = (nombre: string, activo = true) =>
      prisma.material.create({
        data: { nombre: `${PREFIJO}${nombre}`, unidad: 'unidad', precioUnitario: '1.00', activo },
      });
    const sinCantidad = await material('Silicona sin cantidad');
    const cero = await material('Escarcha cantidad cero');
    const inactivo = await material('Barniz inactivo', false);
    const servicio = await prisma.servicio.create({
      data: {
        nombre: `${PREFIJO}Coherencia`,
        categoriaId: ids.categoria,
        horasManoObraReferencia: '1.00',
        materialesHabituales: {
          create: [
            { materialId: ids.materialB, cantidadReferencial: '1.00' },
            { materialId: ids.materialA, cantidadReferencial: '0.50' },
            { materialId: sinCantidad.id },
            { materialId: cero.id, cantidadReferencial: '0' },
            { materialId: inactivo.id, cantidadReferencial: '3.00' },
          ],
        },
      },
    });

    const ficha = await request(app).get(`/api/v1/catalogo/servicios/${servicio.id}`);
    expect(ficha.status).toBe(200);
    const publica = (
      ficha.body as {
        servicio: { materialesCotizables: { id: string }[]; materialesHabituales: string[] };
      }
    ).servicio;
    // Por nombre; sin el habitual sin cantidad, el de cantidad 0 ni el inactivo.
    expect(publica.materialesCotizables).toEqual([
      { id: ids.materialA, nombre: `${PREFIJO}Cartulina` },
      { id: ids.materialB, nombre: `${PREFIJO}Pintura` },
    ]);
    // materialesHabituales no cambia: todos los activos, por nombre.
    expect(publica.materialesHabituales).toEqual([
      `${PREFIJO}Cartulina`,
      `${PREFIJO}Escarcha cantidad cero`,
      `${PREFIJO}Pintura`,
      `${PREFIJO}Silicona sin cantidad`,
    ]);

    const ofrecidos = publica.materialesCotizables.map((m) => m.id);
    const base = { servicioId: servicio.id, complejidad: 'BAJA', cantidad: 1 };
    const calcular = (materialIds: string[]) =>
      request(app)
        .post('/api/v1/cotizaciones/calcular')
        .send({ ...base, materialIds });
    expect((await calcular(ofrecidos)).status).toBe(200);
    expect((await calcular([ids.materialB])).status).toBe(200);
    for (const fuera of [sinCantidad.id, cero.id, inactivo.id]) {
      const res = await calcular([ids.materialA, fuera]);
      expect(res.status).toBe(400);
      expect((res.body as CuerpoError).error.detalles?.[0]?.campo).toBe('materialIds.1');
    }

    const guardar = (materialIds: string[]) =>
      request(app)
        .post('/api/v1/cotizaciones')
        .set(auth(tokens.cliente))
        .send({ ...base, materialIds, detallesDiseno: 'Prueba de coherencia de materiales' });
    expect((await guardar(ofrecidos)).status).toBe(201);
    expect((await guardar([ids.materialA])).status).toBe(201);
    expect((await guardar([sinCantidad.id])).status).toBe(400);
  });
});
