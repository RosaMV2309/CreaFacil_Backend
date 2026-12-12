import { z } from 'zod';

import { esquemaPaginacion, esquemaParamsId } from '../../shared/utils/consultas.js';
import {
  alMenosUnCampo,
  conCuerpoPorDefecto,
  cuerpoEstricto,
} from '../../shared/utils/esquemas.js';
import { esquemaPagoSaldoAlEntregar } from '../pagos/pagos.schemas.js';
import { esFechaDeCalendario } from '../solicitudes/solicitudes.schemas.js';

/**
 * Validación de entrada de los pedidos (RF-12, RF-13, RF-14, RF-16; RNF-04).
 * Las fechas son DÍAS (`AAAA-MM-DD`, columnas `date`), igual que la fecha deseada de la 4.1.
 * Las reglas que dependen de «hoy» o del pedido guardado (orden de las fechas, duración dentro
 * del intervalo, transiciones) las aplica el servicio.
 */

export const ESTADOS_PEDIDO = [
  'PENDIENTE',
  'EN_PROCESO',
  'LISTO',
  'ENTREGADO',
  'CANCELADO',
] as const;
export type EstadoPedido = (typeof ESTADOS_PEDIDO)[number];

export const NOTAS_MAX = 2000;
export const COMENTARIO_MAX = 500;
/** Duración máxima de un trabajo: dos años, igual que la antelación máxima de las fechas. */
export const DURACION_MAXIMA_DIAS = 731;

const MENSAJE_ESTADO = 'El estado debe ser PENDIENTE, EN_PROCESO, LISTO, ENTREGADO o CANCELADO';
const MENSAJE_DURACION = `La duración estimada debe ser un número entero de días entre 1 y ${DURACION_MAXIMA_DIAS}`;

/** Fecha `AAAA-MM-DD` real del calendario. `campo` es el sujeto del mensaje. */
function fecha(campo: string) {
  const mensaje = `${campo} debe tener el formato AAAA-MM-DD (por ejemplo 2027-01-15)`;
  return z
    .string({
      error: (issue) => (issue.input === undefined ? `${campo} es obligatoria` : mensaje),
    })
    .trim()
    .refine(esFechaDeCalendario, mensaje);
}

const duracion = z
  .number({ error: MENSAJE_DURACION })
  .int(MENSAJE_DURACION)
  .min(1, MENSAJE_DURACION)
  .max(DURACION_MAXIMA_DIAS, MENSAJE_DURACION);

/** Texto opcional: `""` o `null` → `null`. */
function textoOpcional(campo: string, max: number) {
  return z
    .string({ error: `${campo} debe ser un texto o null` })
    .trim()
    .max(max, `${campo} no puede superar ${max} caracteres`)
    .nullable()
    .optional()
    .transform((valor) => (valor === '' || valor === undefined ? null : valor));
}

/** POST /admin/pedidos: convertir una cotización ACEPTADA en pedido (RF-12, RF-16). */
export const esquemasCrear = {
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        cotizacionId: z.uuid({ error: 'La cotización es obligatoria y debe ser un id válido' }),
        fechaInicio: fecha('La fecha de inicio'),
        fechaEntregaPrevista: fecha('La fecha de entrega prevista'),
        duracionEstimadaDias: duracion.optional(),
        notas: textoOpcional('Las notas', NOTAS_MAX),
        comentario: textoOpcional('El comentario', COMENTARIO_MAX),
      },
      'cotizacionId, fechaInicio, fechaEntregaPrevista, duracionEstimadaDias, notas y comentario',
    ),
  ),
};
export type DatosCrearPedido = z.output<typeof esquemasCrear.body>;

/** PATCH /admin/pedidos/:id/estado (RF-13). */
export const esquemasCambiarEstado = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        estado: z.enum(ESTADOS_PEDIDO, {
          error: (issue) =>
            issue.input === undefined ? 'El estado nuevo es obligatorio' : MENSAJE_ESTADO,
        }),
        comentario: textoOpcional('El comentario', COMENTARIO_MAX),
        // Pagos (v1.1, d4): pago final al registrar la entrega, en la misma transacción.
        pagoSaldo: esquemaPagoSaldoAlEntregar.optional(),
      },
      'estado, comentario y pagoSaldo',
    ).superRefine((datos, ctx) => {
      if (datos.pagoSaldo !== undefined && datos.estado !== 'ENTREGADO') {
        ctx.addIssue({
          code: 'custom',
          path: ['pagoSaldo'],
          message: 'El pago final solo se indica al pasar el pedido a ENTREGADO',
        });
      }
    }),
  ),
};
export type DatosCambiarEstado = z.output<typeof esquemasCambiarEstado.body>;

/** PATCH /admin/pedidos/:id: fechas, duración y notas. El precio acordado NUNCA se edita (RN-02). */
export const esquemasEditar = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        fechaInicio: fecha('La fecha de inicio').optional(),
        fechaEntregaPrevista: fecha('La fecha de entrega prevista').optional(),
        duracionEstimadaDias: duracion.optional(),
        // Aquí `undefined` (no enviado) y `null` (borrar) son distintos.
        notas: z
          .string({ error: 'Las notas deben ser un texto o null' })
          .trim()
          .max(NOTAS_MAX, `Las notas no pueden superar ${NOTAS_MAX} caracteres`)
          .nullable()
          .optional()
          .transform((valor) => (valor === '' ? null : valor)),
      },
      'fechaInicio, fechaEntregaPrevista, duracionEstimadaDias y notas (el precio acordado no se puede cambiar)',
    ).refine(alMenosUnCampo, {
      message:
        'Envía al menos un campo: fechaInicio, fechaEntregaPrevista, duracionEstimadaDias o notas',
    }),
  ),
};
export type DatosEditarPedido = z.output<typeof esquemasEditar.body>;

const estadoFiltro = z.enum(ESTADOS_PEDIDO, { error: MENSAJE_ESTADO }).optional();

/** GET /pedidos (cliente). */
export const esquemasListarCliente = {
  query: z.object({ ...esquemaPaginacion, estado: estadoFiltro }),
};
export type FiltroPedidosCliente = z.output<typeof esquemasListarCliente.query>;

/** GET /admin/pedidos: estado y rango opcional de la fecha de entrega prevista (incluido). */
export const esquemasListarAdmin = {
  query: z
    .object({
      ...esquemaPaginacion,
      estado: estadoFiltro,
      entregaDesde: fecha('entregaDesde').optional(),
      entregaHasta: fecha('entregaHasta').optional(),
    })
    .superRefine((filtro, ctx) => {
      if (filtro.entregaDesde && filtro.entregaHasta && filtro.entregaHasta < filtro.entregaDesde) {
        ctx.addIssue({
          code: 'custom',
          path: ['entregaHasta'],
          message: 'entregaHasta no puede ser anterior a entregaDesde',
        });
      }
    }),
};
export type FiltroPedidosAdmin = z.output<typeof esquemasListarAdmin.query>;

export const esquemasId = { params: esquemaParamsId };
