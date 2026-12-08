/**
 * Configuración de precios (RF-08) y receta de los servicios: partes sin base de datos.
 * - Decimales exactos en texto (aCentesimas, crearEsquemaDecimal).
 * - Validación del cuerpo del POST (tarifa, factores, rangos y orden BAJA ≤ MEDIA ≤ ALTA).
 * - Funciones puras: momentoDelCambio, armarConfiguracion, mapearVersion, esCotizable.
 * - Servicio con un repositorio falso.
 * El flujo completo (versiones, transacción y concurrencia) está en
 * `tests/integracion/configuracion-precios.integracion.test.ts`.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  type ConfiguracionPreciosRepository,
  mapearVersion,
  mismosValores,
  momentoDelCambio,
  type VersionGuardada,
} from '../src/modules/configuracion-precios/configuracion-precios.repository.js';
import {
  esquemasCrearConfiguracion,
  MENSAJE_FACTORES_OBLIGATORIOS,
  MENSAJE_FACTORES_TIPO,
  MENSAJE_ORDEN_ALTA,
  MENSAJE_ORDEN_MEDIA,
} from '../src/modules/configuracion-precios/configuracion-precios.schemas.js';
import {
  armarConfiguracion,
  crearConfiguracionPreciosService,
  MENSAJE_SIN_VIGENTE,
} from '../src/modules/configuracion-precios/configuracion-precios.service.js';
import { esCotizable, esPositivo } from '../src/modules/servicios/receta.js';
import { aCentesimas, crearEsquemaDecimal, mensajeRango } from '../src/shared/utils/precio.js';
import {
  describirConfiguraciones,
  CONFIGURACION_NEWMAN,
} from '../scripts/limpieza-configuracion-precios.js';

const cuerpo = esquemasCrearConfiguracion.body;
const FACTORES = { BAJA: '1.00', MEDIA: '1.25', ALTA: '1.50' };
const valido = { costoManoObraHora: '5.00', factores: FACTORES };

/** Rutas `a.b` de los problemas de un cuerpo inválido. */
function campos(entrada: unknown): string[] {
  const resultado = cuerpo.safeParse(entrada);
  expect(resultado.success).toBe(false);
  return (resultado.error?.issues ?? []).map((issue) => issue.path.join('.'));
}

function mensajes(entrada: unknown): string[] {
  return (cuerpo.safeParse(entrada).error?.issues ?? []).map((issue) => issue.message);
}

describe('decimales exactos en texto (precio.ts)', () => {
  it.each([
    ['0.01', 1n],
    ['5.00', 500n],
    ['1.5', 150n],
    ['9999.99', 999999n],
    ['7', 700n],
  ])('aCentesimas(%s) = %s', (texto, esperado) => {
    expect(aCentesimas(texto)).toBe(esperado);
  });

  it('con mínimo: acepta los extremos y rechaza lo de fuera con el mensaje de rango', () => {
    const factor = crearEsquemaDecimal('El factor', { minimo: '0.50', maximo: '5.00' });
    expect(factor.parse('0.5')).toBe('0.50');
    expect(factor.parse(5)).toBe('5.00');
    for (const fuera of ['0.49', '5.01', '9', '10', '0', 0.1 + 0.2, '1.255']) {
      expect(factor.safeParse(fuera).error?.issues[0]?.message).toBe(
        mensajeRango('El factor', '0.50', '5.00'),
      );
    }
  });

  it('sin mínimo: mayor que 0 y hasta el máximo (el máximo fija las cifras enteras)', () => {
    const horas = crearEsquemaDecimal('Las horas', { maximo: '999.99' });
    expect(horas.parse('0.01')).toBe('0.01');
    expect(horas.safeParse('0').error?.issues[0]?.message).toBe('Las horas debe ser mayor que 0');
    expect(horas.safeParse('1000').error?.issues[0]?.message).toMatch(/como máximo 999\.99/);
    expect(horas.safeParse(undefined).error?.issues[0]?.message).toBe('Las horas es obligatorio');
    expect(horas.safeParse(true).error?.issues[0]?.message).toMatch(
      /debe ser un número o un texto/,
    );
  });
});

