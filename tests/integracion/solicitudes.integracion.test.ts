/**
 * Solicitudes contra PostgreSQL (4.1: RF-10, RF-11, RF-14, RF-21, RN-01, RN-05).
 * Usuarios del dominio `solicitudes.creafacil.test` y catálogo con el prefijo `[solic-int] `.
 * Las imágenes van a un almacenamiento EN MEMORIA (con archivos privados `privado:<clave>`).
 */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createHash, createHmac } from 'node:crypto';

import { crearApp } from '../../src/app.js';
import type { Env } from '../../src/config/env.js';
import { MENSAJE_NO_COTIZABLE } from '../../src/modules/cotizaciones/cotizaciones.service.js';
import { crearSolicitudesRepository } from '../../src/modules/solicitudes/solicitudes.repository.js';
import { MENSAJE_COMPLEJIDAD_PARA_COTIZAR } from '../../src/modules/solicitudes/solicitudes.schemas.js';
import {
  hoyEnZona,
  MENSAJE_YA_TIENE_COTIZACION,
  sumarDias,
} from '../../src/modules/solicitudes/solicitudes.service.js';
import { ErrorAlmacenamientoExterno } from '../../src/shared/almacenamiento/almacenamiento.js';
import { generarHashPassword } from '../../src/shared/security/password.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { lisa } from '../imagenes-prueba.js';
import { crearPrismaDePrueba, envDeIntegracion } from './base-datos.js';

const DOMINIO = '@solicitudes.creafacil.test';
const PASSWORD = 'Clave-Solicitudes-2026';
const PREFIJO = '[solic-int] ';

interface CuerpoError {
  error: { codigo: string; mensaje: string; detalles?: { campo: string; mensaje: string }[] };
}
interface Imagen {
  id: string;
  orden: number;
  url: string;
  caducaEn: string;
}
interface Cotizacion {
  id: string;
  estado: string;
  esEstimada: boolean;
  valorEstimado: string;
  precioFinal: string | null;
  [clave: string]: unknown;
}
interface Solicitud {
  id: string;
  estado: string;
  fechaDeseada: string;
  descripcion: string;
  totalImagenes: number;
  origenCotizacion: string | null;
  servicio: { id: string; nombre: string } | null;
  cotizacion: Cotizacion | null;
  imagenes: Imagen[];
  cliente?: { email: string; telefono: string | null };
}
interface Pagina<T> {
  datos: T[];
  paginacion: { pagina: number; porPagina: number; total: number; totalPaginas: number };
}

