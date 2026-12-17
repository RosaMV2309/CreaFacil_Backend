/**
 * Agenda contra PostgreSQL (5.1: RF-15, RF-17, RF-18, RF-19, RN-03, RN-04, RN-06 propuesta).
 * Usuarios del dominio `agenda.creafacil.test` y catálogo con el prefijo `[age-int] `.
 * Las fechas van a ~20 meses vista para no mezclarse con otros datos de la BD de pruebas.
 */
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { crearApp } from '../../src/app.js';
import { hoyEnZona, sumarDias } from '../../src/modules/solicitudes/solicitudes.service.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { lisa } from '../imagenes-prueba.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const DOMINIO = '@agenda.creafacil.test';
const PASSWORD = 'Clave-Agenda-2026';
const PREFIJO = '[age-int] ';

interface CuerpoError {
  error: { codigo: string; mensaje: string; detalles?: { campo: string; mensaje: string }[] };
}
interface Evento {
  tipo: string;
  origen: string;
  motivoTentativo: string | null;
  codigoTentativo: string | null;
  pedidoId: string | null;
  solicitudId: string | null;
  cotizacionId: string | null;
  servicio: { id: string; nombre: string } | null;
  cliente: { id: string; nombre: string };
  estado: string;
  fechaInicio: string;
  fechaFin: string;
  anticipoConfirmado: boolean | null;
}
interface Cruce extends Evento {
  diasCruzados: number;
  cruceDesde: string;
  cruceHasta: string;
}
interface Aviso {
  hayConflicto: boolean;
  confirmados: Cruce[];
  tentativos: Cruce[];
  mensaje: string | null;
}
interface Agenda {
  desde: string;
  hasta: string;
  exigeAnticipo: boolean;
  eventos: Evento[];
  resumen: { confirmados: number; tentativos: number; entregados: number };
}
interface Pedido {
  id: string;
  estado: string;
  ocupaAgenda: boolean;
  pagos: { anticipo: string; saldo: string };
  avisoAgenda: Aviso;
}

