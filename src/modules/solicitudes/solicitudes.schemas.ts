import { z } from 'zod';

import { esquemaPaginacion, esquemaParamsId } from '../../shared/utils/consultas.js';
import { conCuerpoPorDefecto, cuerpoEstricto } from '../../shared/utils/esquemas.js';
import { crearEsquemaDecimal, crearEsquemaPrecio } from '../../shared/utils/precio.js';
import {
  CANTIDAD_MAXIMA,
  COMPLEJIDADES,
  type Complejidad,
  MATERIALES_MAXIMO,
  OBSERVACIONES_MAX,
} from '../cotizaciones/cotizaciones.schemas.js';

/**
 * Validación de entrada de las solicitudes (RF-10, RF-11, RF-21; RNF-04).
 *
 * `POST /solicitudes` admite `multipart/form-data` (con imágenes) o JSON (sin imágenes). En
 * multipart TODOS los campos llegan como texto: aquí se convierten (cantidad «2» → 2, materialIds
 * repetido o único → lista, campo vacío → no enviado) antes de aplicar las mismas reglas que
 * `POST /cotizaciones`.
 */

export const DESCRIPCION_MIN = 10;
export const DESCRIPCION_MAX = 2000;
export const ESTADOS_SOLICITUD = ['PENDIENTE', 'ENVIADA', 'ACEPTADA', 'RECHAZADA'] as const;
export type EstadoSolicitud = (typeof ESTADOS_SOLICITUD)[number];

export const MENSAJE_FECHA_FORMATO =
  'La fecha deseada es obligatoria y debe tener el formato AAAA-MM-DD (por ejemplo 2027-01-15)';
export const MENSAJE_COMPLEJIDAD_PARA_COTIZAR =
  'Indica la complejidad para incluir la cotización (o no envíes cantidad, medidas ni materiales)';

const MENSAJE_CANTIDAD = `La cantidad debe ser un número entero entre 1 y ${CANTIDAD_MAXIMA}`;

/** En un formulario multipart un campo vacío equivale a «no enviado». */
const vacioANoEnviado = (valor: unknown) =>
  typeof valor === 'string' && valor.trim() === '' ? undefined : valor;

/** «2» → 2 (multipart). Otros textos se dejan tal cual para que fallen con el mensaje propio. */
const textoANumero = (valor: unknown) => {
  const limpio = vacioANoEnviado(valor);
  return typeof limpio === 'string' && /^-?\d+(\.\d+)?$/.test(limpio.trim())
    ? Number(limpio.trim())
    : limpio;
};

/** Un id suelto (un solo campo en multipart) → lista de un elemento. */
const unoALista = (valor: unknown) => {
  const limpio = vacioANoEnviado(valor);
  return typeof limpio === 'string' ? [limpio] : limpio;
};

/** ¿«AAAA-MM-DD» es una fecha real del calendario (sin 2027-02-30)? Función pura. */
export function esFechaDeCalendario(texto: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) {
    return false;
  }
  const fecha = new Date(`${texto}T00:00:00.000Z`);
  return !Number.isNaN(fecha.getTime()) && fecha.toISOString().slice(0, 10) === texto;
}

const medida = (campo: string) =>
  z.preprocess(
    vacioANoEnviado,
    crearEsquemaDecimal(campo, { maximo: '99999.99' }).nullable().optional(),
  );

const campos = {
  servicioId: z.uuid({ error: 'El servicio es obligatorio y debe ser un id válido' }),
  descripcion: z
    .string({
      error: (issue) =>
        issue.input === undefined
          ? 'La descripción del trabajo es obligatoria'
          : 'La descripción del trabajo debe ser un texto',
    })
    .trim()
    .min(
      DESCRIPCION_MIN,
      `La descripción del trabajo debe tener al menos ${DESCRIPCION_MIN} caracteres`,
    )
    .max(
      DESCRIPCION_MAX,
      `La descripción del trabajo no puede superar ${DESCRIPCION_MAX} caracteres`,
    ),
  fechaDeseada: z
    .string({ error: MENSAJE_FECHA_FORMATO })
    .trim()
    .refine(esFechaDeCalendario, MENSAJE_FECHA_FORMATO),
  // Datos de la cotización (opcionales; solo para servicios cotizables, RF-06).
  complejidad: z.preprocess(
    vacioANoEnviado,
    z.enum(COMPLEJIDADES, { error: 'La complejidad debe ser BAJA, MEDIA o ALTA' }).optional(),
  ),
  cantidad: z.preprocess(
    textoANumero,
    z
      .number({ error: MENSAJE_CANTIDAD })
      .int(MENSAJE_CANTIDAD)
      .min(1, MENSAJE_CANTIDAD)
      .max(CANTIDAD_MAXIMA, MENSAJE_CANTIDAD)
      .optional(),
  ),
  anchoCm: medida('El ancho en cm'),
  altoCm: medida('El alto en cm'),
  materialIds: z.preprocess(
    unoALista,
    z
      .array(z.uuid({ error: 'Cada material debe ser un id válido' }), {
        error: 'Los materiales deben ser una lista de ids',
      })
      .min(1, 'Elige al menos un material')
      .max(MATERIALES_MAXIMO, `No se pueden elegir más de ${MATERIALES_MAXIMO} materiales`)
      .refine((ids) => new Set(ids).size === ids.length, 'No repitas materiales')
      .optional(),
  ),
};