describe('validación del POST /admin/configuracion-precios', () => {
  it('normaliza la tarifa y los factores a texto con 2 decimales', () => {
    expect(
      cuerpo.parse({ costoManoObraHora: 7.5, factores: { BAJA: 1, MEDIA: '1.2', ALTA: ' 2 ' } }),
    ).toEqual({
      costoManoObraHora: '7.50',
      factores: { BAJA: '1.00', MEDIA: '1.20', ALTA: '2.00' },
    });
  });

  it('acepta factores iguales (BAJA = MEDIA = ALTA) y los extremos de los rangos', () => {
    expect(
      cuerpo.parse({
        costoManoObraHora: '9999.99',
        factores: { BAJA: '0.50', MEDIA: '0.50', ALTA: '5.00' },
      }).costoManoObraHora,
    ).toBe('9999.99');
    expect(cuerpo.safeParse({ ...valido, costoManoObraHora: 0.01 }).success).toBe(true);
  });

  it.each([0, '0.00', -1, 10000, '1.234', '1,5', 0.1 + 0.2, '1e3', null, true])(
    'tarifa %j → 400 en costoManoObraHora',
    (tarifa) => {
      expect(campos({ ...valido, costoManoObraHora: tarifa })).toEqual(['costoManoObraHora']);
    },
  );

  it.each([
    ['BAJA', '0.49'],
    ['MEDIA', '5.01'],
    ['ALTA', '1.255'],
    ['ALTA', -1],
    ['BAJA', 'uno'],
  ])('factor %s = %j → 400 en factores.%s', (nivel, valor) => {
    expect(campos({ ...valido, factores: { ...FACTORES, [nivel]: valor } })).toEqual([
      `factores.${nivel}`,
    ]);
  });

  it('el orden BAJA ≤ MEDIA ≤ ALTA se exige con un detalle en el factor que lo rompe', () => {
    const desordenados = { ...valido, factores: { BAJA: '1.50', MEDIA: '1.25', ALTA: '1.00' } };
    expect(campos(desordenados)).toEqual(['factores.MEDIA', 'factores.ALTA']);
    expect(mensajes(desordenados)).toEqual([MENSAJE_ORDEN_MEDIA, MENSAJE_ORDEN_ALTA]);
    expect(campos({ ...valido, factores: { BAJA: '1.00', MEDIA: '2.00', ALTA: '1.99' } })).toEqual([
      'factores.ALTA',
    ]);
  });

  it('factores obligatorios, objeto, sin campos de más; cuerpo estricto', () => {
    expect(mensajes({ costoManoObraHora: '5' })).toEqual([MENSAJE_FACTORES_OBLIGATORIOS]);
    expect(mensajes({ ...valido, factores: [1, 2, 3] })).toEqual([MENSAJE_FACTORES_TIPO]);
    expect(campos({ ...valido, factores: { ...FACTORES, MUY_ALTA: '2' } })).toEqual(['factores']);
    expect(campos({ ...valido, factores: { BAJA: '1', MEDIA: '1' } })).toEqual(['factores.ALTA']);
    expect(campos({ ...valido, creadaPorId: 'x', vigenteDesde: 'hoy' })).toEqual(['']);
    expect(cuerpo.safeParse(undefined).success).toBe(false);
  });
});

const DESDE = new Date('2026-12-01T10:00:00.000Z');
const HASTA = new Date('2026-12-01T11:00:00.000Z');

function version(cambios: Partial<VersionGuardada> = {}): VersionGuardada {
  return {
    id: 'v1',
    costoManoObraHora: '5.00',
    factores: { ...FACTORES },
    vigenteDesde: DESDE,
    vigenteHasta: null,
    creadaPor: { nombre: 'Rosa' },
    ...cambios,
  };
}

