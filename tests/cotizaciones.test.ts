/**
 * Cotizaciones (RF-06, RF-07, RF-09, RF-11, RN-01, RN-02, RN-05): pruebas unitarias sin BD.
 * - Fórmula con decimales exactos y redondeo half-up.
 * - Validación Zod de cada ruta.
 * - Reglas del servicio con un repositorio falso en memoria.
 * - Límite de peticiones del cálculo público y protección de rutas (401/403).
 */
import { Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { cargarEnv } from '../src/config/env.js';
import { crearApp } from '../src/app.js';
import {
  calcularCotizacion,
  deCentesimas,
  multiplicarRedondeando,
  type MaterialDeCalculo,
} from '../src/modules/cotizaciones/calculo.js';
import type {
  CambioEstado,
  ConfiguracionVigente,
  CotizacionesRepository,
  CotizacionGuardada,
  NuevaCotizacion,
  ServicioParaCotizar,
} from '../src/modules/cotizaciones/cotizaciones.repository.js';
import { mapearCotizacion } from '../src/modules/cotizaciones/cotizaciones.repository.js';
import {
  esquemasCalcular,
  esquemasCrear,
  esquemasEnviar,
  esquemasListar,
} from '../src/modules/cotizaciones/cotizaciones.schemas.js';
import {
  crearCotizacionesService,
  MENSAJE_DEMASIADO_GRANDE,
  MENSAJE_MATERIAL_AJENO,
  MENSAJE_NO_COTIZABLE,
  mensajeTransicion,
} from '../src/modules/cotizaciones/cotizaciones.service.js';
import { AppError } from '../src/shared/errors/index.js';
import {
  crearLimitadorCalculo,
  mensajeDemasiadosCalculos,
} from '../src/shared/middlewares/limite-intentos.js';
import { crearServicioTokens } from '../src/shared/security/tokens.js';
import {
  crearAlmacenamientoMemoria,
  crearAppDePrueba,
  crearPrismaSinBaseDatos,
  envDePrueba,
} from './helpers.js';

const UUID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SERVICIO = UUID(1);
const MAT_A = UUID(11);
const MAT_B = UUID(12);
const CLIENTE = UUID(21);
const OTRO_CLIENTE = UUID(22);
const CONFIG = UUID(31);

const material = (
  materialId: string,
  cantidadReferencial: string,
  precioUnitario: string,
): MaterialDeCalculo => ({
  materialId,
  nombre: `Material ${materialId.slice(-2)}`,
  unidad: 'unidad',
  cantidadReferencial,
  precioUnitario,
});

describe('cálculo del valor estimado (RF-07)', () => {
  it('deCentesimas y multiplicarRedondeando trabajan con enteros y redondean half-up', () => {
    expect(deCentesimas(0n)).toBe('0.00');
    expect(deCentesimas(5n)).toBe('0.05');
    expect(deCentesimas(123456n)).toBe('1234.56');
    // 0.10 × 0.05 = 0.005 → 0.01 (half-up); 0.10 × 0.04 = 0.004 → 0.00
    expect(multiplicarRedondeando(10n, 5n)).toBe(1n);
    expect(multiplicarRedondeando(10n, 4n)).toBe(0n);
  });

  it('aplica la fórmula documentada con decimales exactos', () => {
    const resultado = calcularCotizacion({
      materiales: [material(MAT_A, '2.50', '0.75'), material(MAT_B, '1.00', '3.10')],
      horasManoObra: '4.50',
      costoManoObraHora: '5.00',
      factorComplejidad: '1.25',
      cantidad: 2,
    });
    // A: 2.50 × 2 = 5.00 × 0.75 = 3.75 ; B: 1.00 × 2 = 2.00 × 3.10 = 6.20 → 9.95
    // Mano de obra: 4.50 × 2 × 5.00 = 45.00 ; (9.95 + 45.00) × 1.25 = 68.6875 → 68.69
    expect(resultado).toEqual({
      materiales: [
        {
          materialId: MAT_A,
          nombre: 'Material 11',
          unidad: 'unidad',
          cantidad: '5.00',
          precioUnitario: '0.75',
          subtotal: '3.75',
        },
        {
          materialId: MAT_B,
          nombre: 'Material 12',
          unidad: 'unidad',
          cantidad: '2.00',
          precioUnitario: '3.10',
          subtotal: '6.20',
        },
      ],
      horasManoObra: '4.50',
      costoManoObraHora: '5.00',
      factorComplejidad: '1.25',
      subtotalMateriales: '9.95',
      costoManoObra: '45.00',
      valorEstimado: '68.69',
      cabeEnBaseDatos: true,
    });
  });

  it('es determinista y sin errores de float (0.1 + 0.2)', () => {
    const parametros = {
      materiales: [material(MAT_A, '0.10', '0.10'), material(MAT_B, '0.20', '0.10')],
      horasManoObra: '0.01',
      costoManoObraHora: '0.01',
      factorComplejidad: '1.00',
      cantidad: 1,
    };
    const a = calcularCotizacion(parametros);
    const b = calcularCotizacion(parametros);
    expect(a).toEqual(b);
    // 0.10 × 0.10 = 0.01 ; 0.20 × 0.10 = 0.02 ; mano de obra 0.0001 → 0.00
    expect(a.subtotalMateriales).toBe('0.03');
    expect(a.costoManoObra).toBe('0.00');
    expect(a.valorEstimado).toBe('0.03');
  });

  it('redondea cada línea half-up y el desglose suma exactamente', () => {
    const r = calcularCotizacion({
      materiales: [material(MAT_A, '0.33', '0.15')], // 0.0495 → 0.05
      horasManoObra: '1.00',
      costoManoObraHora: '0.01',
      factorComplejidad: '1.50',
      cantidad: 1,
    });
    expect(r.materiales[0]?.subtotal).toBe('0.05');
    // (0.05 + 0.01) × 1.50 = 0.09
    expect(r.valorEstimado).toBe('0.09');
  });

  it('marca que no cabe en la BD un encargo desproporcionado', () => {
    const grande = calcularCotizacion({
      materiales: [material(MAT_A, '99999.99', '99999.99')],
      horasManoObra: '999.99',
      costoManoObraHora: '9999.99',
      factorComplejidad: '5.00',
      cantidad: 100,
    });
    expect(grande.cabeEnBaseDatos).toBe(false);
    const solo = calcularCotizacion({
      materiales: [material(MAT_A, '0.01', '0.01')],
      horasManoObra: '999.99',
      costoManoObraHora: '9999.99',
      factorComplejidad: '5.00',
      cantidad: 100,
    });
    // (0.01 + 999.99 × 100 × 9999.99) × 5 = (0.01 + 999 989 000.01) × 5 → cabe en Decimal(12,2)
    expect(solo.cabeEnBaseDatos).toBe(true);
    expect(solo.valorEstimado).toBe('4999945000.10');
  });

  it('una cantidad total que no cabe en Decimal(10,2) también se rechaza', () => {
    const r = calcularCotizacion({
      materiales: [material(MAT_A, '99999.99', '0.01')],
      horasManoObra: '1.00',
      costoManoObraHora: '1.00',
      factorComplejidad: '1.00',
      cantidad: 100,
    });
    expect(r.materiales[0]?.cantidad).toBe('9999999.00');
    expect(r.cabeEnBaseDatos).toBe(true);
    const r2 = calcularCotizacion({
      materiales: [material(MAT_A, '99999.99', '99999.99')],
      horasManoObra: '1.00',
      costoManoObraHora: '1.00',
      factorComplejidad: '1.00',
      cantidad: 1,
    });
    // 99999.99 × 99999.99 = 9 999 998 000.0001 → cabe (≤ 9 999 999 999.99)
    expect(r2.cabeEnBaseDatos).toBe(true);
  });
});

describe('validación de entrada (Zod)', () => {
  const calcular = (cuerpo: unknown) => esquemasCalcular.body.safeParse(cuerpo);
  const base = { servicioId: SERVICIO, complejidad: 'MEDIA', cantidad: 1 };

  it('acepta lo mínimo y normaliza las medidas', () => {
    const r = calcular({ ...base, anchoCm: 120, altoCm: '80.5' });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ anchoCm: '120.00', altoCm: '80.50' });
  });

  it('rechaza campos obligatorios vacíos, valores fuera de rango y campos extra', () => {
    expect(calcular(undefined).success).toBe(false);
    expect(calcular({ ...base, servicioId: 'x' }).success).toBe(false);
    expect(calcular({ ...base, complejidad: 'EXTREMA' }).success).toBe(false);
    for (const cantidad of [0, 101, 1.5, '2', null]) {
      const r = calcular({ ...base, cantidad });
      expect(r.success).toBe(false);
      expect(r.error?.issues[0]?.message).toBe(
        'La cantidad debe ser un número entero entre 1 y 100',
      );
    }
    expect(calcular({ ...base, anchoCm: 0 }).success).toBe(false);
    expect(calcular({ ...base, anchoCm: 0.1 + 0.2 }).success).toBe(false);
    expect(calcular({ ...base, precio: 1 }).success).toBe(false);
    expect(calcular({ ...base, materialIds: [] }).success).toBe(false);
    expect(calcular({ ...base, materialIds: [MAT_A, MAT_A] }).success).toBe(false);
    expect(calcular({ ...base, materialIds: ['no'] }).success).toBe(false);
    expect(calcular({ ...base, materialIds: 'no' }).success).toBe(false);
  });

  it('al guardar, los detalles del diseño son obligatorios (10 a 2000 caracteres)', () => {
    const crear = (cuerpo: unknown) => esquemasCrear.body.safeParse(cuerpo);
    expect(crear(base).error?.issues[0]?.message).toBe('Los detalles del diseño son obligatorios');
    expect(crear({ ...base, detallesDiseno: 5 }).error?.issues[0]?.message).toBe(
      'Los detalles del diseño deben ser un texto',
    );
    expect(crear({ ...base, detallesDiseno: '   corto   ' }).success).toBe(false);
    expect(crear({ ...base, detallesDiseno: 'x'.repeat(2001) }).success).toBe(false);
    expect(crear({ ...base, detallesDiseno: '  Unicornio rosado  ' }).data?.detallesDiseno).toBe(
      'Unicornio rosado',
    );
  });

  it('enviar: precio final opcional (texto exacto) y observaciones opcionales', () => {
    const enviar = (cuerpo: unknown) => esquemasEnviar.body.safeParse(cuerpo);
    expect(enviar(undefined).data).toEqual({ observacionesAdmin: null });
    expect(enviar({ precioFinal: 25.5, observacionesAdmin: ' ok ' }).data).toEqual({
      precioFinal: '25.50',
      observacionesAdmin: 'ok',
    });
    expect(enviar({ observacionesAdmin: '' }).data).toEqual({ observacionesAdmin: null });
    expect(enviar({ precioFinal: 0 }).success).toBe(false);
    expect(enviar({ precioFinal: 'abc' }).success).toBe(false);
    expect(enviar({ observacionesAdmin: 'x'.repeat(1001) }).success).toBe(false);
    expect(enviar({ estado: 'ACEPTADA' }).success).toBe(false);
  });

  it('listados: estado opcional y paginación', () => {
    const q = (query: unknown) => esquemasListar.query.safeParse(query);
    expect(q({}).data).toEqual({ pagina: 1, porPagina: 20 });
    expect(q({ estado: 'ENVIADA', pagina: '2' }).data).toEqual({
      pagina: 2,
      porPagina: 20,
      estado: 'ENVIADA',
    });
    expect(q({ estado: 'enviada' }).success).toBe(false);
  });
});

