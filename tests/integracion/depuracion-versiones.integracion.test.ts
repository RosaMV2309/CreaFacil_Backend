/**
 * Depuración de versiones de precios (opción A, RF-08) contra PostgreSQL de pruebas.
 * Este archivo se adueña temporalmente de `configuraciones_precios`: guarda una copia exacta al
 * empezar, monta cada escenario desde cero y, al terminar, deja la tabla como estaba. Sus datos
 * auxiliares usan el dominio `depuracion.creafacil.test` y se borran al final.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';

import {
  type DecisionVersion,
  depurarVersionesPrecios,
  ejecutarDepuracionCli,
} from '../../src/modules/configuracion-precios/depuracion-versiones.js';
import { crearClientePrisma } from '../../src/shared/database/prisma.js';
import { crearPrismaDePrueba } from './base-datos.js';

const DOMINIO = '@depuracion.creafacil.test';
const CATEGORIA = 'Categoría de la prueba de depuración de precios';
/** Fechas posteriores a cualquier versión existente: el escenario va siempre al final. */
const T = (minuto: number) => new Date(Date.UTC(2099, 10, 1, 9, minuto));

describe('depuración de versiones de precios (integración)', () => {
  const prisma = crearPrismaDePrueba();
  let copia: Awaited<ReturnType<typeof prisma.configuracionPrecios.findMany>> = [];
  let clienteId = '';
  let servicioId = '';

  async function vaciarVersiones(): Promise<void> {
    await prisma.cotizacion.deleteMany({ where: { clienteId } });
    // Las versiones con cotizaciones de OTRAS suites se quedan (nunca se tocan).
    await prisma.configuracionPrecios.deleteMany({ where: { cotizaciones: { none: {} } } });
  }

  async function crearVersion(minuto: number, costo: string, vigente = false): Promise<string> {
    const { id } = await prisma.configuracionPrecios.create({
      data: {
        costoManoObraHora: costo,
        factorComplejidadBaja: '1.00',
        factorComplejidadMedia: '1.25',
        factorComplejidadAlta: '1.50',
        vigenteDesde: T(minuto),
        vigenteHasta: vigente ? null : T(minuto + 1),
      },
    });
    return id;
  }

  /**
   * v1 6.00 (distinta de la siguiente) · v2 5.00 con cotización · v3 y v4 5.00 duplicadas ·
   * v5 5.00 vigente. Se deben borrar SOLO v3 y v4.
   */
  async function montarEscenario() {
    const v1 = await crearVersion(1, '6.00');
    const v2 = await crearVersion(2, '5.00');
    const v3 = await crearVersion(3, '5.00');
    const v4 = await crearVersion(4, '5.00');
    const v5 = await crearVersion(5, '5.00', true);
    await prisma.cotizacion.create({
      data: {
        clienteId,
        servicioId,
        configuracionPreciosId: v2,
        detallesDiseno: 'Cotización que protege su versión',
        complejidad: 'MEDIA',
        horasManoObra: '2.00',
        costoManoObraHora: '5.00',
        factorComplejidad: '1.25',
        subtotalMateriales: '10.00',
        costoManoObra: '10.00',
        valorEstimado: '25.00',
      },
    });
    return { v1, v2, v3, v4, v5 };
  }

  /** Ids de las versiones del escenario (sin las protegidas por cotizaciones de otras suites). */
  const idsEnBd = async () =>
    (await prisma.configuracionPrecios.findMany({ select: { id: true } }))
      .map((v) => v.id)
      .filter((id) => !ajenas.has(id))
      .sort();
  let ajenas = new Set<string>();
  const misDecisiones = (decisiones: readonly DecisionVersion[]) =>
    decisiones.filter((d) => !ajenas.has(d.version.id));

  beforeAll(async () => {
    copia = await prisma.configuracionPrecios.findMany();
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
    await prisma.categoria.deleteMany({ where: { nombre: CATEGORIA } });
    clienteId = (
      await prisma.usuario.create({
        data: {
          nombre: 'Cliente Depuración',
          email: `cliente${DOMINIO}`,
          passwordHash: 'x'.repeat(60),
        },
      })
    ).id;
    const categoria = await prisma.categoria.create({ data: { nombre: CATEGORIA } });
    servicioId = (
      await prisma.servicio.create({
        data: { categoriaId: categoria.id, nombre: 'Servicio de la prueba de depuración' },
      })
    ).id;
  });

  beforeEach(async () => {
    await vaciarVersiones();
    ajenas = new Set(await idsTodas());
  });

  const idsTodas = async () =>
    (await prisma.configuracionPrecios.findMany({ select: { id: true } })).map((v) => v.id);

  afterAll(async () => {
    await vaciarVersiones();
    if (copia.length > 0)
      await prisma.configuracionPrecios.createMany({ data: copia, skipDuplicates: true });
    await prisma.servicio.deleteMany({ where: { id: servicioId } });
    await prisma.categoria.deleteMany({ where: { nombre: CATEGORIA } });
    await prisma.usuario.deleteMany({ where: { email: { endsWith: DOMINIO } } });
    await prisma.$disconnect();
  });

  it('--aplicar borra solo las duplicadas cerradas sin cotizaciones', async () => {
    const { v1, v2, v3, v4, v5 } = await montarEscenario();
    const resultado = await depurarVersionesPrecios(prisma, 'aplicar');
    expect(resultado.borradas).toBe(2);
    expect(resultado.aConservar).toBe(3 + ajenas.size);
    expect(
      misDecisiones(resultado.decisiones).map((d) => [d.version.id, d.accion, d.motivo]),
    ).toEqual([
      [v1, 'CONSERVAR', 'distinta de la siguiente'],
      [v2, 'CONSERVAR', 'tiene cotizaciones'],
      [v3, 'BORRAR', 'idéntica a la siguiente y sin cotizaciones'],
      [v4, 'BORRAR', 'idéntica a la siguiente y sin cotizaciones'],
      [v5, 'CONSERVAR', 'vigente'],
    ]);
    expect(await idsEnBd()).toEqual([v1, v2, v5].sort());
    // La vigente sigue abierta y la versión con cotización sigue ligada a ella.
    expect(
      (await prisma.configuracionPrecios.findUnique({ where: { id: v5 } }))?.vigenteHasta,
    ).toBeNull();
    expect(await prisma.cotizacion.count({ where: { configuracionPreciosId: v2 } })).toBe(1);
  });

  it('--simular no escribe nada: misma tabla antes y después', async () => {
    await montarEscenario();
    const antes = await prisma.configuracionPrecios.findMany({ orderBy: { id: 'asc' } });
    const resultado = await depurarVersionesPrecios(prisma, 'simular');
    expect(resultado).toMatchObject({ modo: 'simular', aBorrar: 2, borradas: 0 });
    expect(resultado.aConservar).toBe(3 + ajenas.size);
    expect(await prisma.configuracionPrecios.findMany({ orderBy: { id: 'asc' } })).toEqual(antes);
  });

  it('sin duplicadas no borra nada; una sola vigente se conserva', async () => {
    const vigente = await crearVersion(1, '5.00', true);
    const resultado = await depurarVersionesPrecios(prisma, 'aplicar');
    expect(resultado).toMatchObject({ borradas: 0, aBorrar: 0, aConservar: 1 + ajenas.size });
    expect(await idsEnBd()).toEqual([vigente]);
  });

  it('por línea de comandos: argumentos inválidos no tocan nada; --simular y --aplicar', async () => {
    await montarEscenario();
    const salida: string[] = [];
    const dependencias = {
      crearPrisma: crearClientePrisma,
      escribir: (linea: string) => salida.push(linea),
      escribirError: (linea: string) => salida.push(linea),
    };
    const entorno = { DATABASE_URL: inject('databaseUrlTest') };
    for (const invalidos of [[], ['--simular', '--aplicar']]) {
      expect(await ejecutarDepuracionCli(invalidos, entorno, dependencias)).toBe(1);
    }
    expect(await ejecutarDepuracionCli(['--simular'], entorno, dependencias)).toBe(0);
    expect(await prisma.configuracionPrecios.count()).toBe(5 + ajenas.size);
    expect(salida).toContain(`Se borrarían 2 versiones; se conservarían ${3 + ajenas.size}.`);
    expect(await ejecutarDepuracionCli(['--aplicar'], entorno, dependencias)).toBe(0);
    expect(await prisma.configuracionPrecios.count()).toBe(3 + ajenas.size);
    expect(salida).toContain(`Se borraron 2 versiones; se conservaron ${3 + ajenas.size}.`);
  });
});
