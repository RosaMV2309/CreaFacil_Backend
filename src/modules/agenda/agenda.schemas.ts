import { z } from 'zod';

import { conCuerpoPorDefecto, cuerpoEstricto } from '../../shared/utils/esquemas.js';
import { esFechaDeCalendario } from '../solicitudes/solicitudes.schemas.js';

/**
 * Validación de entrada de la agenda (RF-15, RF-17; RNF-04). Fechas = DÍAS `AAAA-MM-DD`
 * (días de Ecuador, como las fechas de los pedidos y solicitudes).
 */

/** Rango máximo que se puede comprobar en POST /admin/agenda/comprobar (dos años + 1 día). */
export const RANGO_MAXIMO_COMPROBAR_DIAS = 731;

function fecha(campo: string) {
  const mensaje = `${campo} debe tener el formato AAAA-MM-DD (por ejemplo 2027-01-15)`;
  return z
    .string({
      error: (issue) => (issue.input === undefined ? `${campo} es obligatoria` : mensaje),
    })
    .trim()
    .refine(esFechaDeCalendario, mensaje);
}

const dias = (desde: string, hasta: string) =>
  Math.round((Date.parse(hasta) - Date.parse(desde)) / 86_400_000) + 1;

/** GET /admin/agenda?desde&hasta&incluirEntregados (RF-15, RF-19). */
export const esquemasAgenda = {
  query: z
    .object({
      desde: fecha('desde'),
      hasta: fecha('hasta'),
      incluirEntregados: z
        .enum(['true', 'false'], { error: 'incluirEntregados debe ser true o false' })
        .optional()
        .transform((valor) => valor === 'true'),
    })
    .superRefine((filtro, ctx) => {
      if (filtro.hasta < filtro.desde) {
        ctx.addIssue({
          code: 'custom',
          path: ['hasta'],
          message: 'hasta no puede ser anterior a desde',
        });
      }
    }),
};
export type FiltroAgenda = z.output<typeof esquemasAgenda.query>;

/** POST /admin/agenda/comprobar (RF-17): ¿se cruza este rango con otros trabajos? */
export const esquemasComprobar = {
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        fechaInicio: fecha('La fecha de inicio'),
        fechaEntregaPrevista: fecha('La fecha de entrega prevista'),
        pedidoIdExcluir: z
          .uuid({ error: 'pedidoIdExcluir debe ser un id válido' })
          .nullable()
          .optional(),
      },
      'fechaInicio, fechaEntregaPrevista y pedidoIdExcluir',
    ).superRefine((datos, ctx) => {
      if (datos.fechaEntregaPrevista < datos.fechaInicio) {
        ctx.addIssue({
          code: 'custom',
          path: ['fechaEntregaPrevista'],
          message: 'La fecha de entrega prevista no puede ser anterior a la fecha de inicio.',
        });
      } else if (
        dias(datos.fechaInicio, datos.fechaEntregaPrevista) > RANGO_MAXIMO_COMPROBAR_DIAS
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['fechaEntregaPrevista'],
          message: `El rango no puede superar ${String(RANGO_MAXIMO_COMPROBAR_DIAS)} días.`,
        });
      }
    }),
  ),
};
export type DatosComprobar = z.output<typeof esquemasComprobar.body>;