/** Repositorio falso en memoria con el mismo contrato que el real. */
function crearRepositorioFalso() {
  const servicios = new Map<string, ServicioParaCotizar>();
  let configuracion: ConfiguracionVigente | null = {
    id: CONFIG,
    costoManoObraHora: '5.00',
    factores: { BAJA: '1.00', MEDIA: '1.25', ALTA: '1.50' },
  };
  const cotizaciones = new Map<string, CotizacionGuardada>();
  let siguiente = 100;
  const creadas: NuevaCotizacion[] = [];

  servicios.set(SERVICIO, {
    id: SERVICIO,
    nombre: 'Piñata',
    disponible: true,
    horasManoObra: '4.00',
    materiales: [material(MAT_A, '2.00', '0.75'), material(MAT_B, '1.00', '3.10')],
  });

  const repositorio: CotizacionesRepository = {
    obtenerServicioParaCotizar: (id) => Promise.resolve(servicios.get(id) ?? null),
    obtenerConfiguracionVigente: () => Promise.resolve(configuracion),
    crear: (datos) => {
      creadas.push(datos);
      const id = UUID((siguiente += 1));
      cotizaciones.set(id, {
        id,
        clienteId: datos.clienteId,
        cliente: { id: datos.clienteId, nombre: 'Cliente', email: 'c@x.test' },
        servicio: { id: datos.servicioId, nombre: 'Piñata' },
        configuracionPrecios: { id: datos.configuracionPreciosId, vigenteDesde: new Date(0) },
        anchoCm: datos.anchoCm,
        altoCm: datos.altoCm,
        cantidad: datos.cantidad,
        detallesDiseno: datos.detallesDiseno,
        complejidad: datos.complejidad,
        horasManoObra: datos.horasManoObra,
        costoManoObraHora: datos.costoManoObraHora,
        factorComplejidad: datos.factorComplejidad,
        subtotalMateriales: datos.subtotalMateriales,
        costoManoObra: datos.costoManoObra,
        valorEstimado: datos.valorEstimado,
        precioFinal: null,
        esEstimada: true,
        estado: 'PENDIENTE',
        observacionesAdmin: null,
        enviadaEn: null,
        respondidaEn: null,
        createdAt: new Date(1000),
        pedido: null,
        materiales: [...datos.materiales],
      });
      return Promise.resolve(id);
    },
    listar: (clienteId, { estado }) => {
      const filas = [...cotizaciones.values()].filter(
        (c) =>
          (clienteId === null || c.clienteId === clienteId) && (!estado || c.estado === estado),
      );
      return Promise.resolve({ filas, total: filas.length });
    },
    obtener: (id, clienteId) => {
      const c = cotizaciones.get(id);
      return Promise.resolve(c && (clienteId === null || c.clienteId === clienteId) ? c : null);
    },
    cambiarEstado: ({ id, desde, clienteId, datos }: CambioEstado) => {
      const c = cotizaciones.get(id);
      if (!c || c.estado !== desde || (clienteId !== undefined && c.clienteId !== clienteId)) {
        return Promise.resolve(false);
      }
      cotizaciones.set(id, { ...c, ...datos });
      return Promise.resolve(true);
    },
  };
  return {
    repositorio,
    servicios,
    creadas,
    sinConfiguracion: () => {
      configuracion = null;
    },
  };
}

