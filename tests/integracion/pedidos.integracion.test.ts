/**
 * Pedidos contra PostgreSQL (4.2: RF-12, RF-13, RF-14, RF-16, RN-02, RN-05).
 * Usuarios del dominio `pedidos.creafacil.test` y catálogo con el prefijo `[ped-int] `.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { crearApp } from '../../src/app.js';
import { MENSAJE_YA_TIENE_PEDIDO } from '../../src/modules/pedidos/pedidos.service.js';
import { hoyEnZona, sumarDias } from '../../src/modules/solicitudes/solicitudes.service.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const DOMINIO = '@pedidos.creafacil.test';
const PASSWORD = 'Clave-Pedidos-2026';
const PREFIJO = '[ped-int] ';

interface CuerpoError {
  error: { codigo: string; mensaje: string; detalles?: { campo: string; mensaje: string }[] };
}
interface Cambio {
  estadoAnterior: string | null;
  estadoNuevo: string;
  comentario: string | null;
  fecha: string;
  usuario?: { id: string; nombre: string };
}
interface Pedido {
  id: string;
  estado: string;
  precioAcordado: string;
  fechaInicio: string;
  fechaEntregaPrevista: string;
  duracionEstimadaDias: number;
  cotizacionId: string | null;
  solicitudId: string | null;
  entregadoEn: string | null;
  servicio: { id: string; nombre: string } | null;
  notas?: string | null;
  historial: Cambio[];
  cliente?: { id: string; email: string; telefono: string | null };
  cotizacion?: { id: string; desglose: unknown; pedido: { id: string; estado: string } | null };
  solicitud?: { id: string; fechaDeseada: string; estado: string; totalImagenes: number } | null;
}
interface Pagina<T> {
  datos: T[];
  paginacion: { pagina: number; porPagina: number; total: number; totalPaginas: number };
}

describe('pedidos (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const app = crearApp(envDeIntegracion(), {
    prisma,
    almacenamiento: crearAlmacenamientoMemoria(),
  });
  const tokens = { admin: '', cliente: '', otro: '' };
  const ids = { admin: '', servicio: '', material: '' };

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const enDias = (dias: number) => sumarDias(hoyEnZona(new Date()), dias);

  async function iniciarSesion(email: string): Promise<string> {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    return (res.body as { token: string }).token;
  }

  async function borrarDatos(): Promise<void> {
    const where = { cliente: { email: { endsWith: DOMINIO } } };
    await prisma.historialEstadoPedido.deleteMany({ where: { pedido: where } });
    await prisma.pedido.deleteMany({ where });
    await prisma.solicitud.deleteMany({ where });
    await prisma.cotizacion.deleteMany({ where });
    await prisma.servicio.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.material.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.categoria.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
  }

  /** Cotización del cliente → enviada por la admin (con o sin precio final) → aceptada. */
  async function cotizacionAceptada(precioFinal?: string, token = tokens.cliente) {
    const creada = await request(app).post('/api/v1/cotizaciones').set(auth(token)).send({
      servicioId: ids.servicio,
      complejidad: 'BAJA',
      cantidad: 1,
      detallesDiseno: 'Piñata de prueba de pedidos',
    });
    expect(creada.status).toBe(201);
    const id = (creada.body as { id: string }).id;
    const enviada = await request(app)
      .patch(`/api/v1/admin/cotizaciones/${id}/enviar`)
      .set(auth(tokens.admin))
      .send(precioFinal ? { precioFinal } : {});
    expect(enviada.status).toBe(200);
    const aceptada = await request(app)
      .patch(`/api/v1/cotizaciones/${id}/aceptar`)
      .set(auth(token));
    expect(aceptada.status).toBe(200);
    return { id, valorEstimado: (creada.body as { valorEstimado: string }).valorEstimado };
  }

  const convertir = (cuerpo: Record<string, unknown>, token = tokens.admin) =>
    request(app).post('/api/v1/admin/pedidos').set(auth(token)).send(cuerpo);

  const cambiarEstado = (id: string, estado: string, comentario?: string) =>
    request(app)
      .patch(`/api/v1/admin/pedidos/${id}/estado`)
      .set(auth(tokens.admin))
      .send({ estado, ...(comentario ? { comentario } : {}) });

  async function pedidoNuevo(precioFinal?: string): Promise<Pedido> {
    const { id } = await cotizacionAceptada(precioFinal);
    const res = await convertir({
      cotizacionId: id,
      fechaInicio: enDias(1),
      fechaEntregaPrevista: enDias(3),
    });
    expect(res.status).toBe(201);
    return res.body as Pedido;
  }

  beforeAll(async () => {
    await borrarDatos();
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.createMany({
      data: [
        { nombre: 'Admin Pedidos', email: `admin${DOMINIO}`, passwordHash, rol: 'ADMIN' },
        {
          nombre: 'Cliente Pedidos',
          email: `cliente${DOMINIO}`,
          passwordHash,
          telefono: '0990000001',
        },
        { nombre: 'Otro Pedidos', email: `otro${DOMINIO}`, passwordHash },
      ],
    });
    ids.admin = (
      await prisma.usuario.findUniqueOrThrow({ where: { email: `admin${DOMINIO}` } })
    ).id;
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
    const categoria = await prisma.categoria.create({ data: { nombre: `${PREFIJO}Categoría` } });
    const material = await prisma.material.create({
      data: { nombre: `${PREFIJO}Cartulina`, unidad: 'pliego', precioUnitario: '0.75' },
    });
    ids.material = material.id;
    ids.servicio = (
      await prisma.servicio.create({
        data: {
          nombre: `${PREFIJO}Piñata`,
          categoriaId: categoria.id,
          horasManoObraReferencia: '2.00',
          materialesHabituales: { create: [{ materialId: material.id, cantidadReferencial: '2' }] },
        },
      })
    ).id;
  });

  afterAll(async () => {
    await borrarDatos();
    await prisma.$disconnect();
  });

  it('401 sin sesión, 403 para el cliente en /admin y para la admin en /pedidos (RN-05)', async () => {
    expect((await request(app).post('/api/v1/admin/pedidos').send({})).status).toBe(401);
    expect((await convertir({}, tokens.cliente)).status).toBe(403);
    expect((await request(app).get('/api/v1/pedidos')).status).toBe(401);
    expect((await request(app).get('/api/v1/pedidos').set(auth(tokens.admin))).status).toBe(403);
  });

  it('convierte una cotización aceptada de una SOLICITUD: enlaza ambas y copia el precio final (RF-12, RN-02)', async () => {
    const solicitud = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({
        servicioId: ids.servicio,
        descripcion: 'Piñata con forma de estrella para cumpleaños',
        fechaDeseada: enDias(10),
        complejidad: 'MEDIA',
      });
    expect(solicitud.status).toBe(201);
    const { id: solicitudId, cotizacion } = solicitud.body as {
      id: string;
      cotizacion: { id: string };
    };
    await request(app)
      .patch(`/api/v1/admin/cotizaciones/${cotizacion.id}/enviar`)
      .set(auth(tokens.admin))
      .send({ precioFinal: '25.50', observacionesAdmin: 'Incluye relleno' })
      .expect(200);
    await request(app)
      .patch(`/api/v1/cotizaciones/${cotizacion.id}/aceptar`)
      .set(auth(tokens.cliente))
      .expect(200);

    const res = await convertir({
      cotizacionId: cotizacion.id,
      fechaInicio: enDias(2),
      fechaEntregaPrevista: enDias(6),
      notas: 'Nota interna: comprar cartulina',
      comentario: 'Pedido registrado',
    });
    expect(res.status).toBe(201);
    const pedido = res.body as Pedido;
    expect(pedido).toMatchObject({
      estado: 'PENDIENTE',
      precioAcordado: '25.50',
      fechaInicio: enDias(2),
      fechaEntregaPrevista: enDias(6),
      duracionEstimadaDias: 5,
      cotizacionId: cotizacion.id,
      solicitudId,
      entregadoEn: null,
      notas: 'Nota interna: comprar cartulina',
      servicio: { id: ids.servicio, nombre: `${PREFIJO}Piñata` },
      cliente: { email: `cliente${DOMINIO}`, telefono: '0990000001' },
      solicitud: {
        id: solicitudId,
        fechaDeseada: enDias(10),
        estado: 'ACEPTADA',
        totalImagenes: 0,
      },
      cotizacion: { id: cotizacion.id, pedido: { id: pedido.id, estado: 'PENDIENTE' } },
      historial: [
        {
          estadoAnterior: null,
          estadoNuevo: 'PENDIENTE',
          comentario: 'Pedido registrado',
          usuario: { id: ids.admin, nombre: 'Admin Pedidos' },
        },
      ],
    });
    expect(pedido.cotizacion?.desglose).toBeDefined();

    // Resumen «pedido» en las vistas de la solicitud y de la cotización (cliente y admin).
    const resumen = { id: pedido.id, estado: 'PENDIENTE' };
    const vistas = await Promise.all([
      request(app).get(`/api/v1/solicitudes/${solicitudId}`).set(auth(tokens.cliente)),
      request(app).get(`/api/v1/admin/solicitudes/${solicitudId}`).set(auth(tokens.admin)),
      request(app).get(`/api/v1/cotizaciones/${cotizacion.id}`).set(auth(tokens.cliente)),
      request(app).get(`/api/v1/admin/cotizaciones/${cotizacion.id}`).set(auth(tokens.admin)),
      request(app).get('/api/v1/admin/solicitudes?pagina=1&porPagina=100').set(auth(tokens.admin)),
    ]);
    for (const vista of vistas.slice(0, 4)) {
      expect(vista.status).toBe(200);
      expect((vista.body as { pedido: unknown }).pedido).toEqual(resumen);
    }
    const fila = (vistas[4].body as Pagina<{ id: string; pedido: unknown }>).datos.find(
      (s) => s.id === solicitudId,
    );
    expect(fila?.pedido).toEqual(resumen);
  });

  it('sin precio final copia el valor estimado aceptado y no cambia aunque cambien los costos (RN-02)', async () => {
    const { id, valorEstimado } = await cotizacionAceptada();
    const res = await convertir({
      cotizacionId: id,
      fechaInicio: enDias(0),
      fechaEntregaPrevista: enDias(0),
    });
    expect(res.status).toBe(201);
    const pedido = res.body as Pedido;
    expect(pedido).toMatchObject({
      precioAcordado: valorEstimado,
      solicitudId: null,
      duracionEstimadaDias: 1,
    });
    expect(pedido.solicitud).toBeNull();

    // Cambian el precio del material y las horas de la receta: el pedido no se recalcula.
    await prisma.material.update({ where: { id: ids.material }, data: { precioUnitario: '9.99' } });
    await prisma.servicio.update({
      where: { id: ids.servicio },
      data: { horasManoObraReferencia: '7.00' },
    });
    try {
      const nuevo = await request(app)
        .post('/api/v1/cotizaciones/calcular')
        .send({ servicioId: ids.servicio, complejidad: 'BAJA', cantidad: 1 });
      expect((nuevo.body as { valorEstimado: string }).valorEstimado).not.toBe(valorEstimado);
      const leido = await request(app)
        .get(`/api/v1/pedidos/${pedido.id}`)
        .set(auth(tokens.cliente));
      expect((leido.body as Pedido).precioAcordado).toBe(valorEstimado);
    } finally {
      await prisma.material.update({
        where: { id: ids.material },
        data: { precioUnitario: '0.75' },
      });
      await prisma.servicio.update({
        where: { id: ids.servicio },
        data: { horasManoObraReferencia: '2.00' },
      });
    }
  });

  it('404 si la cotización no existe; 409 si no está aceptada o ya es un pedido', async () => {
    const inexistente = await convertir({
      cotizacionId: '00000000-0000-4000-8000-000000000999',
      fechaInicio: enDias(1),
      fechaEntregaPrevista: enDias(2),
    });
    expect(inexistente.status).toBe(404);

    const creada = await request(app).post('/api/v1/cotizaciones').set(auth(tokens.cliente)).send({
      servicioId: ids.servicio,
      complejidad: 'BAJA',
      cantidad: 1,
      detallesDiseno: 'Cotización sin aceptar',
    });
    const pendiente = await convertir({
      cotizacionId: (creada.body as { id: string }).id,
      fechaInicio: enDias(1),
      fechaEntregaPrevista: enDias(2),
    });
    expect(pendiente.status).toBe(409);
    expect((pendiente.body as CuerpoError).error.mensaje).toBe(
      'Solo se puede convertir en pedido una cotización aceptada. Esta cotización está pendiente.',
    );

    const { id } = await cotizacionAceptada('10.00');
    const cuerpo = { cotizacionId: id, fechaInicio: enDias(1), fechaEntregaPrevista: enDias(2) };
    expect((await convertir(cuerpo)).status).toBe(201);
    const otra = await convertir(cuerpo);
    expect(otra.status).toBe(409);
    expect((otra.body as CuerpoError).error.mensaje).toBe(MENSAJE_YA_TIENE_PEDIDO);
  });

  it('dos conversiones simultáneas: solo una crea el pedido', async () => {
    const { id } = await cotizacionAceptada('11.00');
    const cuerpo = { cotizacionId: id, fechaInicio: enDias(1), fechaEntregaPrevista: enDias(2) };
    const respuestas = await Promise.all([convertir(cuerpo), convertir(cuerpo), convertir(cuerpo)]);
    expect(respuestas.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    await expect(prisma.pedido.count({ where: { cotizacionId: id } })).resolves.toBe(1);
    await expect(
      prisma.historialEstadoPedido.count({ where: { pedido: { cotizacionId: id } } }),
    ).resolves.toBe(1);
  });

  it('400 con fechas o campos inválidos (RF-16)', async () => {
    const { id } = await cotizacionAceptada('12.00');
    const casos: [Record<string, unknown>, string][] = [
      [{ fechaInicio: enDias(-1), fechaEntregaPrevista: enDias(2) }, 'fechaInicio'],
      [{ fechaInicio: enDias(3), fechaEntregaPrevista: enDias(2) }, 'fechaEntregaPrevista'],
      [
        { fechaInicio: enDias(1), fechaEntregaPrevista: enDias(2), duracionEstimadaDias: 3 },
        'duracionEstimadaDias',
      ],
      [{ fechaInicio: '2027-02-30', fechaEntregaPrevista: enDias(2) }, 'fechaInicio'],
      [
        { fechaInicio: enDias(1), fechaEntregaPrevista: enDias(2), precioAcordado: '1.00' },
        'precioAcordado',
      ],
    ];
    for (const [extra, campo] of casos) {
      const res = await convertir({ cotizacionId: id, ...extra });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      expect((res.body as CuerpoError).error.detalles?.map((d) => d.campo)).toContain(campo);
    }
    await expect(prisma.pedido.count({ where: { cotizacionId: id } })).resolves.toBe(0);
  });

  it('recorre los estados hasta ENTREGADO con historial y entregadoEn; los finales no cambian (RF-13)', async () => {
    const pedido = await pedidoNuevo('30.00');
    expect((await cambiarEstado(pedido.id, 'LISTO')).status).toBe(409);
    expect((await cambiarEstado(pedido.id, 'ENTREGADO')).status).toBe(409);
    expect((await cambiarEstado(pedido.id, 'EN_PROCESO', 'Empezamos')).status).toBe(200);
    expect((await cambiarEstado(pedido.id, 'PENDIENTE')).status).toBe(409);
    expect((await cambiarEstado(pedido.id, 'LISTO')).status).toBe(200);
    const antes = Date.now();
    const entregado = await cambiarEstado(pedido.id, 'ENTREGADO', 'Entregado en mano');
    expect(entregado.status).toBe(200);
    const cuerpo = entregado.body as Pedido;
    expect(cuerpo.estado).toBe('ENTREGADO');
    expect(Date.parse(cuerpo.entregadoEn ?? '')).toBeGreaterThanOrEqual(antes - 1000);
    expect(cuerpo.historial.map((c) => `${String(c.estadoAnterior)}→${c.estadoNuevo}`)).toEqual([
      'null→PENDIENTE',
      'PENDIENTE→EN_PROCESO',
      'EN_PROCESO→LISTO',
      'LISTO→ENTREGADO',
    ]);
    const final = await cambiarEstado(pedido.id, 'CANCELADO');
    expect(final.status).toBe(409);
    expect((final.body as CuerpoError).error.mensaje).toBe(
      'El pedido está entregado y ya no puede cambiar de estado.',
    );
    const editar = await request(app)
      .patch(`/api/v1/admin/pedidos/${pedido.id}`)
      .set(auth(tokens.admin))
      .send({ notas: 'tarde' });
    expect(editar.status).toBe(409);
    // El precio acordado no se tocó en ningún cambio (RN-02).
    expect(cuerpo.precioAcordado).toBe('30.00');
  });

  it('cancela desde PENDIENTE, EN_PROCESO o LISTO; cancelado es final', async () => {
    for (const camino of [[], ['EN_PROCESO'], ['EN_PROCESO', 'LISTO']]) {
      const pedido = await pedidoNuevo();
      for (const estado of camino) {
        expect((await cambiarEstado(pedido.id, estado)).status).toBe(200);
      }
      const cancelado = await cambiarEstado(pedido.id, 'CANCELADO', 'El cliente desistió');
      expect(cancelado.status).toBe(200);
      expect((cancelado.body as Pedido).entregadoEn).toBeNull();
      expect((await cambiarEstado(pedido.id, 'EN_PROCESO')).status).toBe(409);
    }
  });

  it('dos cambios de estado simultáneos: uno gana y el historial no se duplica', async () => {
    const pedido = await pedidoNuevo();
    const respuestas = await Promise.all([
      cambiarEstado(pedido.id, 'EN_PROCESO'),
      cambiarEstado(pedido.id, 'EN_PROCESO'),
    ]);
    expect(respuestas.map((r) => r.status).sort()).toEqual([200, 409]);
    await expect(
      prisma.historialEstadoPedido.count({ where: { pedidoId: pedido.id } }),
    ).resolves.toBe(2);
  });

  it('edita fechas, duración y notas de un pedido activo', async () => {
    const pedido = await pedidoNuevo();
    const res = await request(app)
      .patch(`/api/v1/admin/pedidos/${pedido.id}`)
      .set(auth(tokens.admin))
      .send({ fechaEntregaPrevista: enDias(8), duracionEstimadaDias: 4, notas: 'Cambio de fecha' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      fechaInicio: enDias(1),
      fechaEntregaPrevista: enDias(8),
      duracionEstimadaDias: 4,
      notas: 'Cambio de fecha',
      precioAcordado: pedido.precioAcordado,
    });
    const mala = await request(app)
      .patch(`/api/v1/admin/pedidos/${pedido.id}`)
      .set(auth(tokens.admin))
      .send({ fechaEntregaPrevista: enDias(0) });
    expect(mala.status).toBe(400);
    const vacia = await request(app)
      .patch(`/api/v1/admin/pedidos/${pedido.id}`)
      .set(auth(tokens.admin))
      .send({});
    expect(vacia.status).toBe(400);
    const inexistente = await request(app)
      .patch('/api/v1/admin/pedidos/00000000-0000-4000-8000-000000000999')
      .set(auth(tokens.admin))
      .send({ notas: 'x' });
    expect(inexistente.status).toBe(404);
  });

  it('el cliente ve solo sus pedidos, sin desglose, notas ni quién hizo el cambio (RF-14, RN-05)', async () => {
    const pedido = await pedidoNuevo('40.00');
    await cambiarEstado(pedido.id, 'EN_PROCESO', 'Ya estamos trabajando');

    const mio = await request(app).get(`/api/v1/pedidos/${pedido.id}`).set(auth(tokens.cliente));
    expect(mio.status).toBe(200);
    const vista = mio.body as Pedido;
    expect(vista).not.toHaveProperty('notas');
    expect(vista).not.toHaveProperty('cotizacion');
    expect(vista).not.toHaveProperty('cliente');
    expect(JSON.stringify(vista)).not.toMatch(/desglose|usuario|Admin Pedidos/);
    expect(vista.historial.at(-1)).toMatchObject({
      estadoAnterior: 'PENDIENTE',
      estadoNuevo: 'EN_PROCESO',
      comentario: 'Ya estamos trabajando',
    });

    const ajeno = await request(app).get(`/api/v1/pedidos/${pedido.id}`).set(auth(tokens.otro));
    expect(ajeno.status).toBe(404);
    expect((ajeno.body as CuerpoError).error.mensaje).toBe('El pedido no existe.');
    const listaOtro = await request(app).get('/api/v1/pedidos').set(auth(tokens.otro));
    expect((listaOtro.body as Pagina<Pedido>).paginacion.total).toBe(0);

    const enProceso = await request(app)
      .get('/api/v1/pedidos?estado=EN_PROCESO&pagina=1&porPagina=50')
      .set(auth(tokens.cliente));
    expect(enProceso.status).toBe(200);
    const pagina = enProceso.body as Pagina<Pedido>;
    expect(pagina.datos.length).toBeGreaterThan(0);
    expect(pagina.datos.every((p) => p.estado === 'EN_PROCESO')).toBe(true);
    expect(pagina.datos[0]).not.toHaveProperty('historial');
    expect(
      (await request(app).get('/api/v1/pedidos?estado=otro').set(auth(tokens.cliente))).status,
    ).toBe(400);
  });

  it('la administradora lista con filtros (estado y rango de entrega) y ve el detalle', async () => {
    const lejano = await cotizacionAceptada('50.00');
    const creado = await convertir({
      cotizacionId: lejano.id,
      fechaInicio: enDias(300),
      fechaEntregaPrevista: enDias(301),
    });
    const pedido = creado.body as Pedido;
    const res = await request(app)
      .get(
        `/api/v1/admin/pedidos?estado=PENDIENTE&entregaDesde=${enDias(301)}&entregaHasta=${enDias(301)}`,
      )
      .set(auth(tokens.admin));
    expect(res.status).toBe(200);
    const pagina = res.body as Pagina<Pedido>;
    expect(pagina.datos.map((p) => p.id)).toEqual([pedido.id]);
    expect(pagina.datos[0]).toMatchObject({
      precioAcordado: '50.00',
      cliente: { email: `cliente${DOMINIO}` },
    });

    const todos = await request(app)
      .get('/api/v1/admin/pedidos?porPagina=100')
      .set(auth(tokens.admin));
    const fechas = (todos.body as Pagina<Pedido>).datos.map((p) => p.fechaEntregaPrevista);
    expect(fechas).toEqual([...fechas].sort());

    expect(
      (await request(app).get(`/api/v1/admin/pedidos/${pedido.id}`).set(auth(tokens.admin))).status,
    ).toBe(200);
    expect(
      (
        await request(app)
          .get('/api/v1/admin/pedidos/00000000-0000-4000-8000-000000000999')
          .set(auth(tokens.admin))
      ).status,
    ).toBe(404);
    expect(
      (await request(app).get('/api/v1/admin/pedidos/no-es-uuid').set(auth(tokens.admin))).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get(`/api/v1/admin/pedidos?entregaDesde=${enDias(5)}&entregaHasta=${enDias(4)}`)
          .set(auth(tokens.admin))
      ).status,
    ).toBe(400);
  });
});