describe('funciones puras de la configuración', () => {
  it('momentoDelCambio: ahora, o 1 ms después del inicio de la vigente si el reloj no avanzó', () => {
    expect(momentoDelCambio(HASTA, null)).toBe(HASTA);
    expect(momentoDelCambio(HASTA, DESDE)).toBe(HASTA);
    expect(momentoDelCambio(DESDE, DESDE).getTime()).toBe(DESDE.getTime() + 1);
    expect(momentoDelCambio(DESDE, HASTA).getTime()).toBe(HASTA.getTime() + 1);
  });

  it('mapearVersion: decimales a texto y creadaPor solo con el nombre', () => {
    const decimal = (texto: string) => ({ toFixed: () => texto });
    expect(
      mapearVersion({
        id: 'v1',
        costoManoObraHora: decimal('5.00'),
        factorComplejidadBaja: decimal('1.00'),
        factorComplejidadMedia: decimal('1.25'),
        factorComplejidadAlta: decimal('1.50'),
        vigenteDesde: DESDE,
        vigenteHasta: null,
        creadaPor: { nombre: 'Rosa', ...({ email: 'x@y.z' } as object) },
      }),
    ).toEqual(version());
    expect(
      mapearVersion({
        id: 'v0',
        costoManoObraHora: decimal('4.00'),
        factorComplejidadBaja: decimal('1.00'),
        factorComplejidadMedia: decimal('1.00'),
        factorComplejidadAlta: decimal('1.00'),
        vigenteDesde: DESDE,
        vigenteHasta: HASTA,
        creadaPor: null,
      }).creadaPor,
    ).toBeNull();
  });

  it('armarConfiguracion: separa la vigente del historial (con vigenteHasta) en fechas ISO', () => {
    const resultado = armarConfiguracion([
      version({ id: 'v2', costoManoObraHora: '6.00', vigenteDesde: HASTA }),
      version({ id: 'v1', vigenteHasta: HASTA, creadaPor: null }),
    ]);
    expect(resultado).toEqual({
      vigente: {
        id: 'v2',
        costoManoObraHora: '6.00',
        factores: FACTORES,
        vigenteDesde: HASTA.toISOString(),
        creadaPor: { nombre: 'Rosa' },
      },
      historial: [
        {
          id: 'v1',
          costoManoObraHora: '5.00',
          factores: FACTORES,
          vigenteDesde: DESDE.toISOString(),
          vigenteHasta: HASTA.toISOString(),
          creadaPor: null,
        },
      ],
    });
    expect(Object.keys(resultado.vigente)).not.toContain('vigenteHasta');
  });

  it('armarConfiguracion: sin vigente → 404 con un aviso claro', () => {
    let error: unknown;
    try {
      armarConfiguracion([version({ vigenteHasta: HASTA })]);
    } catch (capturado) {
      error = capturado;
    }
    expect(error).toMatchObject({
      estado: 404,
      codigo: 'NO_ENCONTRADO',
      message: MENSAJE_SIN_VIGENTE,
    });
    expect(() => armarConfiguracion([])).toThrow(MENSAJE_SIN_VIGENTE);
  });

  it.each([
    [null, 1, false],
    ['0.00', 1, false],
    ['4.50', 0, false],
    ['0.01', 1, true],
    ['999.99', 3, true],
  ])('esCotizable(%j, %i) = %s', (horas, materiales, esperado) => {
    expect(esCotizable(horas, materiales)).toBe(esperado);
  });

  it('esPositivo: solo con alguna cifra distinta de 0', () => {
    expect([esPositivo(null), esPositivo('0.00'), esPositivo('0.10')]).toEqual([
      false,
      false,
      true,
    ]);
  });
});