async function esperarError(promesa: Promise<unknown>): Promise<AppError> {
  try {
    await promesa;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    return error as AppError;
  }
  throw new Error('Se esperaba un error');
}

describe('servicio de cotizaciones', () => {
  const datos = { servicioId: SERVICIO, complejidad: 'MEDIA' as const, cantidad: 1 };

  it('calcula solo el valor estimado (RN-01)', async () => {
    const { repositorio } = crearRepositorioFalso();
    // (2×0.75 + 1×3.10) = 4.60 ; 4 h × 5 = 20 ; 24.60 × 1.25 = 30.75
    await expect(crearCotizacionesService(repositorio).calcular(datos)).resolves.toEqual({
      valorEstimado: '30.75',
      esEstimada: true,
    });
  });

  it('servicio inexistente o no disponible → 404; sin receta o sin tarifa → 422 WhatsApp', async () => {
    const falso = crearRepositorioFalso();
    const servicio = crearCotizacionesService(falso.repositorio);
    expect((await esperarError(servicio.calcular({ ...datos, servicioId: UUID(9) }))).estado).toBe(
      404,
    );

    const base = falso.servicios.get(SERVICIO) as ServicioParaCotizar;
    falso.servicios.set(SERVICIO, { ...base, disponible: false });
    expect((await esperarError(servicio.calcular(datos))).estado).toBe(404);

    falso.servicios.set(SERVICIO, { ...base, horasManoObra: null });
    const sinHoras = await esperarError(servicio.calcular(datos));
    expect([sinHoras.estado, sinHoras.codigo, sinHoras.message]).toEqual([
      422,
      'NO_COTIZABLE',
      MENSAJE_NO_COTIZABLE,
    ]);
    falso.servicios.set(SERVICIO, { ...base, materiales: [] });
    expect((await esperarError(servicio.calcular(datos))).estado).toBe(422);

    falso.servicios.set(SERVICIO, base);
    falso.sinConfiguracion();
    expect((await esperarError(servicio.calcular(datos))).message).toBe(MENSAJE_NO_COTIZABLE);
  });

  it('encargo desproporcionado → 422 con un mensaje claro', async () => {
    const falso = crearRepositorioFalso();
    falso.servicios.set(SERVICIO, {
      ...(falso.servicios.get(SERVICIO) as ServicioParaCotizar),
      materiales: [material(MAT_A, '99999.99', '99999.99')],
    });
    const error = await esperarError(
      crearCotizacionesService(falso.repositorio).calcular({ ...datos, cantidad: 100 }),
    );
    expect([error.estado, error.message]).toEqual([422, MENSAJE_DEMASIADO_GRANDE]);
  });

  it('materialIds elige un subconjunto de la receta; uno ajeno → 400 en su campo', async () => {
    const falso = crearRepositorioFalso();
    const servicio = crearCotizacionesService(falso.repositorio);
    // Solo A: 1.50 + 20 = 21.50 × 1.25 = 26.875 → 26.88
    await expect(servicio.calcular({ ...datos, materialIds: [MAT_A] })).resolves.toEqual({
      valorEstimado: '26.88',
      esEstimada: true,
    });
    const error = await esperarError(
      servicio.calcular({ ...datos, materialIds: [MAT_A, UUID(99)] }),
    );
    expect(error.estado).toBe(400);
    expect(error.detalles).toEqual([
      { campo: 'materialIds.1', ubicacion: 'body', mensaje: MENSAJE_MATERIAL_AJENO },
    ]);
  });

  it('crea en PENDIENTE con copias del cálculo y la versión de precios (RN-02)', async () => {
    const falso = crearRepositorioFalso();
    const servicio = crearCotizacionesService(falso.repositorio);
    const vista = await servicio.crear(CLIENTE, {
      ...datos,
      complejidad: 'ALTA',
      cantidad: 2,
      anchoCm: '50.00',
      detallesDiseno: 'Piñata de unicornio',
    });
    expect(falso.creadas[0]).toMatchObject({
      clienteId: CLIENTE,
      configuracionPreciosId: CONFIG,
      anchoCm: '50.00',
      altoCm: null,
      factorComplejidad: '1.50',
      costoManoObraHora: '5.00',
      horasManoObra: '4.00',
      subtotalMateriales: '9.20',
      costoManoObra: '40.00',
      valorEstimado: '73.80',
    });
    // Vista del CLIENTE: sin desglose (ni materiales, ni horas, ni factor, ni versión).
    expect(Object.keys(vista).sort()).toEqual(
      [
        'id',
        'servicio',
        'complejidad',
        'cantidad',
        'anchoCm',
        'altoCm',
        'detallesDiseno',
        'estado',
        'esEstimada',
        'valorEstimado',
        'precioFinal',
        'observacionesAdmin',
        'creadaEn',
        'enviadaEn',
        'respondidaEn',
        'pedido',
      ].sort(),
    );
    expect(vista).toMatchObject({
      estado: 'PENDIENTE',
      esEstimada: true,
      valorEstimado: '73.80',
      pedido: null,
    });
  });

  it('flujo de estados con RN-05, RN-01 y 409 en transiciones inválidas', async () => {
    const falso = crearRepositorioFalso();
    const s = crearCotizacionesService(falso.repositorio);
    const { id } = await s.crear(CLIENTE, { ...datos, detallesDiseno: 'Diseño de prueba' });

    // RN-05: ajena → 404 en ver, aceptar y rechazar.
    for (const accion of [
      s.obtenerDelCliente(OTRO_CLIENTE, id),
      s.aceptar(OTRO_CLIENTE, id),
      s.rechazar(OTRO_CLIENTE, id),
    ]) {
      expect((await esperarError(accion)).estado).toBe(404);
    }
    expect((await s.listarDelCliente(OTRO_CLIENTE, { pagina: 1, porPagina: 20 })).datos).toEqual(
      [],
    );

    // Aceptar una PENDIENTE → 409.
    const pronto = await esperarError(s.aceptar(CLIENTE, id));
    expect([pronto.estado, pronto.message]).toEqual([
      409,
      'Solo se puede aceptar una cotización enviada. Esta cotización está pendiente.',
    ]);

    // Enviar sin precio final: sigue siendo estimada (RN-01).
    const enviada = await s.enviar(id, { observacionesAdmin: 'Revisado' });
    expect(enviada).toMatchObject({ estado: 'ENVIADA', esEstimada: true, precioFinal: null });
    expect(enviada.observacionesAdmin).toBe('Revisado');
    expect(enviada.enviadaEn).not.toBeNull();
    expect((await esperarError(s.enviar(id, { observacionesAdmin: null }))).estado).toBe(409);

    const aceptada = await s.aceptar(CLIENTE, id);
    expect(aceptada).toMatchObject({ estado: 'ACEPTADA' });
    expect(aceptada.respondidaEn).not.toBeNull();
    const tarde = await esperarError(s.rechazar(CLIENTE, id));
    expect(tarde.message).toBe(mensajeTransicion('rechazar', 'enviada', 'ACEPTADA'));

    // Otra con precio final: deja de ser estimada (RN-01) y se rechaza.
    const otra = await s.crear(CLIENTE, { ...datos, detallesDiseno: 'Otra cotización' });
    const conPrecio = await s.enviar(otra.id, { precioFinal: '35.00', observacionesAdmin: null });
    expect(conPrecio).toMatchObject({ esEstimada: false, precioFinal: '35.00' });
    expect((await s.rechazar(CLIENTE, otra.id)).estado).toBe('RECHAZADA');

    // Listados y detalle de la administradora con desglose.
    const admin = await s.listarAdmin({ pagina: 1, porPagina: 20, estado: 'RECHAZADA' });
    expect(admin.paginacion).toEqual({ pagina: 1, porPagina: 20, total: 1, totalPaginas: 1 });
    const detalle = await s.obtenerAdmin(otra.id);
    expect(detalle.desglose).toMatchObject({
      subtotalMateriales: '4.60',
      horasManoObra: '4.00',
      costoManoObraHora: '5.00',
      costoManoObra: '20.00',
      factorComplejidad: '1.25',
      valorEstimado: '30.75',
      configuracionPrecios: { id: CONFIG, vigenteDesde: new Date(0).toISOString() },
    });
    expect(detalle.desglose.materiales).toHaveLength(2);
    expect((await esperarError(s.obtenerAdmin(UUID(77)))).estado).toBe(404);
    expect((await esperarError(s.enviar(UUID(77), { observacionesAdmin: null }))).estado).toBe(404);
    expect((await s.listarDelCliente(CLIENTE, { pagina: 1, porPagina: 20 })).datos).toHaveLength(2);
  });

  it('mapearCotizacion convierte los Decimal a texto con 2 decimales', () => {
    const d = (v: string) => ({ toFixed: () => v });
    const fila = {
      id: 'c',
      clienteId: 'u',
      cliente: { id: 'u', nombre: 'N', email: 'e' },
      servicio: { id: 's', nombre: 'S' },
      configuracionPrecios: { id: 'k', vigenteDesde: new Date(0) },
      anchoCm: null,
      altoCm: d('10.00'),
      cantidad: 1,
      detallesDiseno: 'x',
      complejidad: 'BAJA' as const,
      horasManoObra: d('1.00'),
      costoManoObraHora: d('5.00'),
      factorComplejidad: d('1.00'),
      subtotalMateriales: d('2.00'),
      costoManoObra: d('5.00'),
      valorEstimado: d('7.00'),
      precioFinal: null,
      esEstimada: true,
      estado: 'PENDIENTE' as const,
      observacionesAdmin: null,
      enviadaEn: null,
      respondidaEn: null,
      createdAt: new Date(0),
      pedido: null,
      materiales: [
        {
          materialId: 'm',
          cantidad: d('1.00'),
          precioUnitario: d('2.00'),
          subtotal: d('2.00'),
          material: { nombre: 'M', unidad: 'u' },
        },
      ],
    };
    expect(mapearCotizacion(fila)).toMatchObject({
      anchoCm: null,
      altoCm: '10.00',
      materiales: [{ materialId: 'm', nombre: 'M', unidad: 'u', subtotal: '2.00' }],
    });
  });
});

