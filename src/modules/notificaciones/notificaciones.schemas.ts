import { z } from 'zod';

import {
  booleanoDeQuery,
  enteroDeQuery,
  esquemaPaginacion,
  esquemaParamsId,
} from '../../shared/utils/consultas.js';
import { conCuerpoPorDefecto, cuerpoEstricto } from '../../shared/utils/esquemas.js';

/** Validación de entrada de los avisos (6.1, RF-20; RNF-04). */

const sinCuerpo = conCuerpoPorDefecto(cuerpoEstricto({}, 'ningún campo (no envíes cuerpo)'));

/** GET /notificaciones?soloNoLeidas&pagina&porPagina */
export const esquemasListar = {
  query: z.object({
    soloNoLeidas: booleanoDeQuery('soloNoLeidas').transform((valor) => valor ?? false),
    ...esquemaPaginacion,
  }),
};
export type FiltroNotificaciones = z.output<typeof esquemasListar.query>;

/** PATCH /notificaciones/:id/leida (sin cuerpo). */
export const esquemasMarcarLeida = { params: esquemaParamsId, body: sinCuerpo };

/** PATCH /notificaciones/leidas (sin cuerpo). */
export const esquemasMarcarTodas = { body: sinCuerpo };

export const LIMITE_PENDIENTES_MAXIMO = 50;

/** GET /admin/notificaciones?limite */
export const esquemasPendientesAdmin = {
  query: z.object({
    limite: enteroDeQuery('limite', LIMITE_PENDIENTES_MAXIMO).default(20),
  }),
};