describe('servicio de la configuración (repositorio falso)', () => {
  function repositorio(
    versiones: VersionGuardada[],
    creada = true,
  ): ConfiguracionPreciosRepository {
    return {
      listarVersiones: vi.fn(() => Promise.resolve(versiones)),
      crearVersion: vi.fn(() => Promise.resolve(creada)),
    };
  }

  it('obtener devuelve la vigente y el historial', async () => {
    const servicio = crearConfiguracionPreciosService(repositorio([version()]));
    await expect(servicio.obtener()).resolves.toMatchObject({
      vigente: { id: 'v1' },
      historial: [],
    });
  });

  it('crear guarda la versión con la autora del token y devuelve la configuración nueva', async () => {
    const repo = repositorio([version({ id: 'v2' })]);
    const datos = { costoManoObraHora: '6.00', factores: FACTORES };
    const resultado = await crearConfiguracionPreciosService(repo).crear(datos, 'admin-1');
    // eslint-disable-next-line @typescript-eslint/unbound-method -- se comprueba el vi.fn()
    expect(repo.crearVersion).toHaveBeenCalledWith(datos, 'admin-1');
    expect(resultado.vigente.id).toBe('v2');
    expect(resultado.creada).toBe(true);
  });

  it('con los mismos valores informa creada: false y devuelve la vigente sin cambios', async () => {
    const repo = repositorio([version({ id: 'v1' })], false);
    const datos = { costoManoObraHora: '5.00', factores: FACTORES };
    const resultado = await crearConfiguracionPreciosService(repo).crear(datos, 'admin-1');
    expect(resultado).toMatchObject({ creada: false, vigente: { id: 'v1' }, historial: [] });
  });
});

describe('mismosValores (comparación decimal exacta, RF-08)', () => {
  const dec = (texto: string) => ({ toFixed: (d: number) => Number(texto).toFixed(d) });
  const guardada = {
    costoManoObraHora: dec('5.00'),
    factorComplejidadBaja: dec('1.00'),
    factorComplejidadMedia: dec('1.25'),
    factorComplejidadAlta: dec('1.50'),
  };
  const datos = (costo: string, BAJA: string, MEDIA: string, ALTA: string) => ({
    costoManoObraHora: costo,
    factores: { BAJA, MEDIA, ALTA },
  });

  it('iguales aunque cambie el formato (5 == 5.0 == 5.00)', () => {
    expect(mismosValores(guardada, datos('5.00', '1.00', '1.25', '1.50'))).toBe(true);
    expect(mismosValores(guardada, datos('5', '1', '1.25', '1.5'))).toBe(true);
    expect(mismosValores(guardada, datos('5.0', '1.0', '1.25', '1.50'))).toBe(true);
  });

  it('basta un valor distinto (aunque sea por 0.01) para que no sean iguales', () => {
    expect(mismosValores(guardada, datos('5.01', '1.00', '1.25', '1.50'))).toBe(false);
    expect(mismosValores(guardada, datos('5.00', '1.01', '1.25', '1.50'))).toBe(false);
    expect(mismosValores(guardada, datos('5.00', '1.00', '1.26', '1.50'))).toBe(false);
    expect(mismosValores(guardada, datos('5.00', '1.00', '1.25', '1.51'))).toBe(false);
  });
});

describe('limpieza de las versiones de prueba de newman (resumen)', () => {
  it('los valores marca son válidos para la API y no se confunden con una tarifa real', () => {
    const {
      costoManoObraHora,
      factorComplejidadBaja,
      factorComplejidadMedia,
      factorComplejidadAlta,
    } = CONFIGURACION_NEWMAN;
    expect(
      cuerpo.parse({
        costoManoObraHora,
        factores: {
          BAJA: factorComplejidadBaja,
          MEDIA: factorComplejidadMedia,
          ALTA: factorComplejidadAlta,
        },
      }).costoManoObraHora,
    ).toBe('9876.54');
  });

  it('describe la simulación, el borrado y la restauración', () => {
    expect(
      describirConfiguraciones({ encontradas: 2, borradas: 0, restaurada: false }, true),
    ).toEqual([
      'Versiones de prueba de la configuración de precios encontradas: 2',
      'SIMULACIÓN: se borrarían 2 versiones de prueba. No se ha borrado nada.',
    ]);
    expect(
      describirConfiguraciones({ encontradas: 1, borradas: 1, restaurada: true }, false),
    ).toEqual([
      'Versiones de prueba de la configuración de precios encontradas: 1',
      'La configuración vigente era de prueba: se restauraron los valores de la última versión real.',
      'Borradas: 1 versiones de prueba de la configuración de precios.',
    ]);
  });
});