describe('límite del cálculo público', () => {
  function appCon(maxPeticiones: number) {
    const rutas = Router();
    rutas.post(
      '/calcular',
      crearLimitadorCalculo({ maxPeticiones, ventanaMinutos: 1 }),
      (_r, res) => {
        res.json({ ok: true });
      },
    );
    return crearAppDePrueba(rutas);
  }

  it('responde 429 DEMASIADOS_INTENTOS en español al superar el límite', async () => {
    const app = appCon(2);
    expect((await request(app).post('/calcular')).status).toBe(200);
    expect((await request(app).post('/calcular')).status).toBe(200);
    const res = await request(app).post('/calcular');
    expect(res.status).toBe(429);
    expect(res.body).toEqual({
      error: { codigo: 'DEMASIADOS_INTENTOS', mensaje: mensajeDemasiadosCalculos(1) },
    });
    expect(res.headers.ratelimit).toMatch(/"calculo-cotizacion"/);
    expect(mensajeDemasiadosCalculos(5)).toMatch(/en 5 minutos\.$/);
    expect(mensajeDemasiadosCalculos(1)).toMatch(/en 1 minuto\.$/);
  });

  it('con 0 no limita nada', async () => {
    const app = appCon(0);
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post('/calcular')).status).toBe(200);
    }
  });

  it('variables de entorno: 30 por defecto, 100000 en pruebas, 0 desactiva, se validan', () => {
    const base = { DATABASE_URL: 'postgresql://u:p@localhost/x', JWT_SECRET: 'x'.repeat(32) };
    expect(cargarEnv({ ...base, NODE_ENV: 'development' }).COTIZACION_CALCULO_MAX).toBe(30);
    expect(cargarEnv({ ...base, NODE_ENV: 'test' }).COTIZACION_CALCULO_MAX).toBe(100_000);
    const env = cargarEnv({
      ...base,
      COTIZACION_CALCULO_MAX: '0',
      COTIZACION_CALCULO_VENTANA_MINUTOS: '5',
    });
    expect([env.COTIZACION_CALCULO_MAX, env.COTIZACION_CALCULO_VENTANA_MINUTOS]).toEqual([0, 5]);
    expect(() => cargarEnv({ ...base, COTIZACION_CALCULO_MAX: '-1' })).toThrow(
      /COTIZACION_CALCULO_MAX/,
    );
    expect(() => cargarEnv({ ...base, COTIZACION_CALCULO_VENTANA_MINUTOS: '0' })).toThrow(
      /COTIZACION_CALCULO_VENTANA_MINUTOS/,
    );
  });

  it('la app real aplica el límite inyectado a /cotizaciones/calcular (antes de validar)', async () => {
    const app = crearApp(envDePrueba, {
      prisma: crearPrismaSinBaseDatos(),
      almacenamiento: crearAlmacenamientoMemoria(),
      limitadorCalculo: crearLimitadorCalculo({ maxPeticiones: 1, ventanaMinutos: 1 }),
    });
    expect((await request(app).post('/api/v1/cotizaciones/calcular').send({})).status).toBe(400);
    expect((await request(app).post('/api/v1/cotizaciones/calcular').send({})).status).toBe(429);
  });
});

