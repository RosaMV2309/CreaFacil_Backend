import { z } from 'zod';

/**
 * Importes exactos en dólares (RF-07, RF-08; formato acordado en la Fase 2 · 2.1).
 * - Se ACEPTAN como número JSON (`0.75`) o texto (`"0.75"`), con como máximo 2 decimales, punto
 *   decimal, mayores que 0 y hasta {@link PRECIO_MAXIMO}.
 * - NUNCA se redondean en silencio: `0.1 + 0.2` de JavaScript (`0.30000000000000004`) es un 400.
 * - Se validan y normalizan como TEXTO (sin float) y se guardan en `Decimal(12, 2)`.
 * - Se DEVUELVEN siempre como texto con 2 decimales (`"0.75"`, `"12.50"`).
 */

export const PRECIO_MAXIMO = '99999.99';

/** Mensajes de un importe; `campo` es el sujeto: «El precio unitario», «El precio base referencial». */
export function mensajesPrecio(campo: string, maximo: string = PRECIO_MAXIMO) {
  return {
    formato:
      `${campo} debe ser un número positivo con hasta 2 decimales y como máximo ${maximo} ` +
      '(usa punto decimal, por ejemplo 0.75 o "0.75")',
    cero: `${campo} debe ser mayor que 0`,
    obligatorio: `${campo} es obligatorio`,
    tipo: `${campo} debe ser un número o un texto como "0.75"`,
  };
}

/** Mensaje de un decimal con mínimo y máximo, p. ej. un factor de complejidad (0.50 a 5.00). */
export function mensajeRango(campo: string, minimo: string, maximo: string): string {
  return (
    `${campo} debe ser un número entre ${minimo} y ${maximo} con hasta 2 decimales ` +
    '(usa punto decimal, por ejemplo 1.25 o "1.25")'
  );
}

/**
 * Decimal YA normalizado («12.50») → centésimas como entero exacto (`1250n`), sin float.
 * Sirve para comparar importes y factores. Función pura.
 */
export function aCentesimas(texto: string): bigint {
  const [entera = '0', decimales = ''] = texto.split('.');
  return BigInt(entera) * 100n + BigInt(decimales.padEnd(2, '0').slice(0, 2));
}

export interface LimitesDecimal {
  /** Máximo admitido, con 2 decimales («9999.99»). Fija también las cifras enteras permitidas. */
  readonly maximo: string;
  /** Mínimo admitido (incluido). Sin él, el valor solo tiene que ser mayor que 0. */
  readonly minimo?: string;
}

/**
 * Normaliza un precio YA validado a texto con 2 decimales, solo con operaciones de texto
 * (sin float): «7» → «7.00», «0.5» → «0.50», «007.25» → «7.25». Función pura.
 */
export function normalizarPrecio(texto: string): string {
  const [entera = '0', decimales = ''] = texto.split('.');
  const sinCeros = entera.replace(/^0+(?=\d)/, '');
  return `${sinCeros}.${decimales.padEnd(2, '0')}`;
}

/**
 * Decimal positivo con 2 decimales como máximo (número o texto → texto normalizado «x.xx»),
 * validado SOLO con texto y enteros (sin float) y sin redondear nunca.
 * - Sin `minimo`: mayor que 0 y hasta `maximo` (mensajes de {@link mensajesPrecio}).
 * - Con `minimo`: entre `minimo` y `maximo`, ambos incluidos (mensaje de {@link mensajeRango}).
 */
export function crearEsquemaDecimal(campo: string, { maximo, minimo }: LimitesDecimal) {
  const mensajes = mensajesPrecio(campo, maximo);
  const fueraDeRango =
    minimo === undefined ? mensajes.formato : mensajeRango(campo, minimo, maximo);
  const [enteros = ''] = maximo.split('.');
  const formato = new RegExp(`^\\d{1,${String(enteros.length)}}(\\.\\d{1,2})?$`);
  const tope = aCentesimas(maximo);
  return z
    .union([z.number(), z.string()], {
      error: (issue) => (issue.input === undefined ? mensajes.obligatorio : mensajes.tipo),
    })
    .transform((valor, ctx) => {
      // String(número) da la representación más corta que identifica al número en JavaScript:
      // 0.75 → "0.75", pero 0.1 + 0.2 → "0.30000000000000004" y 1e21 → "1e+21" (ambos se rechazan).
      const texto = typeof valor === 'number' ? String(valor) : valor.trim();
      if (!formato.test(texto)) {
        ctx.addIssue({ code: 'custom', message: fueraDeRango });
        return z.NEVER;
      }
      const normalizado = normalizarPrecio(texto);
      const centesimas = aCentesimas(normalizado);
      if (minimo === undefined && centesimas === 0n) {
        ctx.addIssue({ code: 'custom', message: mensajes.cero });
        return z.NEVER;
      }
      if (centesimas > tope || (minimo !== undefined && centesimas < aCentesimas(minimo))) {
        ctx.addIssue({ code: 'custom', message: fueraDeRango });
        return z.NEVER;
      }
      return normalizado;
    });
}

/** Importe: número o texto → texto normalizado «x.xx» (mayor que 0 y hasta {@link PRECIO_MAXIMO}). */
export function crearEsquemaPrecio(campo: string) {
  return crearEsquemaDecimal(campo, { maximo: PRECIO_MAXIMO });
}
