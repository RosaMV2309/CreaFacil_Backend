/**
 * Depuración de versiones de precios, opción A (RF-08): reglas puras, argumentos y formato.
 * La parte con base de datos está en tests/integracion/depuracion-versiones.integracion.test.ts.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  describirConexion,
  describirDepuracion,
  ejecutarDepuracionCli,
  ErrorDepuracion,
  leerModo,
  planificarDepuracion,
  type VersionDepurable,
} from '../src/modules/configuracion-precios/depuracion-versiones.js';
import type { PrismaClient } from '../src/shared/database/prisma.js';

const T = (minuto: number) => new Date(Date.UTC(2026, 11, 1, 10, minuto));

function version(
  id: string,
  minuto: number,
  opciones: Partial<VersionDepurable> & { cerradaEn?: number | null } = {},
): VersionDepurable {
  const { cerradaEn = minuto + 1, ...resto } = opciones;
  return {
    id,
    costoManoObraHora: '5.00',
    factorBaja: '1.00',
    factorMedia: '1.25',
    factorAlta: '1.50',
    vigenteDesde: T(minuto),
    vigenteHasta: cerradaEn === null ? null : T(cerradaEn),
    createdAt: T(minuto),
    cotizaciones: 0,
    ...resto,
  };
}

describe('planificarDepuracion (opción A)', () => {
  it('borra las cerradas idénticas a la siguiente y sin cotizaciones; nunca la vigente', () => {
    const plan = planificarDepuracion([
      version('c-vigente', 3, { cerradaEn: null }),
      version('a-dup', 1),
      version('b-dup', 2),
    ]);
    expect(plan.map((d) => [d.version.id, d.accion, d.motivo])).toEqual([
      ['a-dup', 'BORRAR', 'idéntica a la siguiente y sin cotizaciones'],
      ['b-dup', 'BORRAR', 'idéntica a la siguiente y sin cotizaciones'],
      ['c-vigente', 'CONSERVAR', 'vigente'],
    ]);
  });

  it('conserva las que tienen cotizaciones, las distintas y la última cerrada sin siguiente', () => {
    const plan = planificarDepuracion([
      version('a', 1, { cotizaciones: 2 }),
      version('b', 2, { factorAlta: '1.60' }),
      version('c', 3),
      version('d', 4, { costoManoObraHora: '6.00' }),
    ]);
    expect(plan.map((d) => d.motivo)).toEqual([
      'tiene cotizaciones',
      'distinta de la siguiente',
      'distinta de la siguiente',
      'sin versión siguiente',
    ]);
    expect(plan.every((d) => d.accion === 'CONSERVAR')).toBe(true);
  });

  it('desempata por createdAt y por id cuando vigenteDesde coincide', () => {
    const plan = planificarDepuracion([
      version('z', 1, { createdAt: T(0) }),
      version('y', 1, { createdAt: T(0), cerradaEn: null }),
      version('x', 1, { createdAt: T(5) }),
    ]);
    expect(plan.map((d) => d.version.id)).toEqual(['y', 'z', 'x']);
  });

  it('cada valor cuenta: un factor distinto basta para conservar', () => {
    for (const campo of ['factorBaja', 'factorMedia'] as const) {
      const plan = planificarDepuracion([
        version('a', 1, { [campo]: '0.90' }),
        version('b', 2, { cerradaEn: null }),
      ]);
      expect(plan[0]?.accion).toBe('CONSERVAR');
    }
  });
});

describe('leerModo', () => {
  it('acepta exactamente uno de --simular o --aplicar', () => {
    expect(leerModo(['--simular'])).toBe('simular');
    expect(leerModo(['--aplicar'])).toBe('aplicar');
  });
  it.each([[[]], [['--simular', '--aplicar']], [['--borrar']], [['--simular', 'x']]])(
    'rechaza %j',
    (argumentos) => {
      expect(() => leerModo(argumentos)).toThrow(ErrorDepuracion);
    },
  );
});

describe('describirDepuracion', () => {
  const decisiones = planificarDepuracion([
    version('11111111-aaaa', 1),
    version('22222222-bbbb', 2, { cerradaEn: null }),
  ]);
  it('tabla en español con acción, motivo y totales al simular', () => {
    const lineas = describirDepuracion({
      modo: 'simular',
      decisiones,
      aBorrar: 1,
      aConservar: 1,
      borradas: 0,
    });
    expect(lineas[0]).toContain('SIMULACIÓN');
    expect(lineas[2]).toMatch(/^ID\s+\| VIGENTE DESDE/);
    expect(lineas.find((l) => l.startsWith('11111111'))).toMatch(/BORRAR\s+\| idéntica/);
    expect(lineas.find((l) => l.startsWith('22222222'))).toMatch(/— \(vigente\).*CONSERVAR/);
    expect(lineas.at(-1)).toBe('Se borrarían 1 versiones; se conservarían 1.');
  });
  it('en modo aplicar informa de lo borrado', () => {
    const lineas = describirDepuracion({
      modo: 'aplicar',
      decisiones,
      aBorrar: 1,
      aConservar: 1,
      borradas: 1,
    });
    expect(lineas[0]).toContain('APLICAR');
    expect(lineas.at(-1)).toBe('Se borraron 1 versiones; se conservaron 1.');
  });
});

describe('ejecutarDepuracionCli', () => {
  const dependencias = () => ({
    crearPrisma: vi.fn<(url: string) => PrismaClient>(),
    escribir: vi.fn<(linea: string) => void>(),
    escribirError: vi.fn<(linea: string) => void>(),
  });

  it('argumentos inválidos: código 1 sin conectar a la base de datos', async () => {
    for (const argumentos of [[], ['--simular', '--aplicar'], ['--otro']]) {
      const d = dependencias();
      const codigo = await ejecutarDepuracionCli(
        argumentos,
        { DATABASE_URL: 'postgresql://u:secreto@localhost:5432/x' },
        d,
      );
      expect(codigo).toBe(1);
      expect(d.crearPrisma).not.toHaveBeenCalled();
      expect(d.escribirError.mock.calls[0]?.[0]).toContain('depuración de versiones');
    }
  });

  it('sin DATABASE_URL: código 1 sin conectar', async () => {
    const d = dependencias();
    expect(await ejecutarDepuracionCli(['--simular'], {}, d)).toBe(1);
    expect(d.crearPrisma).not.toHaveBeenCalled();
    expect(d.escribirError.mock.calls[0]?.[0]).toContain('Falta DATABASE_URL');
  });

  it('nunca imprime la contraseña de la conexión y desconecta aunque falle', async () => {
    const d = dependencias();
    const desconectar = vi.fn(() => Promise.resolve());
    d.crearPrisma.mockReturnValue({
      configuracionPrecios: { findMany: () => Promise.reject(new Error('caída')) },
      $disconnect: desconectar,
    } as unknown as PrismaClient);
    const codigo = await ejecutarDepuracionCli(
      ['--simular'],
      { DATABASE_URL: 'postgres://u:secreto@db:6543/creafacil' },
      d,
    );
    expect(codigo).toBe(1);
    expect(desconectar).toHaveBeenCalledOnce();
    const todo = [...d.escribir.mock.calls, ...d.escribirError.mock.calls].flat().join('\n');
    expect(todo).toContain('creafacil en db:6543');
    expect(todo).not.toContain('secreto');
  });

  it('describirConexion tolera URL inválidas y puertos por defecto', () => {
    expect(describirConexion('no es url')).toBe('(URL no válida)');
    expect(describirConexion('postgresql://u:p@h/bd')).toBe('bd en h:5432');
  });

  it('un error que no es Error también se informa', async () => {
    const d = dependencias();
    d.crearPrisma.mockImplementation(() => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw 'texto';
    });
    expect(
      await ejecutarDepuracionCli(['--simular'], { DATABASE_URL: 'postgresql://h/bd' }, d),
    ).toBe(1);
    expect(d.escribirError.mock.calls[0]?.[0]).toContain('texto');
  });
});
