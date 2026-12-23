/**
 * Avisos dentro de la app contra PostgreSQL (6.1: RF-20, RN-05).
 * Usuarios del dominio `avisos.creafacil.test` y catálogo con el prefijo `[avisos-int] `.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';

import { crearApp } from '../../src/app.js';
import { crearAvisador } from '../../src/modules/notificaciones/avisos.js';
import { ejecutarEntregaProximaCli } from '../../src/modules/notificaciones/entrega-proxima.cli.js';
import { crearNotificacionesRepository } from '../../src/modules/notificaciones/notificaciones.repository.js';
import { MENSAJE_NOTIFICACION_NO_EXISTE } from '../../src/modules/notificaciones/notificaciones.service.js';
import { hoyEnZona, sumarDias } from '../../src/modules/solicitudes/solicitudes.service.js';
import { crearClientePrisma } from '../../src/shared/database/prisma.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { lisa } from '../imagenes-prueba.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const DOMINIO = '@avisos.creafacil.test';
const PASSWORD = 'Clave-Avisos-2026';
const PREFIJO = '[avisos-int] ';

interface Aviso {
  id: string;
  tipo: string;
  titulo: string;
  mensaje: string;
  leida: boolean;
  leidaEn: string | null;
  referenciaId: string | null;
  destino: { tipo: string; id: string } | null;
  creadaEn: string;
}
interface Lista {
  datos: Aviso[];
  paginacion: { pagina: number; porPagina: number; total: number; totalPaginas: number };
  noLeidas: number;
}

describe('avisos dentro de la app (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const almacenamiento = crearAlmacenamientoMemoria();
  const app = crearApp(envDeIntegracion(), { prisma, almacenamiento });
  // Mismo servidor con AVISO_ENTREGA_DIAS=0 (solo avisa el mismo día).
  const appCeroDias = crearApp(
    { ...envDeIntegracion(), AVISO_ENTREGA_DIAS: 0 },
    { prisma, almacenamiento },
  );
  // Servidor cuyo guardado de avisos falla: la operación principal debe responder igual.
  const avisarFallo = vi.fn();
  const appAvisosCaidos = crearApp(envDeIntegracion(), {
    prisma,
    almacenamiento,
    avisos: crearAvisador({
      guardar: () => Promise.reject(new Error('la tabla de avisos no responde')),
      avisar: avisarFallo,
    }),
  });

  const tokens = { admin: '', cliente: '', otro: '', tercero: '' };
  const ids = { cliente: '', servicio: '' };
  const hoy = hoyEnZona(new Date());
  const enDias = (dias: number) => sumarDias(hoy, dias);
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  let semillaImagen = 300;

  async function iniciarSesion(email: string): Promise<string> {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    return (res.body as { token: string }).token;
  }

  async function borrarDatos(): Promise<void> {
    const where = { cliente: { email: { endsWith: DOMINIO } } };
    await prisma.pago.deleteMany({ where: { pedido: where } });
    await prisma.historialEstadoPedido.deleteMany({ where: { pedido: where } });
    await prisma.pedido.deleteMany({ where });
    await prisma.solicitud.deleteMany({ where });
    await prisma.cotizacion.deleteMany({ where });
    await prisma.servicio.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.material.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.categoria.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    // Sus notificaciones caen en cascada con el usuario.
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
  }

  const avisos = (token: string, query = '', servidor = app) =>
    request(servidor).get(`/api/v1/notificaciones${query}`).set(auth(token));

  const contador = async (token: string, servidor = app) => {
    const res = await request(servidor).get('/api/v1/notificaciones/contador').set(auth(token));
    expect(res.status).toBe(200);
    return (res.body as { noLeidas: number }).noLeidas;
  };

  /** Avisos guardados de un tipo y una referencia (directo en la BD). */
  const guardados = (tipo: string, referenciaId: string) =>
    prisma.notificacion.findMany({ where: { tipo: tipo as never, referenciaId } });

  async function cotizacion(token = tokens.cliente): Promise<string> {
    const res = await request(app).post('/api/v1/cotizaciones').set(auth(token)).send({
      servicioId: ids.servicio,
      complejidad: 'BAJA',
      cantidad: 1,
      detallesDiseno: 'Piñata de prueba de los avisos',
    });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  }

  async function enviar(id: string, precioFinal?: string, servidor = app) {
    const res = await request(servidor)
      .patch(`/api/v1/admin/cotizaciones/${id}/enviar`)
      .set(auth(tokens.admin))
      .send(precioFinal ? { precioFinal } : {});
    expect(res.status).toBe(200);
  }

  async function pedido(
    inicio: string,
    entrega: string,
    token = tokens.cliente,
    precioFinal = '20.00',
  ): Promise<string> {
    const id = await cotizacion(token);
    await enviar(id, precioFinal);
    expect(
      (await request(app).patch(`/api/v1/cotizaciones/${id}/aceptar`).set(auth(token))).status,
    ).toBe(200);
    const res = await request(app)
      .post('/api/v1/admin/pedidos')
      .set(auth(tokens.admin))
      .send({ cotizacionId: id, fechaInicio: inicio, fechaEntregaPrevista: entrega });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  }

  const estado = (id: string, cuerpo: Record<string, unknown>) =>
    request(app).patch(`/api/v1/admin/pedidos/${id}/estado`).set(auth(tokens.admin)).send(cuerpo);

  async function subirComprobante(pedidoId: string, referencia: string, monto: string) {
    semillaImagen += 7;
    const imagen = await lisa(semillaImagen, 200).jpeg().toBuffer();
    const res = await request(app)
      .post(`/api/v1/pedidos/${pedidoId}/pagos`)
      .set(auth(tokens.cliente))
      .field('referencia', referencia)
      .field('fechaPago', hoy)
      .field('monto', monto)
      .attach('comprobante', imagen, 'comprobante.jpg');
    expect(res.status).toBe(201);
    const pago = await prisma.pago.findFirstOrThrow({
      where: { pedidoId, referencia },
      select: { id: true },
    });
    return pago.id;
  }

  beforeAll(async () => {
    await borrarDatos();
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.createMany({
      data: [
        { nombre: 'Admin Avisos', email: `admin${DOMINIO}`, passwordHash, rol: 'ADMIN' },
        { nombre: 'Cliente Avisos', email: `cliente${DOMINIO}`, passwordHash },
        { nombre: 'Otro Avisos', email: `otro${DOMINIO}`, passwordHash },
        { nombre: 'Tercero Avisos', email: `tercero${DOMINIO}`, passwordHash },
      ],
    });
    ids.cliente = (
      await prisma.usuario.findUniqueOrThrow({ where: { email: `cliente${DOMINIO}` } })
    ).id;
    tokens.admin = await iniciarSesion(`admin${DOMINIO}`);
    tokens.cliente = await iniciarSesion(`cliente${DOMINIO}`);
    tokens.otro = await iniciarSesion(`otro${DOMINIO}`);
    tokens.tercero = await iniciarSesion(`tercero${DOMINIO}`);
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

  it('401 sin sesión, 403 para la administradora (RN-05) y 400 con datos inválidos', async () => {
    expect((await request(app).get('/api/v1/notificaciones')).status).toBe(401);
    expect((await request(app).get('/api/v1/notificaciones/contador')).status).toBe(401);
    expect((await request(app).patch('/api/v1/notificaciones/leidas')).status).toBe(401);
    expect((await avisos(tokens.admin)).status).toBe(403);
    expect((await request(app).get('/api/v1/admin/notificaciones')).status).toBe(401);
    expect(
      (await request(app).get('/api/v1/admin/notificaciones').set(auth(tokens.cliente))).status,
    ).toBe(403);

    const invalido = await avisos(tokens.cliente, '?soloNoLeidas=quizas&porPagina=0');
    expect(invalido.status).toBe(400);
    expect((invalido.body as { error: { codigo: string } }).error.codigo).toBe('VALIDACION');
    expect(
      (
        await request(app)
          .patch('/api/v1/notificaciones/no-es-uuid/leida')
          .set(auth(tokens.cliente))
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .patch('/api/v1/notificaciones/leidas')
          .set(auth(tokens.cliente))
          .send({ todas: true })
      ).status,
    ).toBe(400);
    expect(
      (await request(app).get('/api/v1/admin/notificaciones?limite=51').set(auth(tokens.admin)))
        .status,
    ).toBe(400);
  });

  it('COTIZACION_DISPONIBLE al enviar la cotización, solo al cliente dueño (RF-20, RN-01, RN-05)', async () => {
    const estimada = await cotizacion();
    await enviar(estimada);
    const conPrecio = await cotizacion();
    await enviar(conPrecio, '18.50');

    const res = await avisos(tokens.cliente);
    expect(res.status).toBe(200);
    const lista = res.body as Lista;
    const aviso = lista.datos.find((n) => n.referenciaId === estimada);
    expect(aviso).toMatchObject({
      tipo: 'COTIZACION_DISPONIBLE',
      titulo: 'Tu cotización está lista',
      leida: false,
      leidaEn: null,
      destino: { tipo: 'COTIZACION', id: estimada },
    });
    expect(aviso?.mensaje).toMatch(/: valor estimado \$ \d+\.\d{2} \(precio por confirmar\)\./);
    expect(lista.datos.find((n) => n.referenciaId === conPrecio)?.mensaje).toContain(
      'precio $ 18.50',
    );
    expect(Object.keys(aviso ?? {}).sort()).toEqual(
      [
        'creadaEn',
        'destino',
        'id',
        'leida',
        'leidaEn',
        'mensaje',
        'referenciaId',
        'tipo',
        'titulo',
      ].sort(),
    );
    // RN-05: el otro cliente no ve nada.
    const otro = (await avisos(tokens.otro)).body as Lista;
    expect(otro.datos).toEqual([]);
    expect(otro.noLeidas).toBe(0);
  });

  it('COTIZACION_DISPONIBLE al responder una solicitud con precio', async () => {
    const solicitud = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({
        servicioId: ids.servicio,
        descripcion: 'Quiero una piñata con forma de estrella',
        fechaDeseada: enDias(20),
      });
    expect(solicitud.status).toBe(201);
    const solicitudId = (solicitud.body as { id: string }).id;
    const respondida = await request(app)
      .patch(`/api/v1/admin/solicitudes/${solicitudId}/responder`)
      .set(auth(tokens.admin))
      .send({ precioFinal: '25.00' });
    expect(respondida.status).toBe(200);
    const cotizacionId = (respondida.body as { cotizacion: { id: string } }).cotizacion.id;
    const [aviso] = await guardados('COTIZACION_DISPONIBLE', cotizacionId);
    expect(aviso).toMatchObject({ usuarioId: ids.cliente, leida: false });
    expect(aviso?.mensaje).toContain('precio $ 25.00');
  });

  it('PEDIDO_ACEPTADO, CAMBIO_ESTADO_PEDIDO y ABONO_CONFIRMADO / ABONO_RECHAZADO (RF-20)', async () => {
    const id = await pedido(enDias(1), enDias(10));
    const [aceptado] = await guardados('PEDIDO_ACEPTADO', id);
    expect(aceptado).toMatchObject({ usuarioId: ids.cliente, titulo: 'Tu pedido fue registrado' });
    expect(aceptado?.mensaje).toContain('$ 20.00');

    // Abono que registra la administradora (efectivo).
    const efectivo = await request(app)
      .post(`/api/v1/admin/pedidos/${id}/pagos/efectivo`)
      .set(auth(tokens.admin))
      .send({ monto: '4.00', fechaPago: hoy });
    expect(efectivo.status).toBe(201);
    // Comprobante rechazado y otro confirmado.
    const rechazado = await subirComprobante(id, 'AVISOREF1', '3.00');
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/pagos/${rechazado}/rechazar`)
          .set(auth(tokens.admin))
          .send({ motivo: 'No se ve el número de la transferencia' })
      ).status,
    ).toBe(200);
    const confirmado = await subirComprobante(id, 'AVISOREF2', '3.00');
    expect(
      (
        await request(app)
          .patch(`/api/v1/admin/pagos/${confirmado}/confirmar`)
          .set(auth(tokens.admin))
      ).status,
    ).toBe(200);

    expect((await estado(id, { estado: 'EN_PROCESO', comentario: 'Ya empezamos' })).status).toBe(
      200,
    );
    expect((await estado(id, { estado: 'LISTO' })).status).toBe(200);
    const entregado = await estado(id, {
      estado: 'ENTREGADO',
      pagoSaldo: { metodo: 'EFECTIVO', fechaPago: hoy },
    });
    expect(entregado.status).toBe(200);

    const cambios = await prisma.notificacion.findMany({
      where: { referenciaId: id, tipo: 'CAMBIO_ESTADO_PEDIDO' },
      orderBy: { createdAt: 'asc' },
    });
    expect(cambios.map((n) => n.titulo)).toEqual([
      'Tu pedido está en proceso',
      'Tu pedido está listo',
      'Tu pedido está entregado',
    ]);
    expect(cambios[0]?.mensaje).toContain('Comentario: «Ya empezamos».');
    const abonos = await prisma.notificacion.findMany({
      where: { referenciaId: id, tipo: { in: ['ABONO_CONFIRMADO', 'ABONO_RECHAZADO'] } },
      orderBy: { createdAt: 'asc' },
    });
    expect(abonos.map((n) => [n.tipo, n.mensaje])).toEqual([
      [
        'ABONO_CONFIRMADO',
        'Registramos tu abono de $ 4.00 en efectivo. Ya cuenta en el pago de tu pedido.',
      ],
      [
        'ABONO_RECHAZADO',
        'No pudimos confirmar tu abono de $ 3.00. Motivo: «No se ve el número de la transferencia». Puedes subir otro comprobante o escribirnos por WhatsApp.',
      ],
      ['ABONO_CONFIRMADO', 'Confirmamos tu abono de $ 3.00. Ya cuenta en el pago de tu pedido.'],
      [
        'ABONO_CONFIRMADO',
        'Registramos tu abono de $ 13.00 en efectivo. Ya cuenta en el pago de tu pedido.',
      ],
    ]);
    expect(abonos.every((n) => n.usuarioId === ids.cliente)).toBe(true);
    // Destino de los avisos de pedido.
    const lista = (await avisos(tokens.cliente, '?porPagina=100')).body as Lista;
    expect(lista.datos.find((n) => n.referenciaId === id)?.destino).toEqual({
      tipo: 'PEDIDO',
      id,
    });
  });

  it('pendientes de la administradora: comprobantes por revisar y solicitudes por responder', async () => {
    const id = await pedido(enDias(2), enDias(12));
    const pagoId = await subirComprobante(id, 'AVISOREF3', '2.00');
    const solicitud = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({
        servicioId: ids.servicio,
        descripcion: 'Decoración para un cumpleaños infantil',
        fechaDeseada: enDias(30),
      });
    expect(solicitud.status).toBe(201);

    const res = await request(app)
      .get('/api/v1/admin/notificaciones?limite=50')
      .set(auth(tokens.admin));
    expect(res.status).toBe(200);
    const cuerpo = res.body as {
      total: number;
      comprobantesPorRevisar: number;
      solicitudesPendientes: number;
      datos: { tipo: string; mensaje: string; referenciaId: string; destino: unknown }[];
    };
    expect(cuerpo.total).toBe(cuerpo.comprobantesPorRevisar + cuerpo.solicitudesPendientes);
    expect(cuerpo.datos.find((d) => d.referenciaId === pagoId)).toMatchObject({
      tipo: 'COMPROBANTE_POR_REVISAR',
      mensaje: `Cliente Avisos subió un abono de $ 2.00 del pedido de «${PREFIJO}Piñata».`,
      destino: { tipo: 'PAGO', id: pagoId },
    });
    const solicitudId = (solicitud.body as { id: string }).id;
    expect(cuerpo.datos.find((d) => d.referenciaId === solicitudId)).toMatchObject({
      tipo: 'SOLICITUD_NUEVA',
      destino: { tipo: 'SOLICITUD', id: solicitudId },
    });
  });

  it('contador, solo no leídas, paginación y marcar leída / todas (RN-05)', async () => {
    const total = await contador(tokens.cliente);
    expect(total).toBeGreaterThanOrEqual(5);

    const pagina = (await avisos(tokens.cliente, '?pagina=1&porPagina=2')).body as Lista;
    expect(pagina.datos).toHaveLength(2);
    expect(pagina.paginacion).toMatchObject({ pagina: 1, porPagina: 2 });
    expect(pagina.noLeidas).toBe(total);
    // Orden: más reciente primero.
    const [primera, segunda] = pagina.datos;
    if (!primera || !segunda) {
      throw new Error('Faltan avisos');
    }
    expect(primera.creadaEn >= segunda.creadaEn).toBe(true);
    // RN-05: otro cliente no puede marcar la ajena (404 igual que si no existiera).
    const ajena = await request(app)
      .patch(`/api/v1/notificaciones/${primera.id}/leida`)
      .set(auth(tokens.otro));
    expect(ajena.status).toBe(404);
    expect((ajena.body as { error: { mensaje: string } }).error.mensaje).toBe(
      MENSAJE_NOTIFICACION_NO_EXISTE,
    );
    expect(
      (
        await request(app)
          .patch('/api/v1/notificaciones/00000000-0000-4000-8000-000000000000/leida')
          .set(auth(tokens.cliente))
      ).status,
    ).toBe(404);

    const marcada = await request(app)
      .patch(`/api/v1/notificaciones/${primera.id}/leida`)
      .set(auth(tokens.cliente));
    expect(marcada.status).toBe(200);
    const cuerpo = marcada.body as { notificacion: Aviso; noLeidas: number };
    expect(cuerpo.notificacion.leida).toBe(true);
    expect(cuerpo.notificacion.leidaEn).not.toBeNull();
    expect(cuerpo.noLeidas).toBe(total - 1);
    // Idempotente: conserva la fecha en que se leyó.
    const otraVez = await request(app)
      .patch(`/api/v1/notificaciones/${primera.id}/leida`)
      .set(auth(tokens.cliente));
    expect((otraVez.body as { notificacion: Aviso }).notificacion.leidaEn).toBe(
      cuerpo.notificacion.leidaEn,
    );

    const noLeidas = (await avisos(tokens.cliente, '?soloNoLeidas=true&porPagina=100'))
      .body as Lista;
    expect(noLeidas.datos.every((n) => !n.leida)).toBe(true);
    expect(noLeidas.paginacion.total).toBe(total - 1);

    const todas = await request(app)
      .patch('/api/v1/notificaciones/leidas')
      .set(auth(tokens.cliente));
    expect(todas.status).toBe(200);
    expect(todas.body).toEqual({ marcadas: total - 1, noLeidas: 0 });
    expect(await contador(tokens.cliente)).toBe(0);
    // El otro cliente no se ve afectado.
    expect(await contador(tokens.otro)).toBe(0);
  });

  it('ENTREGA_PROXIMA: idempotente, con días configurables y nuevo aviso si cambia la fecha', async () => {
    // Tercero: entrega mañana. Con AVISO_ENTREGA_DIAS=0 no se avisa; con 2 (por defecto), sí.
    const manana = await pedido(enDias(0), enDias(1), tokens.tercero);
    const lejano = await pedido(enDias(0), enDias(9), tokens.tercero);
    const cancelado = await pedido(enDias(0), enDias(1), tokens.tercero);
    expect((await estado(cancelado, { estado: 'CANCELADO' })).status).toBe(200);
    await prisma.notificacion.deleteMany({ where: { usuario: { email: `tercero${DOMINIO}` } } });

    expect(await contador(tokens.tercero, appCeroDias)).toBe(0);
    await expect(guardados('ENTREGA_PROXIMA', manana)).resolves.toHaveLength(0);

    // Varias consultas a la vez: un único aviso (bloqueo del pedido).
    await Promise.all([contador(tokens.tercero), contador(tokens.tercero), avisos(tokens.tercero)]);
    expect(await contador(tokens.tercero)).toBe(1);
    const [aviso] = await guardados('ENTREGA_PROXIMA', manana);
    expect(aviso?.mensaje).toBe(
      `La entrega de tu pedido de «${PREFIJO}Piñata» está prevista para mañana, ${enDias(1).split('-').reverse().join('/')}.`,
    );
    await expect(guardados('ENTREGA_PROXIMA', lejano)).resolves.toHaveLength(0);
    await expect(guardados('ENTREGA_PROXIMA', cancelado)).resolves.toHaveLength(0);

    // Cambia la fecha de entrega: se avisa de la nueva (una vez).
    const editado = await request(app)
      .patch(`/api/v1/admin/pedidos/${manana}`)
      .set(auth(tokens.admin))
      .send({ fechaEntregaPrevista: enDias(0) });
    expect(editado.status).toBe(200);
    await avisos(tokens.tercero, '', appCeroDias);
    await avisos(tokens.tercero);
    const despues = await guardados('ENTREGA_PROXIMA', manana);
    expect(despues).toHaveLength(2);
    expect(despues.some((n) => n.mensaje.includes('está prevista para hoy'))).toBe(true);
  });

  it('npm run avisos:entrega-proxima genera los de todos los clientes y es idempotente', async () => {
    const id = await pedido(enDias(0), enDias(2), tokens.otro);
    const salida: string[] = [];
    const errores: string[] = [];
    const dependencias = {
      crearPrisma: crearClientePrisma,
      escribir: (linea: string) => salida.push(linea),
      escribirError: (linea: string) => errores.push(linea),
    };
    const entorno = { DATABASE_URL: inject('databaseUrlTest'), AVISO_ENTREGA_DIAS: '2' };
    await expect(ejecutarEntregaProximaCli([], entorno, dependencias)).resolves.toBe(0);
    await expect(guardados('ENTREGA_PROXIMA', id)).resolves.toHaveLength(1);
    expect(salida[0]).toMatch(/^Avisos de entrega próxima \(AVISO_ENTREGA_DIAS=2\): \d+ pedido/);
    await expect(ejecutarEntregaProximaCli([], entorno, dependencias)).resolves.toBe(0);
    expect(salida[1]).toMatch(/, 0 aviso\(s\) nuevo\(s\)\.$/);
    expect(errores).toEqual([]);
    await expect(guardados('ENTREGA_PROXIMA', id)).resolves.toHaveLength(1);
  });

  it('si guardar el aviso falla, la operación principal responde igual y se registra', async () => {
    const id = await cotizacion();
    await enviar(id, undefined, appAvisosCaidos);
    const guardada = await prisma.cotizacion.findUniqueOrThrow({ where: { id } });
    expect(guardada.estado).toBe('ENVIADA');
    await expect(guardados('COTIZACION_DISPONIBLE', id)).resolves.toHaveLength(0);
    expect(avisarFallo).toHaveBeenCalledWith(
      `No se pudo guardar el aviso COTIZACION_DISPONIBLE de ${id}.`,
      expect.any(Error),
    );
  });

  it('no crea el aviso de entrega de un pedido que ya no existe', async () => {
    const repositorio = crearNotificacionesRepository(prisma);
    await expect(
      repositorio.crearEntregaProximaSiFalta(
        {
          usuarioId: ids.cliente,
          tipo: 'ENTREGA_PROXIMA',
          titulo: 'Tu entrega se acerca',
          mensaje: 'x 01/01/2027.',
          referenciaId: '00000000-0000-4000-8000-000000000000',
        },
        '01/01/2027.',
      ),
    ).resolves.toBe(false);
  });

  it('las notificaciones caen en cascada al borrar el usuario', async () => {
    const usuario = await prisma.usuario.create({
      data: { nombre: 'Temporal', email: `temporal${DOMINIO}`, passwordHash: 'x' },
    });
    await prisma.notificacion.create({
      data: {
        usuarioId: usuario.id,
        tipo: 'ABONO_RECHAZADO',
        titulo: 'Abono rechazado',
        mensaje: 'Prueba',
        referenciaId: null,
      },
    });
    await prisma.usuario.delete({ where: { id: usuario.id } });
    await expect(prisma.notificacion.count({ where: { usuarioId: usuario.id } })).resolves.toBe(0);
  });
});
