import { z } from 'zod';

import { esquemaPaginacion, esquemaParamsId } from '../../shared/utils/consultas.js';
import { conCuerpoPorDefecto, cuerpoEstricto } from '../../shared/utils/esquemas.js';
import { crearEsquemaDecimal, crearEsquemaPrecio } from '../../shared/utils/precio.js';

/**
 * Validación de entrada de las cotizaciones (RF-06, RF-09, RF-11; RNF-04).
 * Todo se valida en el servidor aunque la app ya lo valide.
 */

/** Máximo de unidades de un encargo (límite razonable para un taller artesanal). */
export const CANTIDAD_MAXIMA = 100;
export const DETALLES_MIN = 10;
export const DETALLES_MAX = 2000;
export const OBSERVACIONES_MAX = 1000;
/** Máximo de materiales elegidos (el mismo que admite una receta). */
export const MATERIALES_MAXIMO = 50;

export const COMPLEJIDADES = ['BAJA', 'MEDIA', 'ALTA'] as const;
export const ESTADOS_COTIZACION = ['PENDIENTE', 'ENVIADA', 'ACEPTADA', 'RECHAZADA'] as const;
export type Complejidad = (typeof COMPLEJIDADES)[number];
export type EstadoCotizacion = (typeof ESTADOS_COTIZACION)[number];

const MENSAJE_CANTIDAD = `La cantidad debe ser un número entero entre 1 y ${CANTIDAD_MAXIMA}`;

const medida = (campo: string) =>
  crearEsquemaDecimal(campo, { maximo: '99999.99' }).nullable().optional();

const camposComunes = {
  servicioId: z.uuid({ error: 'El servicio es obligatorio y debe ser un id válido' }),
  complejidad: z.enum(COMPLEJIDADES, {
    error: 'La complejidad es obligatoria y debe ser BAJA, MEDIA o ALTA',
  }),
  cantidad: z
    .number({ error: MENSAJE_CANTIDAD })
    .int(MENSAJE_CANTIDAD)
    .min(1, MENSAJE_CANTIDAD)
    .max(CANTIDAD_MAXIMA, MENSAJE_CANTIDAD),
  anchoCm: medida('El ancho en cm'),
  altoCm: medida('El alto en cm'),
  /**
   * Materiales elegidos entre los habituales del servicio (RF-06). Opcional: sin él se usan todos
   * los de la receta. Las cantidades SIEMPRE salen de la receta.
   */
  materialIds: z
    .array(z.uuid({ error: 'Cada material debe ser un id válido' }), {
      error: 'Los materiales deben ser una lista de ids',
    })
    .min(1, 'Elige al menos un material')
    .max(MATERIALES_MAXIMO, `No se pueden elegir más de ${MATERIALES_MAXIMO} materiales`)
    .refine((ids) => new Set(ids).size === ids.length, 'No repitas materiales')
    .optional(),
};

const detalles = z
  .string({
    error: (issue) =>
      issue.input === undefined
        ? 'Los detalles del diseño son obligatorios'
        : 'Los detalles del diseño deben ser un texto',
  })
  .trim()
  .min(DETALLES_MIN, `Los detalles del diseño deben tener al menos ${DETALLES_MIN} caracteres`)
  .max(DETALLES_MAX, `Los detalles del diseño no pueden superar ${DETALLES_MAX} caracteres`);

const PERMITIDOS =
  'servicioId, complejidad, cantidad, anchoCm, altoCm, materialIds y detallesDiseno';

/** Calcular sin guardar (público): los detalles del diseño son opcionales y no se usan. */
export const esquemasCalcular = {
  body: conCuerpoPorDefecto(
    cuerpoEstricto({ ...camposComunes, detallesDiseno: detalles.optional() }, PERMITIDOS),
  ),
};

/** Guardar la cotización (cliente): los detalles del diseño son obligatorios (RF-06). */
export const esquemasCrear = {
  body: conCuerpoPorDefecto(
    cuerpoEstricto({ ...camposComunes, detallesDiseno: detalles }, PERMITIDOS),
  ),
};

export type DatosCalculo = z.output<typeof esquemasCalcular.body>;
export type DatosCrear = z.output<typeof esquemasCrear.body>;

const estado = z
  .enum(ESTADOS_COTIZACION, {
    error: 'El estado debe ser PENDIENTE, ENVIADA, ACEPTADA o RECHAZADA',
  })
  .optional();

export const esquemasListar = {
  query: z.object({ ...esquemaPaginacion, estado }),
};
export type FiltroListado = z.output<typeof esquemasListar.query>;

export const esquemasId = { params: esquemaParamsId };

/** Enviar la cotización al cliente (administradora, RF-11, RN-01). */
export const esquemasEnviar = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        precioFinal: crearEsquemaPrecio('El precio final').nullable().optional(),
        observacionesAdmin: z
          .string({ error: 'Las observaciones deben ser un texto o null' })
          .trim()
          .max(
            OBSERVACIONES_MAX,
            `Las observaciones no pueden superar ${OBSERVACIONES_MAX} caracteres`,
          )
          .nullable()
          .optional()
          .transform((valor) => (valor === '' || valor === undefined ? null : valor)),
      },
      'precioFinal y observacionesAdmin',
    ),
  ),
};
export type DatosEnviar = z.output<typeof esquemasEnviar.body>;