const PERMITIDOS =
  'servicioId, descripcion, fechaDeseada, complejidad, cantidad, anchoCm, altoCm, materialIds e imagenes (archivos)';

/** El cuerpo de multer no tiene prototipo: se copia a un objeto normal antes de validarlo. */
const aObjetoNormal = (valor: unknown) =>
  typeof valor === 'object' && valor !== null && !Array.isArray(valor) ? { ...valor } : valor;

export interface DatosCotizacionSolicitud {
  readonly complejidad: Complejidad;
  readonly cantidad: number;
  readonly anchoCm: string | null;
  readonly altoCm: string | null;
  readonly materialIds?: string[];
}

export const esquemasCrear = {
  body: z.preprocess(
    aObjetoNormal,
    conCuerpoPorDefecto(
      cuerpoEstricto(campos, PERMITIDOS)
        .superRefine((datos, ctx) => {
          const conDatos =
            datos.cantidad !== undefined ||
            (datos.anchoCm ?? null) !== null ||
            (datos.altoCm ?? null) !== null ||
            datos.materialIds !== undefined;
          if (conDatos && datos.complejidad === undefined) {
            ctx.addIssue({
              code: 'custom',
              path: ['complejidad'],
              message: MENSAJE_COMPLEJIDAD_PARA_COTIZAR,
            });
          }
        })
        .transform(({ servicioId, descripcion, fechaDeseada, complejidad, ...resto }) => ({
          servicioId,
          descripcion,
          fechaDeseada,
          cotizacion:
            complejidad === undefined
              ? null
              : ({
                  complejidad,
                  cantidad: resto.cantidad ?? 1,
                  anchoCm: resto.anchoCm ?? null,
                  altoCm: resto.altoCm ?? null,
                  ...(resto.materialIds ? { materialIds: resto.materialIds } : {}),
                } satisfies DatosCotizacionSolicitud),
        })),
    ),
  ),
};
export type DatosCrearSolicitud = z.output<typeof esquemasCrear.body>;

export const esquemasListar = {
  query: z.object({
    ...esquemaPaginacion,
    estado: z
      .enum(ESTADOS_SOLICITUD, {
        error: 'El estado debe ser PENDIENTE, ENVIADA, ACEPTADA o RECHAZADA',
      })
      .optional(),
  }),
};
export type FiltroSolicitudes = z.output<typeof esquemasListar.query>;

export const esquemasId = { params: esquemaParamsId };

/** La administradora responde con precio una solicitud SIN cotización (RF-11, RN-01). */
export const esquemasResponder = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        precioFinal: crearEsquemaPrecio('El precio final'),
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
        complejidad: z
          .enum(COMPLEJIDADES, { error: 'La complejidad debe ser BAJA, MEDIA o ALTA' })
          .default('MEDIA'),
      },
      'precioFinal, observacionesAdmin y complejidad',
    ),
  ),
};
export type DatosResponder = z.output<typeof esquemasResponder.body>;

export const MENSAJE_ENLACE_INVALIDO = 'El enlace de la imagen no es válido o ha caducado.';

/** Enlace temporal de una imagen privada guardada en el disco del servidor. */
export const esquemasImagenPrivada = {
  params: z.object({ imagenId: z.uuid({ error: MENSAJE_ENLACE_INVALIDO }) }),
  query: z.object({
    caduca: z
      .string({ error: MENSAJE_ENLACE_INVALIDO })
      .regex(/^\d{1,12}$/, MENSAJE_ENLACE_INVALIDO)
      .transform(Number),
    firma: z
      .string({ error: MENSAJE_ENLACE_INVALIDO })
      .regex(/^[\w-]{43}$/, MENSAJE_ENLACE_INVALIDO),
  }),
};