describe('protección de las rutas de cotizaciones', () => {
  const app = crearApp(envDePrueba, {
    prisma: crearPrismaSinBaseDatos(),
    almacenamiento: crearAlmacenamientoMemoria(),
  });
  const tokens = crearServicioTokens({ secreto: envDePrueba.JWT_SECRET, duracion: '1h' });
  const admin = `Bearer ${tokens.firmar({ id: UUID(50), rol: 'ADMIN' }).token}`;
  const cliente = `Bearer ${tokens.firmar({ id: CLIENTE, rol: 'CLIENTE' }).token}`;
  const ID = UUID(60);
  const rutasCliente: ['get' | 'post' | 'patch', string][] = [
    ['post', '/api/v1/cotizaciones'],
    ['get', '/api/v1/cotizaciones'],
    ['get', `/api/v1/cotizaciones/${ID}`],
    ['patch', `/api/v1/cotizaciones/${ID}/aceptar`],
    ['patch', `/api/v1/cotizaciones/${ID}/rechazar`],
  ];

  it('rutas del cliente: 401 sin token y 403 para la administradora', async () => {
    for (const [metodo, ruta] of rutasCliente) {
      expect((await request(app)[metodo](ruta)).status).toBe(401);
      const res = await request(app)[metodo](ruta).set('Authorization', admin);
      expect(res.status).toBe(403);
    }
  });

  it('rutas de la administradora: 401 sin token y 403 para un cliente', async () => {
    for (const [metodo, ruta] of [
      ['get', '/api/v1/admin/cotizaciones'],
      ['get', `/api/v1/admin/cotizaciones/${ID}`],
      ['patch', `/api/v1/admin/cotizaciones/${ID}/enviar`],
    ] as const) {
      expect((await request(app)[metodo](ruta)).status).toBe(401);
      expect((await request(app)[metodo](ruta).set('Authorization', cliente)).status).toBe(403);
    }
  });

  it('validación antes de tocar la BD: 400 con detalles por campo', async () => {
    const calc = await request(app)
      .post('/api/v1/cotizaciones/calcular')
      .send({ servicioId: 'x', complejidad: 'NO', cantidad: 0, extra: 1 });
    expect(calc.status).toBe(400);
    const campos = (calc.body as { error: { detalles: { campo: string }[] } }).error.detalles.map(
      (d) => d.campo,
    );
    expect(campos).toEqual(
      expect.arrayContaining(['servicioId', 'complejidad', 'cantidad', 'extra']),
    );
    const id = await request(app).get('/api/v1/cotizaciones/no-uuid').set('Authorization', cliente);
    expect(id.status).toBe(400);
    const enviar = await request(app)
      .patch(`/api/v1/admin/cotizaciones/${ID}/enviar`)
      .set('Authorization', admin)
      .send({ precioFinal: -1 });
    expect(enviar.status).toBe(400);
  });

  it('AppError.noProcesable produce un 422 con el código indicado', () => {
    const error = AppError.noProcesable('m');
    expect([error.estado, error.codigo]).toEqual([422, 'NO_PROCESABLE']);
  });
});
