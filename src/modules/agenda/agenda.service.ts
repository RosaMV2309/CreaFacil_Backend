import { AppError } from '../../shared/errors/index.js';
import {
  type AvisoAgenda,
  construirAgenda,
  detectarCruces,
  type EventoAgenda,
  type OpcionesClasificacion,
  type Rango,
} from './agenda.calculo.js';
import type { AgendaRepository } from './agenda.repository.js';
import type { DatosComprobar, FiltroAgenda } from './agenda.schemas.js';

/**
 * Reglas de la agenda (RF-15, RF-17, RF-18, RF-19, RN-03, RN-04, RN-06 propuesta).
 *
 * - RF-15 / RN-03: los pedidos aceptados aparecen en sus fechas previstas (inicio → entrega).
 * - RN-06 (PROPUESTA del borrador DERCAS v1.1, configurable con AGENDA_EXIGIR_ANTICIPO): un pedido
 *   activo solo ocupa la agenda (CONFIRMADO) con el anticipo confirmado; si no, es TENTATIVO.
 * - RF-19: las solicitudes PENDIENTE o ENVIADA sin pedido son TENTATIVAS en su fecha deseada; las
 *   ACEPTADAS sin pedido también (codigoTentativo ACEPTADA_SIN_PEDIDO) hasta que se convierten.
 * - RF-17 / RF-18 / RN-04: el aviso de cruces informa, nunca bloquea; la encargada decide
 *   (AGENTS.md §8). No hay límite automático de trabajos por día.
 */

export const RANGO_MAXIMO_DIAS_POR_DEFECTO = 93;

export interface VistaAgenda {
  readonly desde: string;
  readonly hasta: string;
  /** RN-06 (propuesta) activa: los pedidos sin anticipo confirmado son tentativos. */
  readonly exigeAnticipo: boolean;
  readonly eventos: EventoAgenda[];
  readonly resumen: {
    readonly confirmados: number;
    readonly tentativos: number;
    readonly entregados: number;
  };
}

/** Lo que necesitan pedidos y pagos para avisar de cruces (RF-18) sin depender del repositorio. */
export interface ComprobadorAgenda {
  comprobar(rango: Rango, pedidoIdExcluir?: string | null): Promise<AvisoAgenda>;
}

export interface AgendaService extends ComprobadorAgenda {
  obtener(filtro: FiltroAgenda): Promise<VistaAgenda>;
  comprobarFechas(datos: DatosComprobar): Promise<AvisoAgenda>;
}

export interface DependenciasAgenda {
  readonly repositorio: AgendaRepository;
  /** RN-06 (propuesta). Por defecto true. */
  readonly exigirAnticipo?: boolean;
  /** Días máximos del rango de GET /admin/agenda. Por defecto 93. */
  readonly rangoMaximoDias?: number;
}

export function crearAgendaService({
  repositorio,
  exigirAnticipo = true,
  rangoMaximoDias = RANGO_MAXIMO_DIAS_POR_DEFECTO,
}: DependenciasAgenda): AgendaService {
  const opciones: OpcionesClasificacion = { exigirAnticipo };

  async function eventos(rango: Rango, incluirEntregados: boolean): Promise<EventoAgenda[]> {
    const [pedidos, solicitudes] = await Promise.all([
      repositorio.pedidosEnRango(rango, incluirEntregados),
      repositorio.solicitudesEnRango(rango),
    ]);
    return construirAgenda(rango, pedidos, solicitudes, opciones, incluirEntregados);
  }

  async function comprobar(rango: Rango, pedidoIdExcluir: string | null = null) {
    return detectarCruces(rango, await eventos(rango, false), pedidoIdExcluir);
  }

  return {
    obtener: async ({ desde, hasta, incluirEntregados }) => {
      // `hasta >= desde` lo garantiza el esquema; aquí, el tamaño máximo (configurable).
      const dias = Math.round((Date.parse(hasta) - Date.parse(desde)) / 86_400_000) + 1;
      if (dias > rangoMaximoDias) {
        const mensaje = `El rango de la agenda no puede superar ${String(rangoMaximoDias)} días.`;
        throw AppError.validacion([{ campo: 'hasta', ubicacion: 'query', mensaje }], mensaje);
      }
      const lista = await eventos({ inicio: desde, fin: hasta }, incluirEntregados);
      const contar = (tipo: EventoAgenda['tipo']) => lista.filter((e) => e.tipo === tipo).length;
      return {
        desde,
        hasta,
        exigeAnticipo: exigirAnticipo,
        eventos: lista,
        resumen: {
          confirmados: contar('CONFIRMADO'),
          tentativos: contar('TENTATIVO'),
          entregados: contar('ENTREGADO'),
        },
      };
    },

    comprobar,

    comprobarFechas: ({ fechaInicio, fechaEntregaPrevista, pedidoIdExcluir }) =>
      comprobar({ inicio: fechaInicio, fin: fechaEntregaPrevista }, pedidoIdExcluir ?? null),
  };
}
