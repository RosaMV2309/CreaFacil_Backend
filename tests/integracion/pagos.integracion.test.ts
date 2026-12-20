/**
 * Pagos contra PostgreSQL (4.4–4.5, borrador DERCAS v1.1; RN-02, RN-05, RN-06 propuesta).
 * Usuarios del dominio `pagos.creafacil.test` y catálogo con el prefijo `[pag-int] `.
 * TODOS los datos bancarios son FICTICIOS (cuenta de prueba y cédula ficticia válida).
 */
import sharp from 'sharp';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createHash, createHmac } from 'node:crypto';

import { crearApp } from '../../src/app.js';
import {
  bloquearPedido,
  recalcularAgenda,
  sumasAbonos,
} from '../../src/modules/pagos/abonos.db.js';
import {
  MENSAJE_ABONOS_EN_REVISION,
  MENSAJE_COMPROBANTE_DUPLICADO,
  MENSAJE_PEDIDO_PAGADO,
  MENSAJE_REFERENCIA_DUPLICADA,
  mensajeTopeAbono,
} from '../../src/modules/pagos/calculo-pagos.js';
import {
  MENSAJE_PEDIDO_CANCELADO,
  MENSAJE_SIN_DATOS_CUENTA,
} from '../../src/modules/pagos/pagos.service.js';
import { hoyEnZona, sumarDias } from '../../src/modules/solicitudes/solicitudes.service.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { capturaTelefono, lisa } from '../imagenes-prueba.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const DOMINIO = '@pagos.creafacil.test';
const PASSWORD = 'Clave-Pagos-2026';
const PREFIJO = '[pag-int] ';
/** Datos bancarios FICTICIOS de prueba. */
const CUENTA = {
  tipoCuenta: 'AHORROS',
  numeroCuenta: '0000000000',
  titular: 'Titular Ficticio de Prueba',
  cedulaTitular: '1700000001',
};

interface CuerpoError {
  error: { codigo: string; mensaje: string; detalles?: { campo?: string; mensaje: string }[] };
}
interface Pago {
  id: string;
  tipo: string;
  metodo: string;
  monto: string;
  estado: string;
  referencia: string | null;
  motivoRechazo: string | null;
  tieneComprobante: boolean;
  registradoPor?: { id: string; nombre: string };
  revisadoPor?: { id: string; nombre: string } | null;
}
interface VistaPago {
  pedidoId: string;
  precioAcordado: string;
  porcentajeAnticipo: number;
  anticipo: string;
  saldo: string;
  estadoAnticipo: string;
  estadoSaldo: string;
  anticipoConfirmado: boolean;
  saldoPagado: boolean;
  totalPagado: string;
  ocupaAgenda: boolean;
  anticipoVenceEn: string | null;
  anticipoVencido: boolean;
  puedeSubirComprobante?: boolean;
  cuenta?: Record<string, string> | null;
  mensajeCuenta?: string | null;
  politicaDevolucion: string | null;
  pagosRegistrados: Pago[];
}
interface Resumen {
  anticipo: string;
  saldo: string;
  anticipoConfirmado: boolean;
  saldoPagado: boolean;
  totalPagado: string;
}
interface Pedido {
  id: string;
  estado: string;
  pagos: Resumen;
  ocupaAgenda: boolean;
  anticipoVencido: boolean;
  avisoPagos?: string[];
  historial: unknown[];
}
interface Enlace {
  url: string | null;
  caducaEn: string | null;
}

