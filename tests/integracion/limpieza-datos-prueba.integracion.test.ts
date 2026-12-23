/**
 * Limpieza de los datos de prueba de newman contra PostgreSQL (RNF-07, RNF-08).
 * Crea en la BD de pruebas una mezcla de cuentas (clientes de newman, antiguos, otros clientes,
 * administradoras e incluso una ADMIN con el dominio de newman) y comprueba que solo se borran
 * los clientes de prueba con sus datos relacionados. Los datos auxiliares de este archivo usan el
 * dominio `limpieza.creafacil.test` y se borran al empezar y al terminar.
 */
import { afterAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';

import {
  DOMINIO_NEWMAN,
  ejecutarCli,
  ErrorLimpieza,
  limpiarDatosPrueba,
} from '../../scripts/limpieza-datos-prueba.js';
import { limpiarConfiguracionPagosDePrueba } from '../../scripts/limpieza-configuracion-pagos.js';
import { crearClientePrisma } from '../../src/shared/database/prisma.js';
import { crearAlmacenamientoMemoria } from '../helpers.js';
import { crearPrismaDePrueba } from './base-datos.js';

const HASH = 'x'.repeat(60);
const NOMBRE_CATEGORIA = 'Categoría de la prueba de limpieza';
/** Catálogo de newman (prefijo reservado) y un material ajeno que nunca se debe borrar. */
const CATEGORIA_NEWMAN = '[newman] Categoría de la prueba de limpieza';
const MATERIAL_NEWMAN = '[newman] Material de la prueba de limpieza';
const MATERIAL_INTACTO = 'Material intacto de la prueba de limpieza';
const NOMBRES_CATALOGO = [NOMBRE_CATEGORIA, CATEGORIA_NEWMAN, MATERIAL_NEWMAN, MATERIAL_INTACTO];

/** Cuentas que la limpieza NUNCA debe borrar. */
const INTACTAS = [
  { email: 'admin@limpieza.creafacil.test', rol: 'ADMIN' },
  // Una ADMIN con el dominio de newman: el rol manda, nunca se borra.
  { email: 'admin@newman.creafacil.test', rol: 'ADMIN' },
  { email: 'maria@limpieza.creafacil.test', rol: 'CLIENTE' },
  { email: 'cliente+1@limpieza.creafacil.test', rol: 'CLIENTE' },
  { email: 'otro+1@creafacil.test', rol: 'CLIENTE' },
  { email: 'x@sub.newman.creafacil.test', rol: 'CLIENTE' },
] as const;
const NEWMAN = ['cliente+1@newman.creafacil.test', 'cliente+2@newman.creafacil.test'];
const ANTIGUO = 'cliente+1700000000000@creafacil.test';
const TODOS = [...INTACTAS.map((u) => u.email), ...NEWMAN, ANTIGUO];
/** Comprobantes privados (4.4) de los pedidos de cada cliente. */
const COMPROBANTES: Record<string, string> = {
  newman: 'privado:8b1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b.jpg',
  maria: 'privado:9c1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b.jpg',
};

describe('limpieza de los datos de prueba de newman (integración)', () => {
  const prisma = crearPrismaDePrueba();
  const ids = new Map<string, string>();

  function id(email: string): string {
    const valor = ids.get(email);
    if (valor === undefined) {
      throw new Error(`Usuario no creado: ${email}`);
    }
    return valor;
  }

  async function borrarDatosDelArchivo(): Promise<void> {
    const where = { cliente: { email: { in: TODOS } } };
    await prisma.pago.deleteMany({ where: { pedido: where } });
    await prisma.historialEstadoPedido.deleteMany({
      where: { OR: [{ pedido: where }, { usuario: { email: { in: TODOS } } }] },
    });
    await prisma.pedido.deleteMany({ where });
    await prisma.solicitud.deleteMany({ where });
    await prisma.cotizacion.deleteMany({ where });
    await prisma.usuario.deleteMany({ where: { email: { in: TODOS } } });
    await prisma.servicio.deleteMany({
      where: { categoria: { nombre: { in: NOMBRES_CATALOGO } } },
    });
    await prisma.categoria.deleteMany({ where: { nombre: { in: NOMBRES_CATALOGO } } });
    await prisma.material.deleteMany({ where: { nombre: { in: NOMBRES_CATALOGO } } });
    await prisma.configuracionPrecios.deleteMany({ where: { costoManoObraHora: '987.65' } });
  }

  /** Cotización → solicitud → pedido → historial, notificación y dispositivo de un cliente. */
  async function crearDatosRelacionados(clienteId: string, sufijo: string): Promise<string> {
    const servicio = await prisma.servicio.findFirstOrThrow({
      where: { categoria: { nombre: NOMBRE_CATEGORIA } },
    });
    const configuracion = await prisma.configuracionPrecios.findFirstOrThrow({
      where: { costoManoObraHora: '987.65' },
    });
    const cotizacion = await prisma.cotizacion.create({
      data: {
        clienteId,
        servicioId: servicio.id,
        configuracionPreciosId: configuracion.id,
        detallesDiseno: 'Diseño de prueba',
        complejidad: 'BAJA',
        horasManoObra: '1',
        costoManoObraHora: '987.65',
        factorComplejidad: '1.00',
        subtotalMateriales: '0',
        costoManoObra: '987.65',
        valorEstimado: '987.65',
      },
    });
    const solicitud = await prisma.solicitud.create({
      data: {
        clienteId,
        servicioId: servicio.id,
        cotizacionId: cotizacion.id,
        descripcion: 'Solicitud de prueba',
        fechaDeseada: new Date('2026-12-15'),
        imagenes: { create: { url: 'https://ejemplo.test/ref.png' } },
      },
    });
    const pedido = await prisma.pedido.create({
      data: {
        clienteId,
        solicitudId: solicitud.id,
        cotizacionId: cotizacion.id,
        precioAcordado: '987.65',
        fechaInicioPrevista: new Date('2026-12-01'),
        fechaEntregaPrevista: new Date('2026-12-05'),
        duracionEstimadaDias: 5,
        historial: { create: { estadoNuevo: 'PENDIENTE', usuarioId: clienteId } },
      },
    });
    // 4.4: anticipo por transferencia con comprobante privado (se borra antes que el pedido).
    const referencia = `REF${sufijo.toUpperCase()}`;
    const hash = `0123456789abcdef${sufijo}`.padEnd(64, '0');
    await prisma.pago.create({
      data: {
        pedidoId: pedido.id,
        tipo: 'ANTICIPO',
        metodo: 'TRANSFERENCIA',
        monto: '493.83',
        referencia,
        referenciaVigente: referencia,
        hashComprobante: hash,
        hashVigente: hash,
        tipoVigente: 'ANTICIPO',
        claveComprobante: COMPROBANTES[sufijo] ?? null,
        fechaPago: new Date('2026-12-01'),
        registradoPorId: clienteId,
      },
    });
    await prisma.notificacion.create({
      data: {
        usuarioId: clienteId,
        tipo: 'PEDIDO_ACEPTADO',
        titulo: 'Pedido aceptado',
        mensaje: 'Tu pedido fue aceptado',
        referenciaId: pedido.id,
      },
    });
    await prisma.dispositivoFcm.create({
      data: { usuarioId: clienteId, token: `token-fcm-${sufijo}`, plataforma: 'ANDROID' },
    });
    return pedido.id;
  }

  /** Nombres de las categorías y los materiales de este archivo que siguen en la BD. */
  async function catalogoExistente(): Promise<string[]> {
    const where = { nombre: { in: NOMBRES_CATALOGO } };
    const select = { nombre: true };
    const [categorias, materiales] = await Promise.all([
      prisma.categoria.findMany({ where, select }),
      prisma.material.findMany({ where, select }),
    ]);
    return [...categorias, ...materiales].map((e) => e.nombre).sort();
  }

  async function existentes(): Promise<string[]> {
    const usuarios = await prisma.usuario.findMany({
      where: { email: { in: TODOS } },
      select: { email: true },
    });
    // Orden en JS (no depende de la collation de PostgreSQL).
    return usuarios.map((u) => u.email).sort();
  }

  // Cada prueba empieza desde cero: datos auxiliares, cuentas y datos relacionados.
  beforeEach(async () => {
    await borrarDatosDelArchivo();
    const categoria = await prisma.categoria.create({ data: { nombre: NOMBRE_CATEGORIA } });
    await prisma.servicio.create({
      data: { categoriaId: categoria.id, nombre: 'Servicio de limpieza', descripcion: 'Prueba' },
    });
    await prisma.configuracionPrecios.create({
      data: {
        costoManoObraHora: '987.65',
        factorComplejidadBaja: '1.00',
        factorComplejidadMedia: '1.25',
        factorComplejidadAlta: '1.50',
        vigenteDesde: new Date('2020-01-01'),
        // Cerrada: no interfiere con la configuración vigente de otras pruebas.
        vigenteHasta: new Date('2020-01-02'),
      },
    });
    ids.clear();
    for (const { email, rol } of INTACTAS) {
      const usuario = await prisma.usuario.create({
        data: { nombre: 'Intacta', email, passwordHash: HASH, rol },
      });
      ids.set(email, usuario.id);
    }
    for (const email of [...NEWMAN, ANTIGUO]) {
      const usuario = await prisma.usuario.create({
        data: { nombre: 'Prueba', email, passwordHash: HASH },
      });
      ids.set(email, usuario.id);
    }
    // Datos relacionados: de un cliente de newman y de un cliente que NO se debe tocar.
    await crearDatosRelacionados(id(NEWMAN[0] ?? ''), 'newman');
    await crearDatosRelacionados(id('maria@limpieza.creafacil.test'), 'maria');
    // Catálogo: una categoría y un material de newman, y un material ajeno.
    await prisma.categoria.create({ data: { nombre: CATEGORIA_NEWMAN } });
    const materialNewman = await prisma.material.create({
      data: { nombre: MATERIAL_NEWMAN, unidad: 'unidad', precioUnitario: '1.00' },
    });
    await prisma.material.create({
      data: { nombre: MATERIAL_INTACTO, unidad: 'unidad', precioUnitario: '2.00' },
    });
    // El material de newman aparece en la cotización del cliente de newman (se borra con ella).
    const cotizacionNewman = await prisma.cotizacion.findFirstOrThrow({
      where: { clienteId: id(NEWMAN[0] ?? '') },
    });
    await prisma.detalleCotizacionMaterial.create({
      data: {
        cotizacionId: cotizacionNewman.id,
        materialId: materialNewman.id,
        cantidad: '1',
        precioUnitario: '1.00',
        subtotal: '1.00',
      },
    });
  });

  afterAll(async () => {
    await borrarDatosDelArchivo();
    await prisma.$disconnect();
  });

  it('borra también los ARCHIVOS privados de las imágenes de sus solicitudes (4.1)', async () => {
    const almacenamiento = crearAlmacenamientoMemoria();
    const privadaNewman = 'privado:6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b.jpg';
    const privadaMaria = 'privado:7a1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b.jpg';
    almacenamiento.archivos.set(privadaNewman, Buffer.from('n'));
    almacenamiento.archivos.set(privadaMaria, Buffer.from('m'));
    // 4.4: los comprobantes de pago privados también.
    for (const clave of Object.values(COMPROBANTES)) {
      almacenamiento.archivos.set(clave, Buffer.from('c'));
    }
    const solicitudNewman = await prisma.solicitud.findFirstOrThrow({
      where: { clienteId: id(NEWMAN[0] ?? '') },
    });
    const solicitudMaria = await prisma.solicitud.findFirstOrThrow({
      where: { clienteId: id('maria@limpieza.creafacil.test') },
    });
    await prisma.imagenSolicitud.create({
      data: { solicitudId: solicitudNewman.id, url: privadaNewman, orden: 1 },
    });
    await prisma.imagenSolicitud.create({
      data: { solicitudId: solicitudMaria.id, url: privadaMaria, orden: 1 },
    });

    const resultado = await limpiarDatosPrueba(
      prisma,
      { simular: false, incluirAntiguos: false },
      'development',
      almacenamiento,
    );
    // Solo la privada de la solicitud de newman (la URL externa no es un archivo nuestro) y el
    // comprobante de su pago; los de María siguen.
    expect(resultado.borrados.archivos).toBe(2);
    expect([...almacenamiento.archivos.keys()].sort()).toEqual(
      [privadaMaria, COMPROBANTES.maria].sort(),
    );
    await expect(
      prisma.imagenSolicitud.count({ where: { solicitudId: solicitudMaria.id } }),
    ).resolves.toBe(2);
  });

  it('borra solo los clientes de newman y sus datos relacionados', async () => {
    const resultado = await limpiarDatosPrueba(
      prisma,
      { simular: false, incluirAntiguos: false },
      'development',
    );

    expect(resultado.simulado).toBe(false);
    expect(resultado.usuarios.map((u) => [u.email, u.origen])).toEqual([
      [NEWMAN[0], 'newman'],
      [NEWMAN[1], 'newman'],
    ]);
    expect(resultado.borrados).toEqual({
      usuarios: 2,
      cotizaciones: 1,
      solicitudes: 1,
      pedidos: 1,
      historialPedidos: 1,
      pagos: 1,
      notificaciones: 1,
      servicios: 0,
      fotos: 0,
      archivos: 0,
      categorias: 1,
      materiales: 1,
    });
    expect(resultado.categorias.map((c) => c.nombre)).toEqual([CATEGORIA_NEWMAN]);
    expect(resultado.materiales.map((m) => m.nombre)).toEqual([MATERIAL_NEWMAN]);
    // El catálogo ajeno sigue (la categoría con servicio y el material intacto).
    expect(await catalogoExistente()).toEqual([MATERIAL_INTACTO, NOMBRE_CATEGORIA].sort());
    // El antiguo sigue (no se pidió --incluir-antiguos) y las cuentas intactas también.
    expect(await existentes()).toEqual([...INTACTAS.map((u) => u.email), ANTIGUO].sort());
    await expect(
      prisma.usuario.count({ where: { email: { endsWith: DOMINIO_NEWMAN }, rol: 'CLIENTE' } }),
    ).resolves.toBe(0);
    // Notificaciones y dispositivos del cliente de newman caen en cascada.
    await expect(
      prisma.notificacion.count({ where: { usuarioId: id(NEWMAN[0] ?? '') } }),
    ).resolves.toBe(0);
    await expect(
      prisma.dispositivoFcm.count({ where: { token: 'token-fcm-newman' } }),
    ).resolves.toBe(0);
    // Los datos de María siguen completos.
    const mariaId = id('maria@limpieza.creafacil.test');
    await expect(prisma.cotizacion.count({ where: { clienteId: mariaId } })).resolves.toBe(1);
    await expect(prisma.solicitud.count({ where: { clienteId: mariaId } })).resolves.toBe(1);
    await expect(prisma.pedido.count({ where: { clienteId: mariaId } })).resolves.toBe(1);
    await expect(prisma.pago.count({ where: { registradoPorId: mariaId } })).resolves.toBe(1);
    await expect(
      prisma.historialEstadoPedido.count({ where: { usuarioId: mariaId } }),
    ).resolves.toBe(1);
    await expect(prisma.notificacion.count({ where: { usuarioId: mariaId } })).resolves.toBe(1);
    await expect(prisma.dispositivoFcm.count({ where: { usuarioId: mariaId } })).resolves.toBe(1);
  });

  it('borra la configuración de pagos ficticia de newman y NUNCA otra (4.4)', async () => {
    await prisma.configuracionPagos.deleteMany({});
    // Datos FICTICIOS: ni la cuenta ni la cédula son reales.
    await prisma.configuracionPagos.create({
      data: {
        id: 1,
        tipoCuenta: 'AHORROS',
        numeroCuenta: '1111111111',
        titular: 'Titular configurado por la administradora',
        cedulaTitular: '1700000001',
      },
    });
    await expect(limpiarConfiguracionPagosDePrueba(prisma, false)).resolves.toBe(false);
    // Aunque el titular empiece por [newman], sin la cuenta de ceros tampoco se toca.
    await prisma.configuracionPagos.update({
      where: { id: 1 },
      data: { titular: '[newman] Titular ficticio de prueba' },
    });
    await expect(limpiarConfiguracionPagosDePrueba(prisma, false)).resolves.toBe(false);
    await expect(prisma.configuracionPagos.count()).resolves.toBe(1);

    await prisma.configuracionPagos.update({
      where: { id: 1 },
      data: { numeroCuenta: '0000000000' },
    });
    await expect(limpiarConfiguracionPagosDePrueba(prisma, true)).resolves.toBe(true);
    await expect(prisma.configuracionPagos.count()).resolves.toBe(1);
    await expect(limpiarConfiguracionPagosDePrueba(prisma, false)).resolves.toBe(true);
    await expect(prisma.configuracionPagos.count()).resolves.toBe(0);
  });

  it('nunca borra a una ADMIN, aunque su correo sea del dominio de newman', async () => {
    await limpiarDatosPrueba(prisma, { simular: false, incluirAntiguos: true }, 'test');

    const admins = await prisma.usuario.findMany({
      where: { email: { in: TODOS }, rol: 'ADMIN' },
      select: { email: true },
    });
    expect(admins.map((a) => a.email).sort()).toEqual([
      'admin@limpieza.creafacil.test',
      'admin@newman.creafacil.test',
    ]);
  });

  it('con --incluir-antiguos borra también los cliente+<marca>@creafacil.test, y es idempotente', async () => {
    const primera = await limpiarDatosPrueba(
      prisma,
      { simular: false, incluirAntiguos: true },
      undefined,
    );
    expect(primera.usuarios.map((u) => u.origen)).toEqual(['antiguo', 'newman', 'newman']);
    expect(primera.borrados.usuarios).toBe(3);
    expect(await existentes()).toEqual(INTACTAS.map((u) => u.email).sort());

    const segunda = await limpiarDatosPrueba(
      prisma,
      { simular: false, incluirAntiguos: true },
      undefined,
    );
    expect(segunda.usuarios).toEqual([]);
    expect(segunda.borrados.usuarios).toBe(0);
  });

  it('--simular no borra nada', async () => {
    const antes = await existentes();
    const pedidosAntes = await prisma.pedido.count();

    const resultado = await limpiarDatosPrueba(
      prisma,
      { simular: true, incluirAntiguos: true },
      'development',
    );

    expect(resultado.simulado).toBe(true);
    expect(resultado.usuarios.map((u) => u.email)).toEqual([ANTIGUO, ...NEWMAN]);
    expect(resultado.borrados.usuarios).toBe(0);
    expect(resultado.categorias.map((c) => c.nombre)).toEqual([CATEGORIA_NEWMAN]);
    expect(resultado.materiales.map((m) => m.nombre)).toEqual([MATERIAL_NEWMAN]);
    expect(await existentes()).toEqual(antes);
    expect(await catalogoExistente()).toEqual([...NOMBRES_CATALOGO].sort());
    await expect(prisma.pedido.count()).resolves.toBe(pedidosAntes);
  });

  it('se niega a ejecutarse con NODE_ENV=production y no borra nada', async () => {
    const antes = await existentes();
    await expect(
      limpiarDatosPrueba(prisma, { simular: false, incluirAntiguos: true }, 'production'),
    ).rejects.toThrow(ErrorLimpieza);
    expect(await existentes()).toEqual(antes);
  });

  it('si un dato ajeno referencia a un cliente de prueba, no borra nada (transacción)', async () => {
    // Un cambio de estado de un pedido de María hecho «por» un cliente de newman.
    const pedidoMaria = await prisma.pedido.findFirstOrThrow({
      where: { clienteId: id('maria@limpieza.creafacil.test') },
    });
    await prisma.historialEstadoPedido.create({
      data: { pedidoId: pedidoMaria.id, estadoNuevo: 'EN_PROCESO', usuarioId: id(NEWMAN[1] ?? '') },
    });
    const antes = await existentes();

    await expect(
      limpiarDatosPrueba(prisma, { simular: false, incluirAntiguos: false }, 'development'),
    ).rejects.toThrow();

    expect(await existentes()).toEqual(antes);
    await expect(
      prisma.cotizacion.count({ where: { clienteId: id(NEWMAN[0] ?? '') } }),
    ).resolves.toBe(1);
    await expect(
      prisma.historialEstadoPedido.count({ where: { pedidoId: pedidoMaria.id } }),
    ).resolves.toBe(2);
  });

  it('si un servicio ajeno está en una categoría de prueba, no borra nada y lo explica', async () => {
    const categoria = await prisma.categoria.findUniqueOrThrow({
      where: { nombre: CATEGORIA_NEWMAN },
    });
    await prisma.servicio.create({
      data: { categoriaId: categoria.id, nombre: 'Servicio ajeno', descripcion: 'No es de prueba' },
    });
    const antes = await existentes();

    await expect(
      limpiarDatosPrueba(prisma, { simular: false, incluirAntiguos: false }, 'development'),
    ).rejects.toThrow(/tienen 1 servicio\(s\) que dependen de ellas\. No se ha borrado nada/);

    expect(await existentes()).toEqual(antes);
    expect(await catalogoExistente()).toEqual([...NOMBRES_CATALOGO].sort());
  });

  it('si un material de prueba se usa en una cotización ajena, no borra nada', async () => {
    const material = await prisma.material.findUniqueOrThrow({
      where: { nombre: MATERIAL_NEWMAN },
    });
    const cotizacionMaria = await prisma.cotizacion.findFirstOrThrow({
      where: { clienteId: id('maria@limpieza.creafacil.test') },
    });
    await prisma.detalleCotizacionMaterial.create({
      data: {
        cotizacionId: cotizacionMaria.id,
        materialId: material.id,
        cantidad: '2',
        precioUnitario: '1.00',
        subtotal: '2.00',
      },
    });
    const antes = await existentes();

    await expect(
      limpiarDatosPrueba(prisma, { simular: false, incluirAntiguos: false }, 'development'),
    ).rejects.toThrow(ErrorLimpieza);

    expect(await existentes()).toEqual(antes);
    expect(await catalogoExistente()).toEqual([...NOMBRES_CATALOGO].sort());
    // Ni siquiera se borró la cotización del cliente de newman (todo se revierte).
    await expect(
      prisma.cotizacion.count({ where: { clienteId: id(NEWMAN[0] ?? '') } }),
    ).resolves.toBe(1);
  });

  describe('servicios de prueba con sus fotos (2.2)', () => {
    const SERVICIO_NEWMAN = '[newman] Servicio de la prueba de limpieza';
    const CLAVES = [
      '11111111-1111-4111-8111-111111111111.png',
      '22222222-2222-4222-8222-222222222222.jpg',
    ];

    /** Servicio de newman con 2 fotos y un material habitual de newman, en la categoría de newman. */
    async function crearServicioNewman(): Promise<string> {
      const categoria = await prisma.categoria.findUniqueOrThrow({
        where: { nombre: CATEGORIA_NEWMAN },
      });
      const material = await prisma.material.findUniqueOrThrow({
        where: { nombre: MATERIAL_NEWMAN },
      });
      const servicio = await prisma.servicio.create({
        data: {
          categoriaId: categoria.id,
          nombre: SERVICIO_NEWMAN,
          materialesHabituales: { create: { materialId: material.id } },
          imagenes: {
            create: [
              ...CLAVES.map((clave, orden) => ({ clave, url: `http://x/uploads/${clave}`, orden })),
              // Imagen externa sin archivo propio: se borra el registro, no hay archivo.
              { url: 'https://ejemplo.test/externa.png', orden: 2 },
            ],
          },
        },
      });
      return servicio.id;
    }

    it('borra el servicio, sus fotos (registro y archivo) y deja libres su categoría y su material', async () => {
      const servicioId = await crearServicioNewman();
      const eliminados: string[] = [];
      const almacenamiento = {
        eliminar: (clave: string) => {
          if (clave === CLAVES[1]) {
            return Promise.reject(new Error('EPERM'));
          }
          eliminados.push(clave);
          return Promise.resolve();
        },
      };

      const resultado = await limpiarDatosPrueba(
        prisma,
        { simular: false, incluirAntiguos: false },
        'development',
        almacenamiento,
      );

      expect(resultado.servicios.map((s) => s.nombre)).toEqual([SERVICIO_NEWMAN]);
      expect(resultado.borrados).toMatchObject({
        servicios: 1,
        fotos: 3,
        // 2: una foto (la otra falla) y el comprobante privado del pago de newman (4.4).
        archivos: 2,
        categorias: 1,
        materiales: 1,
      });
      expect(eliminados).toEqual([CLAVES[0], COMPROBANTES.newman]);
      expect(resultado.avisos).toEqual([`No se pudo borrar el archivo ${CLAVES[1]}: EPERM`]);
      await expect(prisma.servicio.count({ where: { id: servicioId } })).resolves.toBe(0);
      await expect(prisma.imagenServicio.count({ where: { servicioId } })).resolves.toBe(0);
      expect(await catalogoExistente()).toEqual([MATERIAL_INTACTO, NOMBRE_CATEGORIA].sort());
    });

    it('sin almacenamiento borra los registros pero ningún archivo', async () => {
      await crearServicioNewman();
      const resultado = await limpiarDatosPrueba(
        prisma,
        { simular: false, incluirAntiguos: false },
        'development',
      );
      expect(resultado.borrados).toMatchObject({ servicios: 1, fotos: 3, archivos: 0 });
    });

    it('--simular lo lista pero no borra nada', async () => {
      const servicioId = await crearServicioNewman();
      const resultado = await limpiarDatosPrueba(
        prisma,
        { simular: true, incluirAntiguos: false },
        'development',
        { eliminar: () => Promise.reject(new Error('no debe llamarse')) },
      );
      expect(resultado.servicios.map((s) => s.nombre)).toEqual([SERVICIO_NEWMAN]);
      await expect(prisma.imagenServicio.count({ where: { servicioId } })).resolves.toBe(3);
    });

    it('si una cotización ajena usa el servicio de prueba, no borra nada (ni archivos)', async () => {
      const servicioId = await crearServicioNewman();
      const cotizacionMaria = await prisma.cotizacion.findFirstOrThrow({
        where: { clienteId: id('maria@limpieza.creafacil.test') },
      });
      await prisma.cotizacion.update({
        where: { id: cotizacionMaria.id },
        data: { servicioId },
      });
      const eliminar = vi.fn(() => Promise.resolve());
      const antes = await existentes();

      await expect(
        limpiarDatosPrueba(prisma, { simular: false, incluirAntiguos: false }, 'development', {
          eliminar,
        }),
      ).rejects.toThrow(/se usan en 1 cotización\(es\) o solicitud\(es\).*No se ha borrado nada/);

      expect(eliminar).not.toHaveBeenCalled();
      expect(await existentes()).toEqual(antes);
      await expect(prisma.imagenServicio.count({ where: { servicioId } })).resolves.toBe(3);
      // Se deja como estaba para que la limpieza del archivo pueda borrar la cotización.
      const servicioOriginal = await prisma.servicio.findFirstOrThrow({
        where: { categoria: { nombre: NOMBRE_CATEGORIA } },
      });
      await prisma.cotizacion.update({
        where: { id: cotizacionMaria.id },
        data: { servicioId: servicioOriginal.id },
      });
    });
  });

  it('el comando completo (ejecutarCli) borra y muestra el recuento', async () => {
    const salida: string[] = [];
    const errores: string[] = [];
    const url = inject('databaseUrlTest');

    const codigo = await ejecutarCli(
      ['--incluir-antiguos'],
      { NODE_ENV: 'development', DATABASE_URL: url },
      {
        crearPrisma: crearClientePrisma,
        escribir: (linea) => salida.push(linea),
        escribirError: (linea) => errores.push(linea),
      },
    );

    expect(errores).toEqual([]);
    expect(codigo).toBe(0);
    expect(salida[0]).toMatch(/^Limpieza de datos de prueba · base de datos: creafacil_test en /);
    expect(salida).toContain('Clientes de prueba encontrados: 3 (newman: 2, antiguos: 1)');
    expect(salida).toContain(
      'Borrados: 3 usuarios, 1 cotizaciones, 1 solicitudes, 1 pedidos, 1 cambios de estado, ' +
        '1 pagos, 1 avisos, 0 servicios, 0 fotos (0 archivos), 1 categorías y 1 materiales.',
    );
    // Después, las versiones de prueba de la configuración de precios y la configuración de pagos
    // ficticia (aquí no hay ninguna).
    expect(salida.at(-2)).toBe('Borradas: 0 versiones de prueba de la configuración de precios.');
    expect(salida.at(-1)).toBe(
      'Configuración de pagos de prueba: ninguna (la real, si existe, no se toca).',
    );
    expect(await existentes()).toEqual(INTACTAS.map((u) => u.email).sort());
  });
});