describe('solicitudes (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const env = envDeIntegracion();
  const almacenamiento = crearAlmacenamientoMemoria();
  const app = crearApp(env, { prisma, almacenamiento });
  const tokens = { admin: '', cliente: '', otro: '' };
  const ids = { cotizable: '', whatsapp: '', inactivo: '' };
  let jpeg: Buffer;
  let png: Buffer;

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const manana = () => sumarDias(hoyEnZona(new Date()), 1);
  const enDias = (dias: number) => sumarDias(hoyEnZona(new Date()), dias);

  async function iniciarSesion(email: string): Promise<string> {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD });
    expect(res.status).toBe(200);
    return (res.body as { token: string }).token;
  }

  async function borrarDatos(): Promise<void> {
    const where = { cliente: { email: { endsWith: DOMINIO } } };
    await prisma.solicitud.deleteMany({ where });
    await prisma.cotizacion.deleteMany({ where });
    await prisma.servicio.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.material.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.categoria.deleteMany({ where: { nombre: { startsWith: PREFIJO } } });
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
  }

  /** POST multipart con los campos de texto y las imágenes indicadas. */
  function enviarMultipart(
    campos: Record<string, string | string[]>,
    imagenes: Buffer[] = [],
    token = tokens.cliente,
    aplicacion = app,
  ) {
    let peticion = request(aplicacion).post('/api/v1/solicitudes').set(auth(token));
    for (const [campo, valor] of Object.entries(campos)) {
      for (const uno of Array.isArray(valor) ? valor : [valor]) {
        peticion = peticion.field(campo, uno);
      }
    }
    imagenes.forEach((imagen, i) => {
      peticion = peticion.attach('imagenes', imagen, `referencia-${String(i)}.jpg`);
    });
    return peticion;
  }

  beforeAll(async () => {
    await borrarDatos();
    jpeg = await lisa(1600, 900).jpeg().toBuffer();
    png = await lisa(200, 100).png().toBuffer();
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.createMany({
      data: [
        { nombre: 'Admin Solic', email: `admin${DOMINIO}`, passwordHash, rol: 'ADMIN' },
        {
          nombre: 'Cliente Solic',
          email: `cliente${DOMINIO}`,
          passwordHash,
          telefono: '0991234567',
        },
        { nombre: 'Otro Solic', email: `otro${DOMINIO}`, passwordHash },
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
    const categoria = await prisma.categoria.create({ data: { nombre: `${PREFIJO}Categoría` } });
    const material = await prisma.material.create({
      data: { nombre: `${PREFIJO}Cartulina`, unidad: 'pliego', precioUnitario: '0.75' },
    });
    const crear = (nombre: string, horas: string | null, activo = true) =>
      prisma.servicio.create({
        data: {
          nombre: `${PREFIJO}${nombre}`,
          categoriaId: categoria.id,
          activo,
          horasManoObraReferencia: horas,
          materialesHabituales: { create: [{ materialId: material.id, cantidadReferencial: '2' }] },
        },
      });
    ids.cotizable = (await crear('Piñata', '3.00')).id;
    ids.whatsapp = (await crear('Mural (WhatsApp)', null)).id;
    ids.inactivo = (await crear('Inactivo', '1.00', false)).id;
  });

  beforeEach(() => {
    almacenamiento.archivos.clear();
  });

  afterAll(async () => {
    await borrarDatos();
    await prisma.$disconnect();
  });

  it('crea una solicitud SIN cotización (servicio por WhatsApp) en JSON, sin imágenes (RF-10)', async () => {
    const res = await request(app).post('/api/v1/solicitudes').set(auth(tokens.cliente)).send({
      servicioId: ids.whatsapp,
      descripcion: '  Mural de selva para la habitación de un niño  ',
      fechaDeseada: manana(),
    });
    expect(res.status).toBe(201);
    const cuerpo = res.body as Solicitud;
    expect(cuerpo).toMatchObject({
      estado: 'PENDIENTE',
      descripcion: 'Mural de selva para la habitación de un niño',
      fechaDeseada: manana(),
      totalImagenes: 0,
      imagenes: [],
      cotizacion: null,
      origenCotizacion: null,
      servicio: { id: ids.whatsapp, nombre: `${PREFIJO}Mural (WhatsApp)` },
    });
  });

  it('crea en multipart la solicitud con cotización y 2 imágenes privadas, todo en una transacción', async () => {
    const calculo = await request(app).post('/api/v1/cotizaciones/calcular').send({
      servicioId: ids.cotizable,
      complejidad: 'ALTA',
      cantidad: 2,
    });
    expect(calculo.status).toBe(200);
    const res = await enviarMultipart(
      {
        servicioId: ids.cotizable,
        descripcion: 'Piñata de unicornio para cumpleaños',
        fechaDeseada: enDias(10),
        complejidad: 'ALTA',
        cantidad: '2',
        anchoCm: '60',
        altoCm: '',
      },
      [jpeg, png],
    );
    expect(res.status).toBe(201);
    const cuerpo = res.body as Solicitud;
    expect(cuerpo.estado).toBe('PENDIENTE');
    expect(cuerpo.origenCotizacion).toBe('CALCULADA');
    expect(cuerpo.cotizacion).toMatchObject({
      estado: 'PENDIENTE',
      esEstimada: true,
      valorEstimado: (calculo.body as { valorEstimado: string }).valorEstimado,
      cantidad: 2,
      anchoCm: '60.00',
      altoCm: null,
      detallesDiseno: 'Piñata de unicornio para cumpleaños',
    });
    // Vista CLIENTE: sin desglose.
    expect(cuerpo.cotizacion).not.toHaveProperty('desglose');
    expect(cuerpo.imagenes).toHaveLength(2);
    expect(cuerpo.imagenes.map((i) => i.orden)).toEqual([0, 1]);
    // Archivos PRIVADOS, procesados (JPEG, ≤ 1280 px) y nunca con URL pública.
    const claves = [...almacenamiento.archivos.keys()];
    expect(claves).toHaveLength(2);
    expect(claves.every((clave) => clave.startsWith('privado:'))).toBe(true);
    const enBd = await prisma.imagenSolicitud.findMany({ where: { solicitudId: cuerpo.id } });
    expect(enBd.map((i) => i.url).sort()).toEqual([...claves].sort());

    // Enlace temporal: se descarga sin cabeceras de sesión.
    const url = new URL(cuerpo.imagenes[0]?.url ?? '');
    expect(url.pathname).toBe(`/api/v1/archivos/solicitudes/${cuerpo.imagenes[0]?.id ?? ''}`);
    expect(Date.parse(cuerpo.imagenes[0]?.caducaEn ?? '')).toBeGreaterThan(Date.now());
    const descarga = await request(app).get(`${url.pathname}${url.search}`);
    expect(descarga.status).toBe(200);
    expect(descarga.headers['content-type']).toBe('image/jpeg');
    expect(descarga.headers['cache-control']).toMatch(/^private, max-age=\d+$/);
    expect(descarga.headers['cross-origin-resource-policy']).toBe('cross-origin');
    // La segunda (PNG sin transparencia) también se convierte a JPEG.
    expect(claves.every((clave) => clave.endsWith('.jpg'))).toBe(true);

    // Firma alterada o de otra imagen → 403; enlace mal formado → 400.
    const firma = url.searchParams.get('firma') ?? '';
    const alterada = `${firma.slice(0, -1)}${firma.endsWith('A') ? 'B' : 'A'}`;
    const otra = cuerpo.imagenes[1]?.id ?? '';
    for (const ruta of [
      `${url.pathname}?caduca=${url.searchParams.get('caduca') ?? ''}&firma=${alterada}`,
      `/api/v1/archivos/solicitudes/${otra}${url.search}`,
      `${url.pathname}?caduca=${String(Number(url.searchParams.get('caduca')) + 60)}&firma=${firma}`,
    ]) {
      const res403 = await request(app).get(ruta);
      expect(res403.status).toBe(403);
      expect((res403.body as CuerpoError).error.codigo).toBe('PROHIBIDO');
    }
    expect((await request(app).get(url.pathname)).status).toBe(400);
  });

  it('un enlace bien firmado de una imagen inexistente → 404', async () => {
    const secreto = createHash('sha256')
      .update(`creafacil:enlaces-privados:${env.JWT_SECRET}`)
      .digest('hex');
    const id = '00000000-0000-4000-8000-000000000123';
    const caduca = Math.floor(Date.now() / 1000) + 60;
    const firma = createHmac('sha256', secreto)
      .update(`creafacil:imagen-solicitud:${id}:${String(caduca)}`)
      .digest('base64url');
    const res = await request(app).get(
      `/api/v1/archivos/solicitudes/${id}?caduca=${String(caduca)}&firma=${firma}`,
    );
    expect(res.status).toBe(404);
  });

  it('validación: fecha, descripción, complejidad, campos desconocidos e imágenes', async () => {
    const base = {
      servicioId: ids.cotizable,
      descripcion: 'Una piñata grande',
      fechaDeseada: manana(),
    };
    const casos: [Record<string, unknown>, string][] = [
      [{ ...base, fechaDeseada: hoyEnZona(new Date()) }, 'fechaDeseada'],
      [{ ...base, fechaDeseada: '2027-02-30' }, 'fechaDeseada'],
      [{ ...base, fechaDeseada: enDias(800) }, 'fechaDeseada'],
      [{ ...base, fechaDeseada: undefined }, 'fechaDeseada'],
      [{ ...base, descripcion: 'corta' }, 'descripcion'],
      [{ ...base, cantidad: 2 }, 'complejidad'],
      [{ ...base, complejidad: 'ENORME' }, 'complejidad'],
      [{ ...base, complejidad: 'BAJA', cantidad: 0 }, 'cantidad'],
      [{ ...base, rol: 'ADMIN' }, 'rol'],
      [{ ...base, servicioId: 'no-es-uuid' }, 'servicioId'],
    ];
    for (const [cuerpo, campo] of casos) {
      const res = await request(app)
        .post('/api/v1/solicitudes')
        .set(auth(tokens.cliente))
        .send(cuerpo);
      expect(res.status, campo).toBe(400);
      const error = (res.body as CuerpoError).error;
      expect(error.codigo).toBe('VALIDACION');
      expect(error.detalles?.map((d) => d.campo)).toContain(campo);
    }
    const sinComplejidad = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({ ...base, materialIds: ['00000000-0000-4000-8000-000000000001'] });
    expect((sinComplejidad.body as CuerpoError).error.detalles?.[0]?.mensaje).toBe(
      MENSAJE_COMPLEJIDAD_PARA_COTIZAR,
    );

    // Contenido que no es una imagen → 400 en imagenes.<n>, sin guardar nada.
    const antes = await prisma.solicitud.count();
    const falsa = await enviarMultipart({ ...base, fechaDeseada: manana() }, [
      jpeg,
      Buffer.from('esto no es una imagen'),
    ]);
    expect(falsa.status).toBe(400);
    expect((falsa.body as CuerpoError).error.detalles?.[0]?.campo).toBe('imagenes.1');
    // Demasiadas imágenes (máximo 5) → 400 en «imagenes».
    const muchas = await enviarMultipart(
      base,
      Array.from({ length: 6 }, () => png),
    );
    expect(muchas.status).toBe(400);
    expect((muchas.body as CuerpoError).error.detalles?.[0]?.campo).toBe('imagenes');
    // Archivo en otro campo → 400.
    const otroCampo = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .field('servicioId', ids.cotizable)
      .attach('foto', png, 'x.png');
    expect(otroCampo.status).toBe(400);
    expect(await prisma.solicitud.count()).toBe(antes);
    expect(almacenamiento.archivos.size).toBe(0);
  });

  it('servicio inexistente o inactivo → 404; no cotizable con datos de cotización → 422', async () => {
    for (const servicioId of [ids.inactivo, '00000000-0000-4000-8000-000000000999']) {
      for (const extra of [{}, { complejidad: 'BAJA' }]) {
        const res = await request(app)
          .post('/api/v1/solicitudes')
          .set(auth(tokens.cliente))
          .send({
            servicioId,
            descripcion: 'Un trabajo cualquiera',
            fechaDeseada: manana(),
            ...extra,
          });
        expect(res.status).toBe(404);
      }
    }
    const res = await request(app).post('/api/v1/solicitudes').set(auth(tokens.cliente)).send({
      servicioId: ids.whatsapp,
      descripcion: 'Mural de selva grande',
      fechaDeseada: manana(),
      complejidad: 'MEDIA',
    });
    expect(res.status).toBe(422);
    expect((res.body as CuerpoError).error).toEqual({
      codigo: 'NO_COTIZABLE',
      mensaje: MENSAJE_NO_COTIZABLE,
    });
  });

  it('413 si una imagen supera FOTO_MAX_MB', async () => {
    const appPequena = crearApp({ ...env, FOTO_MAX_MB: 1 } satisfies Env, {
      prisma,
      almacenamiento,
    });
    const res = await enviarMultipart(
      { servicioId: ids.whatsapp, descripcion: 'Mural con foto grande', fechaDeseada: manana() },
      [Buffer.concat([jpeg, Buffer.alloc(1024 * 1024 + 10)])],
      tokens.cliente,
      appPequena,
    );
    expect(res.status).toBe(413);
    expect((res.body as CuerpoError).error.codigo).toBe('ARCHIVO_DEMASIADO_GRANDE');
  });

  it('atomicidad: si falla el almacenamiento o la BD no queda nada a medias', async () => {
    const memoria = crearAlmacenamientoMemoria();
    let guardados = 0;
    const fallaEnLaSegunda = {
      ...memoria,
      guardar: (archivo: Parameters<typeof memoria.guardar>[0]) => {
        guardados += 1;
        return guardados === 2
          ? Promise.reject(new ErrorAlmacenamientoExterno('No se pudo subir el archivo.'))
          : memoria.guardar(archivo);
      },
    };
    const appFalla = crearApp(env, { prisma, almacenamiento: fallaEnLaSegunda });
    const antes = { s: await prisma.solicitud.count(), c: await prisma.cotizacion.count() };
    const res = await enviarMultipart(
      {
        servicioId: ids.cotizable,
        descripcion: 'Piñata con dos referencias',
        fechaDeseada: manana(),
        complejidad: 'BAJA',
      },
      [jpeg, jpeg],
      tokens.cliente,
      appFalla,
    );
    expect(res.status).toBe(502);
    expect(memoria.archivos.size).toBe(0);
    expect(await prisma.solicitud.count()).toBe(antes.s);
    expect(await prisma.cotizacion.count()).toBe(antes.c);

    // Fallo de la BD (cliente borrado tras emitir su token) → se borran los archivos guardados.
    const passwordHash = await generarHashPassword(PASSWORD);
    await prisma.usuario.create({
      data: { nombre: 'Efímero', email: `efimero${DOMINIO}`, passwordHash },
    });
    const efimero = await iniciarSesion(`efimero${DOMINIO}`);
    await prisma.usuario.delete({ where: { email: `efimero${DOMINIO}` } });
    const resBd = await enviarMultipart(
      { servicioId: ids.whatsapp, descripcion: 'Mural con referencia', fechaDeseada: manana() },
      [jpeg],
      efimero,
    );
    expect(resBd.status).toBeGreaterThanOrEqual(400);
    expect(almacenamiento.archivos.size).toBe(0);
    expect(await prisma.solicitud.count()).toBe(antes.s);
  });

  it('RN-05: el cliente solo ve las suyas; 401 sin token; 403 por rol', async () => {
    const propia = await request(app).post('/api/v1/solicitudes').set(auth(tokens.cliente)).send({
      servicioId: ids.whatsapp,
      descripcion: 'Mural para la sala',
      fechaDeseada: manana(),
    });
    const id = (propia.body as Solicitud).id;
    const ajena = await request(app).get(`/api/v1/solicitudes/${id}`).set(auth(tokens.otro));
    expect(ajena.status).toBe(404);
    const listaOtro = await request(app).get('/api/v1/solicitudes').set(auth(tokens.otro));
    expect((listaOtro.body as Pagina<Solicitud>).datos.some((s) => s.id === id)).toBe(false);
    const listaMia = await request(app)
      .get('/api/v1/solicitudes?porPagina=1')
      .set(auth(tokens.cliente));
    expect(listaMia.status).toBe(200);
    expect((listaMia.body as Pagina<Solicitud>).paginacion.porPagina).toBe(1);
    expect((listaMia.body as Pagina<Solicitud>).datos[0]).not.toHaveProperty('imagenes');

    expect((await request(app).get('/api/v1/solicitudes')).status).toBe(401);
    expect((await request(app).get(`/api/v1/solicitudes/${id}`)).status).toBe(401);
    expect((await request(app).post('/api/v1/solicitudes').send({})).status).toBe(401);
    expect((await request(app).get('/api/v1/admin/solicitudes')).status).toBe(401);
    expect(
      (await request(app).get('/api/v1/admin/solicitudes').set(auth(tokens.cliente))).status,
    ).toBe(403);
    expect(
      (await request(app).get(`/api/v1/admin/solicitudes/${id}`).set(auth(tokens.cliente))).status,
    ).toBe(403);
    expect((await request(app).get('/api/v1/solicitudes').set(auth(tokens.admin))).status).toBe(
      403,
    );
    expect(
      (
        await request(app)
          .post('/api/v1/solicitudes')
          .set(auth(tokens.admin))
          .send({ servicioId: ids.whatsapp, descripcion: 'x'.repeat(20), fechaDeseada: manana() })
      ).status,
    ).toBe(403);
  });

  it('la administradora lista todas con filtro y ve el detalle con desglose e imágenes (RF-21)', async () => {
    const creada = await enviarMultipart(
      {
        servicioId: ids.cotizable,
        descripcion: 'Piñata número 5 dorada',
        fechaDeseada: enDias(5),
        complejidad: 'MEDIA',
      },
      [jpeg],
    );
    const id = (creada.body as Solicitud).id;
    const lista = await request(app)
      .get('/api/v1/admin/solicitudes?estado=PENDIENTE&porPagina=100')
      .set(auth(tokens.admin));
    expect(lista.status).toBe(200);
    const pagina = lista.body as Pagina<Solicitud>;
    expect(pagina.datos.every((s) => s.estado === 'PENDIENTE')).toBe(true);
    const fila = pagina.datos.find((s) => s.id === id);
    expect(fila).toMatchObject({
      cliente: { email: `cliente${DOMINIO}`, telefono: '0991234567' },
      totalImagenes: 1,
      cotizacion: { estado: 'PENDIENTE', esEstimada: true },
    });
    const detalle = await request(app)
      .get(`/api/v1/admin/solicitudes/${id}`)
      .set(auth(tokens.admin));
    expect(detalle.status).toBe(200);
    const cuerpo = detalle.body as Solicitud;
    expect(cuerpo.cotizacion).toHaveProperty('desglose');
    expect(cuerpo.imagenes).toHaveLength(1);
    const url = new URL(cuerpo.imagenes[0]?.url ?? '');
    expect((await request(app).get(`${url.pathname}${url.search}`)).status).toBe(200);

    expect(
      (await request(app).get('/api/v1/admin/solicitudes?estado=OTRO').set(auth(tokens.admin)))
        .status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .get('/api/v1/admin/solicitudes/00000000-0000-4000-8000-000000000999')
          .set(auth(tokens.admin))
      ).status,
    ).toBe(404);
  });

  it('el estado de la solicitud sigue al de su cotización (enviar, aceptar, rechazar)', async () => {
    const crear = async () => {
      const res = await request(app)
        .post('/api/v1/solicitudes')
        .set(auth(tokens.cliente))
        .send({
          servicioId: ids.cotizable,
          descripcion: 'Piñata de dinosaurio',
          fechaDeseada: enDias(3),
          complejidad: 'BAJA',
        });
      return res.body as Solicitud;
    };
    const estadoDe = async (id: string) =>
      (
        (await request(app).get(`/api/v1/solicitudes/${id}`).set(auth(tokens.cliente)))
          .body as Solicitud
      ).estado;

    for (const [accion, final] of [
      ['aceptar', 'ACEPTADA'],
      ['rechazar', 'RECHAZADA'],
    ] as const) {
      const solicitud = await crear();
      const cotizacionId = solicitud.cotizacion?.id ?? '';
      const enviada = await request(app)
        .patch(`/api/v1/admin/cotizaciones/${cotizacionId}/enviar`)
        .set(auth(tokens.admin))
        .send({ precioFinal: '25.00' });
      expect(enviada.status).toBe(200);
      expect(await estadoDe(solicitud.id)).toBe('ENVIADA');
      const respuesta = await request(app)
        .patch(`/api/v1/cotizaciones/${cotizacionId}/${accion}`)
        .set(auth(tokens.cliente));
      expect(respuesta.status).toBe(200);
      expect(await estadoDe(solicitud.id)).toBe(final);
    }

    // Una transición inválida (aceptar una pendiente) no toca la solicitud.
    const pendiente = await crear();
    const res = await request(app)
      .patch(`/api/v1/cotizaciones/${pendiente.cotizacion?.id ?? ''}/aceptar`)
      .set(auth(tokens.cliente));
    expect(res.status).toBe(409);
    expect(await estadoDe(pendiente.id)).toBe('PENDIENTE');
  });

  it('la administradora responde con precio una solicitud SIN cotización (RF-11, RN-01)', async () => {
    const creada = await request(app).post('/api/v1/solicitudes').set(auth(tokens.cliente)).send({
      servicioId: ids.whatsapp,
      descripcion: 'Mural del mar en la pared',
      fechaDeseada: manana(),
    });
    const id = (creada.body as Solicitud).id;

    const invalida = await request(app)
      .patch(`/api/v1/admin/solicitudes/${id}/responder`)
      .set(auth(tokens.admin))
      .send({});
    expect(invalida.status).toBe(400);

    const res = await request(app)
      .patch(`/api/v1/admin/solicitudes/${id}/responder`)
      .set(auth(tokens.admin))
      .send({ precioFinal: '120.50', observacionesAdmin: 'Incluye pintura y barniz.' });
    expect(res.status).toBe(200);
    const cuerpo = res.body as Solicitud;
    expect(cuerpo.estado).toBe('ENVIADA');
    expect(cuerpo.origenCotizacion).toBe('MANUAL');
    expect(cuerpo.cotizacion).toMatchObject({
      estado: 'ENVIADA',
      esEstimada: false,
      precioFinal: '120.50',
      valorEstimado: '120.50',
      complejidad: 'MEDIA',
      observacionesAdmin: 'Incluye pintura y barniz.',
      detallesDiseno: 'Mural del mar en la pared',
    });

    // Responder dos veces, o una solicitud con cotización → 409.
    const otra = await request(app)
      .patch(`/api/v1/admin/solicitudes/${id}/responder`)
      .set(auth(tokens.admin))
      .send({ precioFinal: '99.00' });
    expect(otra.status).toBe(409);
    expect((otra.body as CuerpoError).error.mensaje).toBe(MENSAJE_YA_TIENE_COTIZACION);
    expect(
      (
        await request(app)
          .patch('/api/v1/admin/solicitudes/00000000-0000-4000-8000-000000000999/responder')
          .set(auth(tokens.admin))
          .send({ precioFinal: '10' })
      ).status,
    ).toBe(404);

    // El cliente la ve en sus cotizaciones y la acepta con el endpoint de la 3.2.
    const cotizacionId = cuerpo.cotizacion?.id ?? '';
    const vista = await request(app)
      .get(`/api/v1/cotizaciones/${cotizacionId}`)
      .set(auth(tokens.cliente));
    expect(vista.status).toBe(200);
    const aceptada = await request(app)
      .patch(`/api/v1/cotizaciones/${cotizacionId}/aceptar`)
      .set(auth(tokens.cliente));
    expect(aceptada.status).toBe(200);
    const final = await request(app).get(`/api/v1/solicitudes/${id}`).set(auth(tokens.cliente));
    expect((final.body as Solicitud).estado).toBe('ACEPTADA');
    expect((final.body as Solicitud).cotizacion?.estado).toBe('ACEPTADA');
  });

  it('repositorio: responder es atómico ante carreras y errores de la BD', async () => {
    const repositorio = crearSolicitudesRepository(prisma);
    const creada = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({ servicioId: ids.whatsapp, descripcion: 12345, fechaDeseada: manana() });
    expect((creada.body as CuerpoError).error.detalles?.[0]?.mensaje).toBe(
      'La descripción del trabajo debe ser un texto',
    );
    const valida = await request(app)
      .post('/api/v1/solicitudes')
      .set(auth(tokens.cliente))
      .send({ servicioId: ids.whatsapp, descripcion: 'Mural de flores', fechaDeseada: manana() });
    const id = (valida.body as Solicitud).id;
    // Sin cotización, el detalle de la administradora la muestra como null.
    const detalle = await request(app)
      .get(`/api/v1/admin/solicitudes/${id}`)
      .set(auth(tokens.admin));
    expect((detalle.body as Solicitud).cotizacion).toBeNull();

    const cliente = await prisma.usuario.findUniqueOrThrow({
      where: { email: `cliente${DOMINIO}` },
    });
    const vigente = await prisma.configuracionPrecios.findFirstOrThrow({
      where: { vigenteHasta: null },
    });
    const manual = {
      clienteId: cliente.id,
      servicioId: ids.whatsapp,
      configuracionPreciosId: vigente.id,
      detallesDiseno: 'Mural de flores',
      complejidad: 'BAJA' as const,
      precioFinal: '30.00',
      observacionesAdmin: null,
      enviadaEn: new Date(),
    };
    const cotizacionesAntes = await prisma.cotizacion.count();
    // Otra petición ya la dejó ENVIADA: no se guarda nada y devuelve false.
    await prisma.solicitud.update({ where: { id }, data: { estado: 'ENVIADA' } });
    await expect(repositorio.responderConPrecio(id, manual)).resolves.toBe(false);
    expect(await prisma.cotizacion.count()).toBe(cotizacionesAntes);
    // Un error de la BD (tarifa inexistente) se propaga.
    await prisma.solicitud.update({ where: { id }, data: { estado: 'PENDIENTE' } });
    await expect(
      repositorio.responderConPrecio(id, {
        ...manual,
        configuracionPreciosId: '00000000-0000-4000-8000-000000000999',
      }),
    ).rejects.toThrow();
    expect(await prisma.cotizacion.count()).toBe(cotizacionesAntes);
  });

  it('POST /cotizaciones sigue igual y no crea solicitudes (compatibilidad 3.2)', async () => {
    const antes = await prisma.solicitud.count();
    const res = await request(app).post('/api/v1/cotizaciones').set(auth(tokens.cliente)).send({
      servicioId: ids.cotizable,
      complejidad: 'MEDIA',
      cantidad: 1,
      detallesDiseno: 'Piñata clásica de estrella',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ estado: 'PENDIENTE', esEstimada: true });
    expect(await prisma.solicitud.count()).toBe(antes);
  });
});
