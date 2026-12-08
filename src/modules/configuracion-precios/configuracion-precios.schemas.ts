import { z } from 'zod';

import { conCuerpoPorDefecto, cuerpoEstricto } from '../../shared/utils/esquemas.js';
import { aCentesimas, crearEsquemaDecimal } from '../../shared/utils/precio.js';

/**
 * Validación de la configuración de precios (RF-08; RNF-04). Todo se valida como TEXTO (sin float):
 * - costoManoObraHora: mayor que 0 y hasta {@link TARIFA_MAXIMA}, con 2 decimales como máximo.
 * - factores BAJA, MEDIA y ALTA: entre {@link FACTOR_MINIMO} y {@link FACTOR_MAXIMO}, con 2 decimales
 *   como máximo, y en orden BAJA ≤ MEDIA ≤ ALTA (un diseño más complejo nunca puede costar menos).
 */

export const TARIFA_MAXIMA = '9999.99';
export const FACTOR_MINIMO = '0.50';
export const FACTOR_MAXIMO = '5.00';
export const NIVELES = ['BAJA', 'MEDIA', 'ALTA'] as const;
export type Nivel = (typeof NIVELES)[number];

export const MENSAJE_FACTORES_OBLIGATORIOS =
  'Los factores son obligatorios: { "BAJA": "1.00", "MEDIA": "1.25", "ALTA": "1.50" }';
export const MENSAJE_FACTORES_TIPO = 'factores debe ser un objeto con BAJA, MEDIA y ALTA';
export const MENSAJE_ORDEN_MEDIA = 'El factor MEDIA no puede ser menor que el factor BAJA';
export const MENSAJE_ORDEN_ALTA = 'El factor ALTA no puede ser menor que el factor MEDIA';

const factor = (nivel: Nivel) =>
  crearEsquemaDecimal(`El factor de complejidad ${nivel}`, {
    minimo: FACTOR_MINIMO,
    maximo: FACTOR_MAXIMO,
  });

const factores = z
  .strictObject(
    { BAJA: factor('BAJA'), MEDIA: factor('MEDIA'), ALTA: factor('ALTA') },
    {
      error: (issue) => {
        if (issue.code === 'unrecognized_keys') {
          return 'Este campo no está permitido: solo BAJA, MEDIA y ALTA';
        }
        return issue.input === undefined ? MENSAJE_FACTORES_OBLIGATORIOS : MENSAJE_FACTORES_TIPO;
      },
    },
  )
  .superRefine(({ BAJA, MEDIA, ALTA }, ctx) => {
    // Comparación exacta en centésimas (enteros), nunca con float.
    if (aCentesimas(BAJA) > aCentesimas(MEDIA)) {
      ctx.addIssue({ code: 'custom', path: ['MEDIA'], message: MENSAJE_ORDEN_MEDIA });
    }
    if (aCentesimas(MEDIA) > aCentesimas(ALTA)) {
      ctx.addIssue({ code: 'custom', path: ['ALTA'], message: MENSAJE_ORDEN_ALTA });
    }
  });

/** `POST /admin/configuracion-precios`: crea una versión NUEVA (nunca se edita una existente). */
export const esquemasCrearConfiguracion = {
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        costoManoObraHora: crearEsquemaDecimal('El costo de mano de obra por hora', {
          maximo: TARIFA_MAXIMA,
        }),
        factores,
      },
      'costoManoObraHora y factores',
    ),
  ),
};

export type DatosConfiguracion = z.output<typeof esquemasCrearConfiguracion.body>;