describe('agenda (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const app = crearApp(envDeIntegracion(), {
    prisma,
    almacenamiento: crearAlmacenamientoMemoria(),
  });
  const tokens = { admin: '', cliente: '' };
  const ids = { servicio: '' };
  const hoy = hoyEnZona(new Date());
  const dia = (n: number) => sumarDias(hoy, 600 + n);

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const error = (res: { body: unknown }) => (res.body as CuerpoError).error;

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
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
  }

  async function cotizacionAceptada(): Promise<string> {
    const creada = await request(app).post('/api/v1/cotizaciones').set(auth(tokens.cliente)).send({
      servicioId: ids.servicio,
      complejidad: 'BAJA',
      cantidad: 1,
      detallesDiseno: 'Mural de prueba de la agenda',
    });
    expect(creada.status).toBe(201);
    const id = (creada.body as { id: string }).id;
    const enviada = await request(app)
      .patch(`/api/v1/admin/cotizaciones/${id}/enviar`)
      .set(auth(tokens.admin))
      .send({ precioFinal: '20.00' });
    expect(enviada.status).toBe(200);
    const aceptada = await request(app)
      .patch(`/api/v1/cotizaciones/${id}/aceptar`)
      .set(auth(tokens.cliente));
    expect(aceptada.status).toBe(200);
    return id;
  }

  const convertir = async (inicio: number, fin: number) =>
    request(app)
      .post('/api/v1/admin/pedidos')
      .set(auth(tokens.admin))
      .send({
        cotizacionId: await cotizacionAceptada(),
        fechaInicio: dia(inicio),
        fechaEntregaPrevista: dia(fin),
      });

  const verAgenda = (query: Record<string, string>, token = tokens.admin) =>
    request(app).get('/api/v1/admin/agenda').query(query).set(auth(token));

  const comprobar = (cuerpo: Record<string, unknown>, token = tokens.admin) =>
    request(app).post('/api/v1/admin/agenda/comprobar').set(auth(token)).send(cuerpo);

  const editar = (id: string, cuerpo: Record<string, unknown>) =>
    request(app).patch(`/api/v1/admin/pedidos/${id}`).set(auth(tokens.admin)).send(cuerpo);

  /** Eventos de la agenda que son de esta prueba. */
  const mios = (agenda: Agenda) =>
    agenda.eventos.filter((e) => e.cliente.nombre === 'Cliente Agenda');

  beforeAll(async () => {
    await borrarDatos();
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.createMany({
      data: [
        { nombre: 'Admin Agenda', email: `admin${DOMINIO}`, passwordHash, rol: 'ADMIN' },
        { nombre: 'Cliente Agenda', email: `cliente${DOMINIO}`, passwordHash },
      ],
    });
    tokens.admin = await iniciarSesion(`admin${DOMINIO}`);
    tokens.cliente = await iniciarSesion(`cliente${DOMINIO}`);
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
      data: { nombre: `${PREFIJO}Pintura`, unidad: 'litro', precioUnitario: '3.00' },
    });
    ids.servicio = (
      await prisma.servicio.create({
        data: {
          nombre: `${PREFIJO}Mural`,
          categoriaId: categoria.id,
          horasManoObraReferencia: '2.00',
          materialesHabituales: { create: [{ materialId: material.id, cantidadReferencial: '1' }] },
        },
      })
    ).id;
  });

  afterAll(async () => {
    await borrarDatos();
    await prisma.$disconnect();
  });

  it('401 sin sesión y 403 para el cliente (RN-05)', async () => {
    expect((await request(app).get('/api/v1/admin/agenda')).status).toBe(401);
    expect((await request(app).post('/api/v1/admin/agenda/comprobar').send({})).status).toBe(401);
    expect((await verAgenda({ desde: dia(0), hasta: dia(1) }, tokens.cliente)).status).toBe(403);
    expect((await comprobar({}, tokens.cliente)).status).toBe(403);
  });

  it('400: rango obligatorio, coherente y de como mucho 93 días; comprobar valida las fechas', async () => {
    const sinRango = await verAgenda({});
    expect(sinRango.status).toBe(400);
    expect(error(sinRango).codigo).toBe('VALIDACION');
    expect((await verAgenda({ desde: dia(5), hasta: dia(1) })).status).toBe(400);
    const largo = await verAgenda({ desde: dia(0), hasta: dia(93) });
    expect(largo.status).toBe(400);
    expect(error(largo).mensaje).toBe('El rango de la agenda no puede superar 93 días.');
    expect((await verAgenda({ desde: dia(0), hasta: dia(92) })).status).toBe(200);
    const invertido = await comprobar({ fechaInicio: dia(3), fechaEntregaPrevista: dia(1) });
    expect(invertido.status).toBe(400);
    expect(error(invertido).detalles?.[0]?.campo).toBe('fechaEntregaPrevista');
  });

  it('flujo completo: tentativos, confirmados, cruces y avisos que NO bloquean (RF-15 a RF-19)', async () => {
    // 1) Pedido A sin anticipo → TENTATIVO «Pendiente de anticipo» (RN-06 propuesta).
    const resA = await convertir(10, 12);
    expect(resA.status).toBe(201);
    const a = resA.body as Pedido;
    expect(a.avisoAgenda).toEqual({
      hayConflicto: false,
      confirmados: [],
      tentativos: [],
      mensaje: null,
    });
    let agenda = (await verAgenda({ desde: dia(0), hasta: dia(30) })).body as Agenda;
    expect(mios(agenda)).toEqual([
      expect.objectContaining({
        tipo: 'TENTATIVO',
        origen: 'PEDIDO',
        motivoTentativo: 'Pendiente de anticipo',
        pedidoId: a.id,
        fechaInicio: dia(10),
        fechaFin: dia(12),
        estado: 'PENDIENTE',
        anticipoConfirmado: false,
        servicio: { id: ids.servicio, nombre: `${PREFIJO}Mural` },
      }),
    ]);

    // 2) La admin registra el anticipo en efectivo: pasa a ocupar la agenda (avisoAgenda incluido).
    const anticipo = await request(app)
      .post(`/api/v1/admin/pedidos/${a.id}/pagos/efectivo`)
      .set(auth(tokens.admin))
      .send({ tipo: 'ANTICIPO', monto: a.pagos.anticipo, fechaPago: hoy });
    expect(anticipo.status).toBe(201);
    expect(anticipo.body).toMatchObject({
      ocupaAgenda: true,
      avisoAgenda: { hayConflicto: false },
    });
    agenda = (await verAgenda({ desde: dia(0), hasta: dia(30) })).body as Agenda;
    expect(mios(agenda)).toEqual([
      expect.objectContaining({ tipo: 'CONFIRMADO', motivoTentativo: null, pedidoId: a.id }),
    ]);

    // 3) Pedido B que se cruza con A el día 12 (mismo día de entrega e inicio): aviso y se guarda.
    const resB = await convertir(12, 14);
    expect(resB.status).toBe(201);
    const b = resB.body as Pedido;
    expect(b.avisoAgenda.hayConflicto).toBe(true);
    expect(b.avisoAgenda.confirmados).toEqual([
      expect.objectContaining({
        pedidoId: a.id,
        cruceDesde: dia(12),
        cruceHasta: dia(12),
        diasCruzados: 1,
      }),
    ]);
    expect(b.avisoAgenda.mensaje).toMatch(/^Las fechas se cruzan con 1 trabajo confirmado\./);
    expect(
      (await request(app).get(`/api/v1/admin/pedidos/${b.id}`).set(auth(tokens.admin))).status,
    ).toBe(200);

    // 4) Comprobar sin guardar (RF-17): B es tentativo; excluyendo A no hay conflicto.
    const cruce = (await comprobar({ fechaInicio: dia(11), fechaEntregaPrevista: dia(13) }))
      .body as Aviso;
    expect(cruce.hayConflicto).toBe(true);
    expect(cruce.confirmados.map((c) => c.pedidoId)).toEqual([a.id]);
    expect(cruce.tentativos.map((c) => c.pedidoId)).toEqual([b.id]);
    const excluido = await comprobar({
      fechaInicio: dia(11),
      fechaEntregaPrevista: dia(13),
      pedidoIdExcluir: a.id,
    });
    expect(excluido.status).toBe(200);
    expect(excluido.body).toMatchObject({ hayConflicto: false, confirmados: [] });

    // 5) Editar B: fuera del cruce no avisa; de vuelta encima de A avisa y se guarda igual.
    const fuera = await editar(b.id, { fechaInicio: dia(13), fechaEntregaPrevista: dia(15) });
    expect(fuera.status).toBe(200);
    expect((fuera.body as Pedido).avisoAgenda.hayConflicto).toBe(false);
    const encima = await editar(b.id, { fechaInicio: dia(10), fechaEntregaPrevista: dia(11) });
    expect(encima.status).toBe(200);
    expect((encima.body as Pedido).avisoAgenda.hayConflicto).toBe(true);
    expect(encima.body).toMatchObject({ fechaInicio: dia(10), fechaEntregaPrevista: dia(11) });
    // Editar A no se cruza consigo mismo (B sigue tentativo).
    const propio = await editar(a.id, { notas: 'Revisar paredes' });
    expect((propio.body as Pedido).avisoAgenda).toMatchObject({
      hayConflicto: false,
      tentativos: [expect.objectContaining({ pedidoId: b.id })],
    });

    // 6) El cliente sube el comprobante del anticipo de B y la admin lo confirma: avisa y confirma.
    const imagen = await lisa(41, 31).jpeg().toBuffer();
    const subida = await request(app)
      .post(`/api/v1/pedidos/${b.id}/pagos`)
      .set(auth(tokens.cliente))
      .field('referencia', 'AGENDA001')
      .field('fechaPago', hoy)
      .attach('comprobante', imagen, 'comprobante.jpg');
    expect(subida.status).toBe(201);
    const pagoId = (subida.body as { pagosRegistrados: { id: string }[] }).pagosRegistrados[0]?.id;
    const confirmado = await request(app)
      .patch(`/api/v1/admin/pagos/${String(pagoId)}/confirmar`)
      .set(auth(tokens.admin));
    expect(confirmado.status).toBe(200);
    expect(confirmado.body).toMatchObject({
      estado: 'CONFIRMADO',
      avisoAgenda: {
        hayConflicto: true,
        confirmados: [expect.objectContaining({ pedidoId: a.id })],
      },
    });
    agenda = (await verAgenda({ desde: dia(0), hasta: dia(30) })).body as Agenda;
    expect(mios(agenda).map((e) => [e.pedidoId, e.tipo])).toEqual([
      [b.id, 'CONFIRMADO'],
      [a.id, 'CONFIRMADO'],
    ]);

    // 7) Entregado: fuera de la agenda salvo incluirEntregados; cancelado: nunca.
    for (const estado of ['EN_PROCESO', 'LISTO', 'ENTREGADO']) {
      const res = await request(app)
        .patch(`/api/v1/admin/pedidos/${a.id}/estado`)
        .set(auth(tokens.admin))
        .send({ estado });
      expect(res.status).toBe(200);
    }
    const cancelado = await request(app)
      .patch(`/api/v1/admin/pedidos/${b.id}/estado`)
      .set(auth(tokens.admin))
      .send({ estado: 'CANCELADO' });
    expect(cancelado.status).toBe(200);
    agenda = (await verAgenda({ desde: dia(0), hasta: dia(30) })).body as Agenda;
    expect(mios(agenda)).toEqual([]);
    const historial = (
      await verAgenda({ desde: dia(0), hasta: dia(30), incluirEntregados: 'true' })
    ).body as Agenda;
    expect(mios(historial).map((e) => [e.pedidoId, e.tipo])).toEqual([[a.id, 'ENTREGADO']]);
    expect(
      ((await comprobar({ fechaInicio: dia(10), fechaEntregaPrevista: dia(14) })).body as Aviso)
        .hayConflicto,
    ).toBe(false);
  });

  it('solicitudes pendientes como tentativas en su fecha deseada (RF-19)', async () => {
    const res = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({
        servicioId: ids.servicio,
        descripcion: 'Mural para el cuarto de los niños',
        fechaDeseada: dia(20),
      });
    expect(res.status).toBe(201);
    const solicitudId = (res.body as { id: string }).id;
    const agenda = (await verAgenda({ desde: dia(20), hasta: dia(20) })).body as Agenda;
    expect(agenda.exigeAnticipo).toBe(true);
    expect(mios(agenda)).toEqual([
      expect.objectContaining({
        tipo: 'TENTATIVO',
        origen: 'SOLICITUD',
        motivoTentativo: 'Solicitud pendiente',
        pedidoId: null,
        solicitudId,
        estado: 'PENDIENTE',
        fechaInicio: dia(20),
        fechaFin: dia(20),
        anticipoConfirmado: null,
      }),
    ]);
    const aviso = (await comprobar({ fechaInicio: dia(19), fechaEntregaPrevista: dia(21) }))
      .body as Aviso;
    expect(aviso.hayConflicto).toBe(false);
    expect(aviso.tentativos.map((t) => t.solicitudId)).toEqual([solicitudId]);
  });

  it('solicitud aceptada sin pedido: tentativa propia; al convertirla solo sale el pedido (RF-19, RN-03)', async () => {
    const creada = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({ servicioId: ids.servicio, descripcion: 'Mural aceptado', fechaDeseada: dia(40) });
    expect(creada.status).toBe(201);
    const solicitudId = (creada.body as { id: string }).id;
    const rango = { desde: dia(40), hasta: dia(41) };
    const verMias = async () => mios((await verAgenda(rango)).body as Agenda);

    // ENVIADA (respondida con precio): sigue como «Solicitud pendiente».
    const respondida = await request(app)
      .patch(`/api/v1/admin/solicitudes/${solicitudId}/responder`)
      .set(auth(tokens.admin))
      .send({ precioFinal: '30.00' });
    expect(respondida.status).toBe(200);
    expect(await verMias()).toEqual([
      expect.objectContaining({
        estado: 'ENVIADA',
        motivoTentativo: 'Solicitud pendiente',
        codigoTentativo: 'SOLICITUD_PENDIENTE',
      }),
    ]);
    const cotizacionId = (await prisma.solicitud.findUniqueOrThrow({ where: { id: solicitudId } }))
      .cotizacionId as string;

    // ACEPTADA sin pedido: tentativa con su motivo propio (también en comprobar).
    const aceptada = await request(app)
      .patch(`/api/v1/cotizaciones/${cotizacionId}/aceptar`)
      .set(auth(tokens.cliente));
    expect(aceptada.status).toBe(200);
    expect(await verMias()).toEqual([
      expect.objectContaining({
        tipo: 'TENTATIVO',
        origen: 'SOLICITUD',
        estado: 'ACEPTADA',
        motivoTentativo: 'Aceptada, falta crear el pedido',
        codigoTentativo: 'ACEPTADA_SIN_PEDIDO',
        pedidoId: null,
        solicitudId,
        cotizacionId,
        fechaInicio: dia(40),
        fechaFin: dia(40),
      }),
    ]);
    const antes = (await comprobar({ fechaInicio: dia(40), fechaEntregaPrevista: dia(40) }))
      .body as Aviso;
    expect(antes.tentativos.filter((t) => t.solicitudId === solicitudId)).toHaveLength(1);
    expect(antes.tentativos.find((t) => t.solicitudId === solicitudId)?.motivoTentativo).toBe(
      'Aceptada, falta crear el pedido',
    );

    // Convertida en pedido: deja de salir como solicitud; solo el pedido (sin duplicar).
    const pedido = await request(app)
      .post('/api/v1/admin/pedidos')
      .set(auth(tokens.admin))
      .send({ cotizacionId, fechaInicio: dia(40), fechaEntregaPrevista: dia(41) });
    expect(pedido.status).toBe(201);
    const pedidoId = (pedido.body as Pedido).id;
    const agenda = (await verAgenda(rango)).body as Agenda;
    expect(mios(agenda)).toEqual([
      expect.objectContaining({
        origen: 'PEDIDO',
        pedidoId,
        solicitudId,
        codigoTentativo: 'PENDIENTE_ANTICIPO',
      }),
    ]);
    const deEsta = agenda.eventos.filter((e) => e.solicitudId === solicitudId);
    expect(deEsta).toHaveLength(1);
    expect(agenda.resumen.tentativos + agenda.resumen.confirmados).toBe(agenda.eventos.length);
    const despues = (await comprobar({ fechaInicio: dia(40), fechaEntregaPrevista: dia(40) }))
      .body as Aviso;
    expect(
      [...despues.confirmados, ...despues.tentativos].filter((t) => t.solicitudId === solicitudId),
    ).toEqual([expect.objectContaining({ origen: 'PEDIDO', pedidoId })]);
  });
});