describe('pagos (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const env = envDeIntegracion();
  const almacenamiento = crearAlmacenamientoMemoria();
  const app = crearApp(env, { prisma, almacenamiento });
  const tokens = { admin: '', cliente: '', otro: '' };
  const ids = { admin: '', servicio: '' };
  const hoy = hoyEnZona(new Date());
  const secreto = createHash('sha256')
    .update(`creafacil:enlaces-privados:${env.JWT_SECRET}`)
    .digest('hex');
  let imagenes = 0;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  /** Imagen JPEG distinta cada vez (otro tamaño → otra huella SHA-256). */
  async function imagenNueva(): Promise<Buffer> {
    imagenes += 1;
    return lisa(40 + imagenes, 30)
      .jpeg()
      .toBuffer();
  }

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
    await prisma.configuracionPagos.deleteMany({});
    await prisma.servicio.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.material.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.categoria.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
  }

  /** Cotización aceptada con precio final → pedido (PENDIENTE). */
  async function pedidoNuevo(precioFinal: string, token = tokens.cliente): Promise<Pedido> {
    const creada = await request(app).post('/api/v1/cotizaciones').set(auth(token)).send({
      servicioId: ids.servicio,
      complejidad: 'BAJA',
      cantidad: 1,
      detallesDiseno: 'Piñata de prueba de pagos',
    });
    expect(creada.status).toBe(201);
    const id = (creada.body as { id: string }).id;
    const enviada = await request(app)
      .patch(`/api/v1/admin/cotizaciones/${id}/enviar`)
      .set(auth(tokens.admin))
      .send({ precioFinal });
    expect(enviada.status).toBe(200);
    const aceptada = await request(app)
      .patch(`/api/v1/cotizaciones/${id}/aceptar`)
      .set(auth(token));
    expect(aceptada.status).toBe(200);
    const res = await request(app)
      .post('/api/v1/admin/pedidos')
      .set(auth(tokens.admin))
      .send({
        cotizacionId: id,
        fechaInicio: sumarDias(hoy, 1),
        fechaEntregaPrevista: sumarDias(hoy, 3),
      });
    expect(res.status).toBe(201);
    return res.body as Pedido;
  }

  const guardarConfiguracion = (cuerpo: Record<string, unknown>, token = tokens.admin) =>
    request(app).put('/api/v1/admin/configuracion-pagos').set(auth(token)).send(cuerpo);

  const verPago = (pedidoId: string, token = tokens.cliente) =>
    request(app).get(`/api/v1/pedidos/${pedidoId}/pago`).set(auth(token));

  async function subir(
    pedidoId: string,
    referencia: string,
    imagen?: Buffer,
    token = tokens.cliente,
    fechaPago = hoy,
    monto?: string,
  ) {
    let peticion = request(app)
      .post(`/api/v1/pedidos/${pedidoId}/pagos`)
      .set(auth(token))
      .field('referencia', referencia)
      .field('fechaPago', fechaPago);
    if (monto !== undefined) {
      peticion = peticion.field('monto', monto);
    }
    if (imagen) {
      peticion = peticion.attach('comprobante', imagen, 'comprobante.jpg');
    }
    return peticion;
  }

  const efectivo = (pedidoId: string, cuerpo: Record<string, unknown>) =>
    request(app)
      .post(`/api/v1/admin/pedidos/${pedidoId}/pagos/efectivo`)
      .set(auth(tokens.admin))
      .send({ fechaPago: hoy, ...cuerpo });

  const cambiarEstado = (pedidoId: string, cuerpo: Record<string, unknown>) =>
    request(app)
      .patch(`/api/v1/admin/pedidos/${pedidoId}/estado`)
      .set(auth(tokens.admin))
      .send(cuerpo);

  async function hastaListo(pedidoId: string): Promise<void> {
    expect((await cambiarEstado(pedidoId, { estado: 'EN_PROCESO' })).status).toBe(200);
    expect((await cambiarEstado(pedidoId, { estado: 'LISTO' })).status).toBe(200);
  }

  const error = (res: { body: unknown }) => (res.body as CuerpoError).error;

  beforeAll(async () => {
    await borrarDatos();
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.createMany({
      data: [
        { nombre: 'Admin Pagos', email: `admin${DOMINIO}`, passwordHash, rol: 'ADMIN' },
        { nombre: 'Cliente Pagos', email: `cliente${DOMINIO}`, passwordHash },
        { nombre: 'Otro Pagos', email: `otro${DOMINIO}`, passwordHash },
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
    ids.servicio = (
      await prisma.servicio.create({
        data: {
          categoriaId: categoria.id,
          nombre: `${PREFIJO}Piñata`,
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

  describe('configuración de la cuenta', () => {
    it('sin configurar: valores por defecto y el cliente ve el aviso de WhatsApp', async () => {
      const res = await request(app)
        .get('/api/v1/admin/configuracion-pagos')
        .set(auth(tokens.admin));
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        configurada: false,
        banco: 'Banco Pichincha',
        tipoCuenta: null,
        numeroCuenta: null,
        titular: null,
        cedulaTitular: null,
        porcentajeAnticipo: 50,
        plazoAnticipoHoras: null,
        politicaDevolucion: null,
        actualizadaPor: null,
        actualizadaEn: null,
      });
      const pedido = await pedidoNuevo('19.88');
      const vista = (await verPago(pedido.id)).body as VistaPago;
      expect(vista).toMatchObject({
        anticipo: '9.94',
        saldo: '9.94',
        porcentajeAnticipo: 50,
        estadoAnticipo: 'PENDIENTE',
        puedeSubirComprobante: true,
        cuenta: null,
        mensajeCuenta: MENSAJE_SIN_DATOS_CUENTA,
      });
    });

    it.each([
      [{ ...CUENTA, cedulaTitular: '1700000002' }, 'cedulaTitular'],
      [{ ...CUENTA, cedulaTitular: '9900000001' }, 'cedulaTitular'],
      [{ ...CUENTA, numeroCuenta: '12AB34' }, 'numeroCuenta'],
      [{ ...CUENTA, numeroCuenta: '123' }, 'numeroCuenta'],
      [{ ...CUENTA, tipoCuenta: 'NOMINA' }, 'tipoCuenta'],
      [{ ...CUENTA, porcentajeAnticipo: 0 }, 'porcentajeAnticipo'],
      [{ ...CUENTA, porcentajeAnticipo: 101 }, 'porcentajeAnticipo'],
      [{ ...CUENTA, porcentajeAnticipo: 50.5 }, 'porcentajeAnticipo'],
      [{ ...CUENTA, plazoAnticipoHoras: 0 }, 'plazoAnticipoHoras'],
      [{ ...CUENTA, titular: 'A' }, 'titular'],
      [{ ...CUENTA, saldo: 1 }, 'saldo'],
      [{ tipoCuenta: 'AHORROS' }, 'numeroCuenta'],
    ])('PUT inválido → 400 en %j', async (cuerpo, campo) => {
      const res = await guardarConfiguracion(cuerpo);
      expect(res.status).toBe(400);
      expect(error(res).detalles?.map((d) => d.campo)).toContain(campo);
    });

    it('PUT completo guarda quién y cuándo; los clientes no pueden (403)', async () => {
      // Configuración sin autora conocida (p. ej. su cuenta se borró): actualizadaPor null.
      await prisma.configuracionPagos.create({ data: { id: 1, ...CUENTA, tipoCuenta: 'AHORROS' } });
      const previa = await request(app)
        .get('/api/v1/admin/configuracion-pagos')
        .set(auth(tokens.admin));
      expect(previa.body).toMatchObject({ configurada: true, actualizadaPor: null });
      expect((await guardarConfiguracion(CUENTA, tokens.cliente)).status).toBe(403);
      const res = await guardarConfiguracion({
        ...CUENTA,
        plazoAnticipoHoras: 48,
        politicaDevolucion: 'Política ficticia de prueba.',
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        configurada: true,
        banco: 'Banco Pichincha',
        ...CUENTA,
        porcentajeAnticipo: 50,
        plazoAnticipoHoras: 48,
        politicaDevolucion: 'Política ficticia de prueba.',
        actualizadaPor: { id: ids.admin, nombre: 'Admin Pagos' },
      });
      // Reemplazo completo: lo que no se envía vuelve a su valor por defecto.
      const otra = await guardarConfiguracion({ ...CUENTA, banco: '  Banco   Pichincha ' });
      expect(otra.body).toMatchObject({
        banco: 'Banco Pichincha',
        plazoAnticipoHoras: null,
        politicaDevolucion: null,
      });
      await expect(prisma.configuracionPagos.count()).resolves.toBe(1);
    });
  });

  describe('montos exactos y anticipo fijado (RN-02)', () => {
    it('10.31 × 50 % = 5.16 y saldo 5.15; el cliente ve la cuenta mientras deba algo', async () => {
      const pedido = await pedidoNuevo('10.31');
      expect(pedido.pagos).toMatchObject({ anticipo: '5.16', saldo: '5.15', totalPagado: '0.00' });
      const vista = (await verPago(pedido.id)).body as VistaPago;
      expect(vista.cuenta).toEqual({ banco: 'Banco Pichincha', ...CUENTA });
      expect(vista.mensajeCuenta).toBeNull();
    });

    it('cambiar el porcentaje NO altera los pedidos existentes; los nuevos usan el nuevo', async () => {
      const antes = await pedidoNuevo('20.00');
      expect((await guardarConfiguracion({ ...CUENTA, porcentajeAnticipo: 30 })).status).toBe(200);
      const vista = (await verPago(antes.id)).body as VistaPago;
      expect(vista).toMatchObject({ porcentajeAnticipo: 50, anticipo: '10.00', saldo: '10.00' });
      const despues = await pedidoNuevo('20.00');
      expect(despues.pagos).toMatchObject({ anticipo: '6.00', saldo: '14.00' });
      expect((await guardarConfiguracion(CUENTA)).status).toBe(200);
    });

    it('pedido anterior a los pagos (sin anticipo fijado): se fija con el primer pago', async () => {
      const pedido = await pedidoNuevo('12.00');
      await prisma.pedido.update({
        where: { id: pedido.id },
        data: { montoAnticipo: null, porcentajeAnticipo: null },
      });
      const res = await efectivo(pedido.id, { tipo: 'ANTICIPO', monto: '6.00' });
      expect(res.status).toBe(201);
      await expect(
        prisma.pedido.findUniqueOrThrow({
          where: { id: pedido.id },
          select: { montoAnticipo: true, porcentajeAnticipo: true },
        }),
      ).resolves.toMatchObject({ porcentajeAnticipo: 50 });
    });
  });

  describe('anticipo por transferencia con comprobante', () => {
    it('una captura larga de teléfono (1080×2400) se guarda entera para que se pueda leer', async () => {
      const pedido = await pedidoNuevo('12.00');
      const antes = new Set(almacenamiento.archivos.keys());
      expect((await subir(pedido.id, 'CAPTURA01', await capturaTelefono(1080, 2400))).status).toBe(
        201,
      );
      const nuevas = [...almacenamiento.archivos.keys()].filter((clave) => !antes.has(clave));
      expect(nuevas).toHaveLength(1);
      const guardado = almacenamiento.archivos.get(nuevas[0] ?? '');
      expect(guardado).toBeDefined();
      const meta = await sharp(guardado).metadata();
      expect([meta.width, meta.height]).toEqual([1080, 2400]);
      expect(meta.exif).toBeUndefined();
    });

    it('validaciones, RN-05 y roles', async () => {
      const pedido = await pedidoNuevo('15.00');
      const imagen = await imagenNueva();
      const sinArchivo = await subir(pedido.id, 'REF-0001');
      expect(sinArchivo.status).toBe(400);
      expect(error(sinArchivo).detalles?.[0]?.campo).toBe('comprobante');
      const noImagen = await subir(pedido.id, 'REF-0001', Buffer.from('no soy una imagen'));
      expect(noImagen.status).toBe(400);
      expect(error(noImagen).detalles?.[0]?.campo).toBe('comprobante');
      const futura = await subir(pedido.id, 'REF-0001', imagen, tokens.cliente, sumarDias(hoy, 1));
      expect(futura.status).toBe(400);
      expect(error(futura).detalles?.[0]?.campo).toBe('fechaPago');
      const antigua = await subir(
        pedido.id,
        'REF-0001',
        imagen,
        tokens.cliente,
        sumarDias(hoy, -400),
      );
      expect(antigua.status).toBe(400);
      expect((await subir(pedido.id, 'R!', imagen)).status).toBe(400);
      const dosArchivos = await request(app)
        .post(`/api/v1/pedidos/${pedido.id}/pagos`)
        .set(auth(tokens.cliente))
        .field('referencia', 'REF0001')
        .field('fechaPago', hoy)
        .attach('comprobante', imagen, 'a.jpg')
        .attach('comprobante', imagen, 'b.jpg');
      expect(dosArchivos.status).toBe(400);
      // RN-05: otro cliente → 404; la admin en la ruta del cliente → 403; sin token → 401.
      expect((await subir(pedido.id, 'REF0001', imagen, tokens.otro)).status).toBe(404);
      expect((await verPago(pedido.id, tokens.otro)).status).toBe(404);
      expect((await subir(pedido.id, 'REF0001', imagen, tokens.admin)).status).toBe(403);
      expect((await request(app).get(`/api/v1/pedidos/${pedido.id}/pago`)).status).toBe(401);
      await expect(prisma.pago.count({ where: { pedidoId: pedido.id } })).resolves.toBe(0);
    });

    it('abonos del cliente: sin monto, el mínimo; tope de lo que falta; varios en revisión', async () => {
      const pedido = await pedidoNuevo('19.88');
      const res = await subir(pedido.id, ' ab-12 34 ', await imagenNueva());
      expect(res.status).toBe(201);
      const vista = res.body as VistaPago;
      expect(vista).toMatchObject({
        estadoAnticipo: 'EN_REVISION',
        anticipoConfirmado: false,
        // Aún falta pagar 9.94 (el resto): puede subir otro abono.
        puedeSubirComprobante: true,
        ocupaAgenda: false,
        minimo: '9.94',
        totalEnRevision: '9.94',
        maximoPermitido: '9.94',
      });
      expect(vista.pagosRegistrados).toEqual([
        expect.objectContaining({
          tipo: 'ABONO',
          metodo: 'TRANSFERENCIA',
          monto: '9.94',
          estado: 'PENDIENTE_REVISION',
          referencia: 'AB1234',
          tieneComprobante: true,
          fechaPago: hoy,
        }),
      ]);
      // El cliente no ve quién registró ni comentarios internos.
      expect(vista.pagosRegistrados[0]).not.toHaveProperty('registradoPor');
      // Más de lo que falta → 400 en «monto».
      const demasiado = await subir(
        pedido.id,
        'OTRA9999',
        await imagenNueva(),
        tokens.cliente,
        hoy,
        '9.95',
      );
      expect(demasiado.status).toBe(400);
      expect(error(demasiado).detalles?.[0]).toMatchObject({
        campo: 'monto',
        mensaje: mensajeTopeAbono('9.94'),
      });
      // El resto, exacto: segundo abono en revisión.
      const segundo = await subir(
        pedido.id,
        'OTRA9999',
        await imagenNueva(),
        tokens.cliente,
        hoy,
        '9.94',
      );
      expect(segundo.status).toBe(201);
      expect(segundo.body).toMatchObject({ puedeSubirComprobante: false, maximoPermitido: '0.00' });
      // Los abonos en revisión ya cubren todo: ni el cliente ni la admin pueden registrar más.
      const tercero = await subir(pedido.id, 'TERCERA9', await imagenNueva());
      expect(tercero.status).toBe(409);
      expect(error(tercero).mensaje).toBe(MENSAJE_ABONOS_EN_REVISION);
      const enRevision = await efectivo(pedido.id, { monto: '0.01' });
      expect(enRevision.status).toBe(409);
      expect(error(enRevision).mensaje).toBe(MENSAJE_ABONOS_EN_REVISION);
    });

    it('duplicados: misma referencia normalizada o mismo archivo → 409 (también en otro pedido)', async () => {
      const uno = await pedidoNuevo('8.00');
      const dos = await pedidoNuevo('8.00');
      const imagen = await imagenNueva();
      expect((await subir(uno.id, 'dup-ref-77', imagen)).status).toBe(201);
      const porReferencia = await subir(dos.id, 'DUP REF 77', await imagenNueva());
      expect(porReferencia.status).toBe(409);
      expect(error(porReferencia).mensaje).toBe(MENSAJE_REFERENCIA_DUPLICADA);
      const porArchivo = await subir(dos.id, 'OTRAREF77', imagen);
      expect(porArchivo.status).toBe(409);
      expect(error(porArchivo).mensaje).toBe(MENSAJE_COMPROBANTE_DUPLICADO);
      // El archivo rechazado no se queda guardado.
      await expect(prisma.pago.count({ where: { pedidoId: dos.id } })).resolves.toBe(0);
    });

    it('duplicados SIMULTÁNEOS: solo uno gana y no quedan archivos huérfanos', async () => {
      const uno = await pedidoNuevo('9.00');
      const dos = await pedidoNuevo('9.00');
      const archivosAntes = almacenamiento.archivos.size;
      const resultados = await Promise.all([
        subir(uno.id, 'CARRERA01', await imagenNueva()),
        subir(dos.id, 'carrera-01', await imagenNueva()),
      ]);
      expect(resultados.map((r) => r.status).sort()).toEqual([201, 409]);
      const perdedor = resultados.find((r) => r.status === 409);
      expect(perdedor && error(perdedor).mensaje).toBe(MENSAJE_REFERENCIA_DUPLICADA);
      expect(almacenamiento.archivos.size).toBe(archivosAntes + 1);

      // Mismo pedido a la vez: dos abonos de 6.00 sobre un precio de 9.00. El pedido se bloquea
      // y el segundo ve al primero: uno gana y el otro recibe 409 con lo que queda (3.00).
      const tres = await pedidoNuevo('9.00');
      const archivosTres = almacenamiento.archivos.size;
      const mismos = await Promise.all([
        subir(tres.id, 'MISMOPED1', await imagenNueva(), tokens.cliente, hoy, '6.00'),
        subir(tres.id, 'MISMOPED2', await imagenNueva(), tokens.cliente, hoy, '6.00'),
      ]);
      expect(mismos.map((r) => r.status).sort()).toEqual([201, 409]);
      const sinCaber = mismos.find((r) => r.status === 409);
      expect(sinCaber && error(sinCaber).mensaje).toBe(mensajeTopeAbono('3.00'));
      await expect(prisma.pago.count({ where: { pedidoId: tres.id } })).resolves.toBe(1);
      expect(almacenamiento.archivos.size).toBe(archivosTres + 1);

      // También con la administradora: dos efectivos simultáneos de 6.00 nunca superan el precio.
      const cuatro = await pedidoNuevo('9.00');
      const efectivos = await Promise.all([
        efectivo(cuatro.id, { monto: '6.00' }),
        efectivo(cuatro.id, { monto: '6.00' }),
      ]);
      expect(efectivos.map((r) => r.status).sort()).toEqual([201, 409]);
      const suma = await prisma.pago.aggregate({
        where: { pedidoId: cuatro.id, estado: { not: 'RECHAZADO' } },
        _sum: { monto: true },
      });
      expect(suma._sum.monto?.toFixed(2)).toBe('6.00');
    });
  });

  describe('privacidad del comprobante', () => {
    it('solo el cliente dueño y la admin obtienen un enlace temporal; sin él no hay acceso', async () => {
      const pedido = await pedidoNuevo('14.00');
      const subido = (await subir(pedido.id, 'PRIV0001', await imagenNueva())).body as VistaPago;
      const pagoId = subido.pagosRegistrados[0]?.id ?? '';

      const enlace = await request(app)
        .get(`/api/v1/pedidos/${pedido.id}/pagos/${pagoId}/comprobante`)
        .set(auth(tokens.cliente));
      expect(enlace.status).toBe(200);
      expect(enlace.headers['cache-control']).toBe('no-store');
      const { url, caducaEn } = enlace.body as Enlace;
      expect(Date.parse(caducaEn ?? '')).toBeGreaterThan(Date.now());
      const direccion = new URL(url ?? '');
      expect(direccion.pathname).toBe(`/api/v1/archivos/comprobantes/${pagoId}`);
      // El enlace funciona SIN token (la firma es la protección) y es privado.
      const archivo = await request(app).get(`${direccion.pathname}${direccion.search}`);
      expect(archivo.status).toBe(200);
      expect(archivo.headers['content-type']).toBe('image/jpeg');
      expect(archivo.headers['cache-control']).toMatch(/^private, max-age=\d+$/);

      // Otro cliente: ni el enlace (404). Sin token: 401. Firma alterada o caducada: 403.
      expect(
        (
          await request(app)
            .get(`/api/v1/pedidos/${pedido.id}/pagos/${pagoId}/comprobante`)
            .set(auth(tokens.otro))
        ).status,
      ).toBe(404);
      expect(
        (await request(app).get(`/api/v1/pedidos/${pedido.id}/pagos/${pagoId}/comprobante`)).status,
      ).toBe(401);
      const firma = direccion.searchParams.get('firma') ?? '';
      const alterada = `${firma.slice(0, -1)}${firma.endsWith('A') ? 'B' : 'A'}`;
      const caduca = direccion.searchParams.get('caduca') ?? '';
      expect(
        (await request(app).get(`${direccion.pathname}?caduca=${caduca}&firma=${alterada}`)).status,
      ).toBe(403);
      const firmar = (ambito: string, id: string, momento: number) =>
        createHmac('sha256', secreto)
          .update(`creafacil:${ambito}:${id}:${String(momento)}`)
          .digest('base64url');
      const pasado = Math.floor(Date.now() / 1000) - 10;
      expect(
        (
          await request(app).get(
            `${direccion.pathname}?caduca=${String(pasado)}&firma=${firmar('comprobante-pago', pagoId, pasado)}`,
          )
        ).status,
      ).toBe(403);
      // Una firma de OTRO ámbito (imagen de solicitud) no sirve para un comprobante.
      const futuro = Math.floor(Date.now() / 1000) + 60;
      expect(
        (
          await request(app).get(
            `${direccion.pathname}?caduca=${String(futuro)}&firma=${firmar('imagen-solicitud', pagoId, futuro)}`,
          )
        ).status,
      ).toBe(403);
      // Bien firmado pero de un pago inexistente → 404; mal formado → 400.
      const inexistente = '3f2a6c1e-8b4d-4e5f-9a7b-1c2d3e4f5a6b';
      expect(
        (
          await request(app).get(
            `/api/v1/archivos/comprobantes/${inexistente}?caduca=${String(futuro)}&firma=${firmar('comprobante-pago', inexistente, futuro)}`,
          )
        ).status,
      ).toBe(404);
      expect((await request(app).get(`${direccion.pathname}?caduca=x&firma=y`)).status).toBe(400);

      // La administradora también obtiene su enlace.
      const admin = await request(app)
        .get(`/api/v1/admin/pagos/${pagoId}/comprobante`)
        .set(auth(tokens.admin));
      expect(admin.status).toBe(200);
      const delAdmin = new URL((admin.body as Enlace).url ?? '');
      expect((await request(app).get(`${delAdmin.pathname}${delAdmin.search}`)).status).toBe(200);
    });

    it('un pago en efectivo no tiene comprobante (404)', async () => {
      const pedido = await pedidoNuevo('6.00');
      const vista = (await efectivo(pedido.id, { tipo: 'ANTICIPO', monto: '3.00' }))
        .body as VistaPago;
      const pagoId = vista.pagosRegistrados[0]?.id ?? '';
      const res = await request(app)
        .get(`/api/v1/admin/pagos/${pagoId}/comprobante`)
        .set(auth(tokens.admin));
      expect(res.status).toBe(404);
      const delCliente = await request(app)
        .get(`/api/v1/pedidos/${pedido.id}/pagos/3f2a6c1e-8b4d-4e5f-9a7b-1c2d3e4f5a6b/comprobante`)
        .set(auth(tokens.cliente));
      expect(delCliente.status).toBe(404);
    });
  });

  describe('verificación de la administradora', () => {
    it('bandeja, rechazo con motivo (libera referencia y archivo) y confirmación (RN-06)', async () => {
      const pedido = await pedidoNuevo('11.00');
      const imagen = await imagenNueva();
      const subido = (await subir(pedido.id, 'VERIF001', imagen)).body as VistaPago;
      const pagoId = subido.pagosRegistrados[0]?.id ?? '';

      const bandeja = await request(app)
        .get('/api/v1/admin/pagos?estado=PENDIENTE_REVISION&tipo=ABONO&porPagina=100')
        .set(auth(tokens.admin));
      expect(bandeja.status).toBe(200);
      const fila = (bandeja.body as { datos: (Pago & Record<string, unknown>)[] }).datos.find(
        (p) => p.id === pagoId,
      );
      expect(fila).toMatchObject({
        monto: '5.50',
        estado: 'PENDIENTE_REVISION',
        pedido: { id: pedido.id, estado: 'PENDIENTE', precioAcordado: '11.00' },
        cliente: { email: `cliente${DOMINIO}` },
        registradoPor: { nombre: 'Cliente Pagos' },
        revisadoPor: null,
      });
      expect(
        (await request(app).get('/api/v1/admin/pagos?estado=OTRO').set(auth(tokens.admin))).status,
      ).toBe(400);
      expect((await request(app).get('/api/v1/admin/pagos').set(auth(tokens.admin))).status).toBe(
        200,
      );

      const rechazar = (motivo: unknown) =>
        request(app)
          .patch(`/api/v1/admin/pagos/${pagoId}/rechazar`)
          .set(auth(tokens.admin))
          .send({ motivo });
      expect((await rechazar('no')).status).toBe(400);
      const rechazado = await rechazar('La referencia no aparece en el banco.');
      expect(rechazado.status).toBe(200);
      expect(rechazado.body).toMatchObject({
        estado: 'RECHAZADO',
        motivoRechazo: 'La referencia no aparece en el banco.',
        revisadoPor: { id: ids.admin },
      });
      expect((await rechazar('Otra vez rechazado')).status).toBe(409);
      const confirmarRechazado = await request(app)
        .patch(`/api/v1/admin/pagos/${pagoId}/confirmar`)
        .set(auth(tokens.admin));
      expect(confirmarRechazado.status).toBe(409);
      expect(error(confirmarRechazado).mensaje).toMatch(/Este pago está rechazado\.$/);

      // El cliente ve el motivo y puede volver a enviar (la referencia y el archivo se liberan).
      const vista = (await verPago(pedido.id)).body as VistaPago;
      expect(vista).toMatchObject({ estadoAnticipo: 'PENDIENTE', puedeSubirComprobante: true });
      expect(vista.pagosRegistrados[0]?.motivoRechazo).toBe(
        'La referencia no aparece en el banco.',
      );
      const reenvio = (await subir(pedido.id, 'VERIF001', imagen)).body as VistaPago;
      const nuevoId = reenvio.pagosRegistrados[1]?.id ?? '';

      const confirmado = await request(app)
        .patch(`/api/v1/admin/pagos/${nuevoId}/confirmar`)
        .set(auth(tokens.admin))
        .send({});
      expect(confirmado.status).toBe(200);
      expect(confirmado.body).toMatchObject({
        estado: 'CONFIRMADO',
        revisadoPor: { id: ids.admin },
      });
      expect(
        (
          await request(app)
            .patch(`/api/v1/admin/pagos/${nuevoId}/confirmar`)
            .set(auth(tokens.admin))
            .send({ extra: 1 })
        ).status,
      ).toBe(400);
      expect(
        (
          await request(app)
            .patch(`/api/v1/admin/pagos/${nuevoId}/confirmar`)
            .set(auth(tokens.admin))
        ).status,
      ).toBe(409);

      // RN-06: el pedido ocupa la agenda; se ve en las vistas del pedido (cliente y admin).
      const delCliente = (
        await request(app).get(`/api/v1/pedidos/${pedido.id}`).set(auth(tokens.cliente))
      ).body as Pedido;
      expect(delCliente).toMatchObject({
        ocupaAgenda: true,
        pagos: { anticipo: '5.50', anticipoConfirmado: true, totalPagado: '5.50' },
      });
      const lista = (
        await request(app).get('/api/v1/admin/pedidos?porPagina=100').set(auth(tokens.admin))
      ).body as { datos: Pedido[] };
      expect(lista.datos.find((p) => p.id === pedido.id)).toMatchObject({ ocupaAgenda: true });
      const deCliente = (
        await request(app).get('/api/v1/pedidos?porPagina=100').set(auth(tokens.cliente))
      ).body as { datos: Pedido[] };
      expect(deCliente.datos.find((p) => p.id === pedido.id)?.pagos.anticipoConfirmado).toBe(true);
      // Con el mínimo confirmado el cliente puede abonar el resto (sin monto: todo lo que falta).
      const resto = await subir(pedido.id, 'VERIF002', await imagenNueva());
      expect(resto.status).toBe(201);
      expect((resto.body as VistaPago).pagosRegistrados.at(-1)?.monto).toBe('5.50');

      const admin = await request(app)
        .get(`/api/v1/admin/pedidos/${pedido.id}/pago`)
        .set(auth(tokens.admin));
      expect(admin.status).toBe(200);
      expect((admin.body as VistaPago).pagosRegistrados.map((p) => p.estado)).toEqual([
        'RECHAZADO',
        'CONFIRMADO',
        'PENDIENTE_REVISION',
      ]);
    });

    it('abono parcial: no entra en la agenda hasta sumar el mínimo; un rechazo lo recalcula todo', async () => {
      const pedido = await pedidoNuevo('20.00');
      const ver = async () => (await verPago(pedido.id)).body as VistaPago;
      const idDe = (vista: VistaPago) => vista.pagosRegistrados.at(-1)?.id ?? '';
      const confirmar = (id: string) =>
        request(app).patch(`/api/v1/admin/pagos/${id}/confirmar`).set(auth(tokens.admin));
      const rechazar = (id: string) =>
        request(app)
          .patch(`/api/v1/admin/pagos/${id}/rechazar`)
          .set(auth(tokens.admin))
          .send({ motivo: 'No aparece en el banco.' });

      // Parcial de 4.00 confirmado: el mínimo es 10.00 → sigue tentativo.
      const parcial = (
        await subir(pedido.id, 'PARC0001', await imagenNueva(), tokens.cliente, hoy, '4.00')
      ).body as VistaPago;
      expect((await confirmar(idDe(parcial))).status).toBe(200);
      expect(await ver()).toMatchObject({
        ocupaAgenda: false,
        anticipoConfirmado: false,
        totalPagado: '4.00',
        faltaParaMinimo: '6.00',
        saldoPendiente: '16.00',
        maximoPermitido: '16.00',
      });

      // Otro de 7.00 en revisión: reduce el máximo, no el saldo; al RECHAZARLO se recalcula.
      const segundo = (
        await subir(pedido.id, 'PARC0002', await imagenNueva(), tokens.cliente, hoy, '7.00')
      ).body as VistaPago;
      expect(segundo).toMatchObject({ maximoPermitido: '9.00', totalEnRevision: '7.00' });
      expect((await rechazar(idDe(segundo))).status).toBe(200);
      expect(await ver()).toMatchObject({
        ocupaAgenda: false,
        totalEnRevision: '0.00',
        saldoPendiente: '16.00',
        maximoPermitido: '16.00',
        estadoAnticipo: 'PENDIENTE',
      });

      // Más del mínimo: 12.00 confirmado (4 + 12 = 16 ≥ 10) → entra en la agenda; saldo 4.00.
      const grande = (
        await subir(pedido.id, 'PARC0003', await imagenNueva(), tokens.cliente, hoy, '12.00')
      ).body as VistaPago;
      const confirmado = await confirmar(idDe(grande));
      expect(confirmado.status).toBe(200);
      expect(confirmado.body).toHaveProperty('avisoAgenda');
      expect(await ver()).toMatchObject({
        ocupaAgenda: true,
        anticipoConfirmado: true,
        totalPagado: '16.00',
        saldoPendiente: '4.00',
        maximoPermitido: '4.00',
      });
      await expect(
        prisma.pedido.findUnique({
          where: { id: pedido.id },
          select: { anticipoConfirmadoEn: true },
        }),
      ).resolves.not.toMatchObject({ anticipoConfirmadoEn: null });
    });

    it('dos confirmaciones SIMULTÁNEAS: una gana y la otra recibe 409', async () => {
      const pedido = await pedidoNuevo('3.00');
      const subido = (await subir(pedido.id, 'DOBLECONF1', await imagenNueva())).body as VistaPago;
      const pagoId = subido.pagosRegistrados[0]?.id ?? '';
      const confirmar = () =>
        request(app).patch(`/api/v1/admin/pagos/${pagoId}/confirmar`).set(auth(tokens.admin));
      const resultados = await Promise.all([confirmar(), confirmar()]);
      expect(resultados.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(((await verPago(pedido.id)).body as VistaPago).ocupaAgenda).toBe(true);
    });

    it('404 con ids inexistentes', async () => {
      const id = '3f2a6c1e-8b4d-4e5f-9a7b-1c2d3e4f5a6b';
      for (const ruta of [`pagos/${id}/confirmar`, `pagos/${id}/rechazar`]) {
        const res = await request(app)
          .patch(`/api/v1/admin/${ruta}`)
          .set(auth(tokens.admin))
          .send(ruta.endsWith('rechazar') ? { motivo: 'Motivo válido' } : {});
        expect(res.status).toBe(404);
      }
      expect(
        (await request(app).get(`/api/v1/admin/pedidos/${id}/pago`).set(auth(tokens.admin))).status,
      ).toBe(404);
      expect((await efectivo(id, { tipo: 'SALDO', monto: '1.00' })).status).toBe(404);
    });
  });

  describe('efectivo y transferencia registrados por la administradora', () => {
    it('abonos en efectivo y transferencia: parcial, tope, más del mínimo y total; confirmados directo', async () => {
      const pedido = await pedidoNuevo('10.31');
      // Parcial (menos del mínimo de 5.16): se registra, pero el pedido no entra en la agenda.
      const parcial = await efectivo(pedido.id, {
        monto: '2.00',
        comentario: 'Recibido en el local',
      });
      expect(parcial.status).toBe(201);
      expect(parcial.body).toMatchObject({
        anticipoConfirmado: false,
        ocupaAgenda: false,
        totalPagado: '2.00',
        saldoPendiente: '8.31',
      });
      expect((parcial.body as VistaPago).pagosRegistrados[0]).toMatchObject({
        tipo: 'ABONO',
        metodo: 'EFECTIVO',
        estado: 'CONFIRMADO',
        referencia: null,
        tieneComprobante: false,
        comentario: 'Recibido en el local',
        registradoPor: { id: ids.admin },
      });
      // Más de lo que falta → 400 con el máximo.
      const mal = await efectivo(pedido.id, { monto: '8.32' });
      expect(mal.status).toBe(400);
      expect(error(mal).detalles?.[0]).toMatchObject({
        campo: 'monto',
        mensaje: mensajeTopeAbono('8.31'),
      });
      // Más del mínimo: 5.00 (2 + 5 = 7 ≥ 5.16) → entra en la agenda.
      const ok = await efectivo(pedido.id, { tipo: 'ANTICIPO', monto: 5 });
      expect(ok.status).toBe(201);
      expect(ok.body).toMatchObject({
        anticipoConfirmado: true,
        ocupaAgenda: true,
        saldoPendiente: '3.31',
      });
      // Transferencia de la admin con una referencia ya usada → 409; con una nueva → 201 (total).
      await subir((await pedidoNuevo('4.00')).id, 'YAUSADA01', await imagenNueva());
      const transferencia = (referencia: string) =>
        request(app)
          .post(`/api/v1/admin/pedidos/${pedido.id}/pagos/transferencia`)
          .set(auth(tokens.admin))
          .send({ monto: '3.31', fechaPago: hoy, referencia });
      expect(error(await transferencia('ya-usada-01')).mensaje).toBe(MENSAJE_REFERENCIA_DUPLICADA);
      expect((await transferencia('SALDO0001')).status).toBe(201);
      const otraVez = await efectivo(pedido.id, { monto: '0.01' });
      expect(error(otraVez).mensaje).toBe(MENSAJE_PEDIDO_PAGADO);
      // Todo pagado: el cliente ya no ve los datos de la cuenta.
      const vista = (await verPago(pedido.id)).body as VistaPago;
      expect(vista).toMatchObject({
        anticipoConfirmado: true,
        saldoPagado: true,
        totalPagado: '10.31',
        cuenta: null,
        mensajeCuenta: null,
      });
      expect(
        (
          await request(app)
            .post(`/api/v1/admin/pedidos/${pedido.id}/pagos/transferencia`)
            .set(auth(tokens.admin))
            .send({ tipo: 'SALDO', monto: '5.15', fechaPago: hoy })
        ).status,
      ).toBe(400);
    });

    it('pedido cancelado: no se registran pagos (409) y no se muestra la cuenta', async () => {
      const pedido = await pedidoNuevo('7.00');
      expect((await cambiarEstado(pedido.id, { estado: 'CANCELADO' })).status).toBe(200);
      expect(error(await subir(pedido.id, 'CANCEL01', await imagenNueva())).mensaje).toBe(
        MENSAJE_PEDIDO_CANCELADO,
      );
      expect(error(await efectivo(pedido.id, { tipo: 'ANTICIPO', monto: '3.50' })).mensaje).toBe(
        MENSAJE_PEDIDO_CANCELADO,
      );
      expect((await verPago(pedido.id)).body).toMatchObject({
        cuenta: null,
        mensajeCuenta: null,
        puedeSubirComprobante: false,
      });
    });
  });

  describe('pago final al entregar (misma transacción)', () => {
    it('ENTREGADO con pagoSaldo crea el último abono CONFIRMADO por todo lo que falta', async () => {
      const pedido = await pedidoNuevo('19.88');
      await efectivo(pedido.id, { tipo: 'ANTICIPO', monto: '9.94' });
      await hastaListo(pedido.id);
      const res = await cambiarEstado(pedido.id, {
        estado: 'ENTREGADO',
        comentario: 'Entregado y pagado',
        pagoSaldo: { metodo: 'TRANSFERENCIA', fechaPago: hoy, referencia: 'final 0001' },
      });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        estado: 'ENTREGADO',
        avisoPagos: [],
        pagos: { saldoPagado: true, totalPagado: '19.88' },
      });
      const pago = await prisma.pago.findFirstOrThrow({
        where: { pedidoId: pedido.id, metodo: 'TRANSFERENCIA' },
      });
      expect(pago.tipo).toBe('ABONO');
      expect(pago).toMatchObject({
        estado: 'CONFIRMADO',
        metodo: 'TRANSFERENCIA',
        referencia: 'FINAL0001',
        comentario: 'Entregado y pagado',
        registradoPorId: ids.admin,
      });
      expect(pago.monto.toFixed(2)).toBe('9.94');
    });

    it('pedido anterior a los pagos: el saldo al entregar fija también su anticipo', async () => {
      const pedido = await pedidoNuevo('12.00');
      await hastaListo(pedido.id);
      await prisma.pedido.update({
        where: { id: pedido.id },
        data: { montoAnticipo: null, porcentajeAnticipo: null },
      });
      const antes = (
        await request(app).get(`/api/v1/admin/pedidos/${pedido.id}`).set(auth(tokens.admin))
      ).body as Pedido;
      expect(antes.pagos).toMatchObject({ anticipo: '6.00', saldo: '6.00' });
      const res = await cambiarEstado(pedido.id, {
        estado: 'ENTREGADO',
        pagoSaldo: { metodo: 'EFECTIVO', fechaPago: hoy },
      });
      expect(res.status).toBe(200);
      const guardado = await prisma.pedido.findUniqueOrThrow({
        where: { id: pedido.id },
        select: { montoAnticipo: true, porcentajeAnticipo: true },
      });
      expect([guardado.montoAnticipo?.toFixed(2), guardado.porcentajeAnticipo]).toEqual([
        '6.00',
        50,
      ]);
    });

    it('dos entregas SIMULTÁNEAS con la misma referencia: una gana; la otra no cambia nada', async () => {
      const uno = await pedidoNuevo('6.00');
      const dos = await pedidoNuevo('6.00');
      await hastaListo(uno.id);
      await hastaListo(dos.id);
      const pagoSaldo = { metodo: 'TRANSFERENCIA', fechaPago: hoy, referencia: 'SIMULT0001' };
      const resultados = await Promise.all([
        cambiarEstado(uno.id, { estado: 'ENTREGADO', pagoSaldo }),
        cambiarEstado(dos.id, { estado: 'ENTREGADO', pagoSaldo }),
      ]);
      expect(resultados.map((r) => r.status).sort()).toEqual([200, 409]);
      const perdedor = resultados[0].status === 409 ? uno.id : dos.id;
      await expect(
        prisma.pedido.findUniqueOrThrow({ where: { id: perdedor }, select: { estado: true } }),
      ).resolves.toEqual({ estado: 'LISTO' });
      await expect(prisma.pago.count({ where: { pedidoId: perdedor } })).resolves.toBe(0);
    });

    it('si el pago final falla, el pedido NO cambia de estado (409 y sin historial nuevo)', async () => {
      const pedido = await pedidoNuevo('8.00');
      await hastaListo(pedido.id);
      await subir((await pedidoNuevo('5.00')).id, 'REPETIDA77', await imagenNueva());
      const res = await cambiarEstado(pedido.id, {
        estado: 'ENTREGADO',
        pagoSaldo: { metodo: 'TRANSFERENCIA', fechaPago: hoy, referencia: 'REPETIDA77' },
      });
      expect(res.status).toBe(409);
      expect(error(res).mensaje).toBe(MENSAJE_REFERENCIA_DUPLICADA);
      const actual = (
        await request(app).get(`/api/v1/admin/pedidos/${pedido.id}`).set(auth(tokens.admin))
      ).body as Pedido;
      expect(actual.estado).toBe('LISTO');
      expect(actual.historial).toHaveLength(3);
    });

    it('validaciones del pagoSaldo y ENTREGADO sin pago: no bloquea y avisa', async () => {
      const pedido = await pedidoNuevo('9.00');
      await hastaListo(pedido.id);
      for (const cuerpo of [
        { estado: 'CANCELADO', pagoSaldo: { metodo: 'EFECTIVO', fechaPago: hoy } },
        { estado: 'ENTREGADO', pagoSaldo: { metodo: 'TRANSFERENCIA', fechaPago: hoy } },
        {
          estado: 'ENTREGADO',
          pagoSaldo: { metodo: 'EFECTIVO', fechaPago: hoy, referencia: 'X1234' },
        },
        { estado: 'ENTREGADO', pagoSaldo: { metodo: 'CHEQUE', fechaPago: hoy } },
        { estado: 'ENTREGADO', pagoSaldo: { metodo: 'EFECTIVO', fechaPago: hoy, monto: '4.50' } },
      ]) {
        expect((await cambiarEstado(pedido.id, cuerpo)).status).toBe(400);
      }
      const entregado = await cambiarEstado(pedido.id, { estado: 'ENTREGADO' });
      expect(entregado.status).toBe(200);
      expect((entregado.body as Pedido).avisoPagos).toEqual([
        'No se alcanzó el mínimo de $ 4.50: hay $ 0.00 confirmados.',
        'Queda un saldo pendiente de $ 9.00: regístralo cuando lo recibas.',
      ]);
      // El saldo se puede registrar después, en efectivo (también por partes).
      expect((await efectivo(pedido.id, { monto: '4.50' })).status).toBe(201);
    });
  });

  describe('abonos en la base de datos (casos límite)', () => {
    it('pedido inexistente, mínimo sin fijar y agenda marcada de más se recalculan bien', async () => {
      const inexistente = '3f2a6c1e-8b4d-4e5f-9a7b-1c2d3e4f5a6c';
      await prisma.$transaction(async (tx) => {
        await expect(bloquearPedido(tx, inexistente)).resolves.toBe(false);
        await expect(sumasAbonos(tx, inexistente)).resolves.toBeNull();
        await expect(recalcularAgenda(tx, inexistente, new Date())).resolves.toBeUndefined();
      });
      // Sin mínimo fijado (pedido anterior a los pagos): no se toca la agenda.
      const sinMinimo = await pedidoNuevo('6.00');
      await prisma.pedido.update({
        where: { id: sinMinimo.id },
        data: { montoAnticipo: null, porcentajeAnticipo: null },
      });
      await prisma.$transaction((tx) => recalcularAgenda(tx, sinMinimo.id, new Date()));
      // Marcado como en agenda sin abonos confirmados (dato antiguo): se desmarca al recalcular.
      const deMas = await pedidoNuevo('6.00');
      await prisma.pedido.update({
        where: { id: deMas.id },
        data: { anticipoConfirmadoEn: new Date() },
      });
      await prisma.$transaction((tx) => recalcularAgenda(tx, deMas.id, new Date()));
      await expect(
        prisma.pedido.findUniqueOrThrow({
          where: { id: deMas.id },
          select: { anticipoConfirmadoEn: true },
        }),
      ).resolves.toEqual({ anticipoConfirmadoEn: null });
      await expect(
        prisma.pedido.findUniqueOrThrow({
          where: { id: sinMinimo.id },
          select: { anticipoConfirmadoEn: true },
        }),
      ).resolves.toEqual({ anticipoConfirmadoEn: null });
    });
  });

  describe('plazo del anticipo (solo aviso)', () => {
    it('anticipoVencido cuando pasa el plazo sin anticipo confirmado; no cancela', async () => {
      expect((await guardarConfiguracion({ ...CUENTA, plazoAnticipoHoras: 1 })).status).toBe(200);
      const pedido = await pedidoNuevo('5.00');
      expect(pedido.anticipoVencido).toBe(false);
      await prisma.pedido.update({
        where: { id: pedido.id },
        data: { createdAt: new Date(Date.now() - 2 * 3_600_000) },
      });
      const vista = (await verPago(pedido.id)).body as VistaPago;
      expect(vista).toMatchObject({ anticipoVencido: true, plazoAnticipoHoras: 1 });
      const detalle = (
        await request(app).get(`/api/v1/pedidos/${pedido.id}`).set(auth(tokens.cliente))
      ).body as Pedido;
      expect(detalle).toMatchObject({ estado: 'PENDIENTE', anticipoVencido: true });
      // Con el anticipo confirmado deja de estar vencido.
      await efectivo(pedido.id, { tipo: 'ANTICIPO', monto: '2.50' });
      expect(((await verPago(pedido.id)).body as VistaPago).anticipoVencido).toBe(false);
      expect((await guardarConfiguracion(CUENTA)).status).toBe(200);
    });
  });
});
