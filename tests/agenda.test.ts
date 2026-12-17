/**
 * Agenda (5.1): funciones puras de cruces (RF-17), clasificación confirmado/tentativo (RF-15,
 * RF-19, RN-03, RN-06 propuesta), servicio con un repositorio falso y esquemas.
 */
import { describe, expect, it } from 'vitest';

import { cargarEnv } from '../src/config/env.js';
import {
  construirAgenda,
  detectarCruces,
  diasIncluidos,
  type EventoAgenda,
  eventoDePedido,
  eventoDeSolicitud,
  mensajeAviso,
  MOTIVO_ACEPTADA_SIN_PEDIDO,
  MOTIVO_PENDIENTE_ANTICIPO,
  MOTIVO_SOLICITUD_PENDIENTE,
  ordenarEventos,
  type PedidoAgenda,
  type Rango,
  seSolapan,
  type SolicitudAgenda,
  tipoDePedido,
} from '../src/modules/agenda/agenda.calculo.js';
import type { AgendaRepository } from '../src/modules/agenda/agenda.repository.js';
import { esquemasAgenda, esquemasComprobar } from '../src/modules/agenda/agenda.schemas.js';
import { crearAgendaService } from '../src/modules/agenda/agenda.service.js';

const CLIENTE = { id: '00000000-0000-4000-8000-00000000000c', nombre: 'Ana' };
const SERVICIO = { id: '00000000-0000-4000-8000-0000000000s1', nombre: 'Mural' };
const r = (inicio: string, fin: string): Rango => ({ inicio, fin });

function pedido(id: string, datos: Partial<PedidoAgenda> = {}): PedidoAgenda {
  return {
    id,
    estado: 'PENDIENTE',
    fechaInicio: '2027-01-10',
    fechaEntregaPrevista: '2027-01-12',
    duracionEstimadaDias: 3,
    anticipoConfirmado: true,
    cotizacionId: null,
    solicitudId: null,
    servicio: SERVICIO,
    cliente: CLIENTE,
    ...datos,
  };
}

function solicitud(id: string, datos: Partial<SolicitudAgenda> = {}): SolicitudAgenda {
  return {
    id,
    estado: 'PENDIENTE',
    fechaDeseada: '2027-01-11',
    cotizacionId: null,
    servicio: null,
    cliente: CLIENTE,
    ...datos,
  };
}

const conAnticipo = { exigirAnticipo: true };

function eventos(...pedidos: PedidoAgenda[]): EventoAgenda[] {
  return pedidos
    .map((p) => eventoDePedido(p, conAnticipo, true))
    .filter((e): e is EventoAgenda => e !== null);
}

describe('solape de fechas (RF-17, función pura)', () => {
  it('es inclusivo por días: el mismo día de entrega e inicio se cruza', () => {
    expect(seSolapan(r('2027-01-10', '2027-01-12'), r('2027-01-12', '2027-01-14'))).toBe(true);
    expect(seSolapan(r('2027-01-12', '2027-01-14'), r('2027-01-10', '2027-01-12'))).toBe(true);
    expect(seSolapan(r('2027-01-10', '2027-01-12'), r('2027-01-13', '2027-01-14'))).toBe(false);
    expect(seSolapan(r('2027-01-13', '2027-01-14'), r('2027-01-10', '2027-01-12'))).toBe(false);
  });

  it('un rango de un solo día y un rango contenido en otro', () => {
    expect(seSolapan(r('2027-01-11', '2027-01-11'), r('2027-01-10', '2027-01-12'))).toBe(true);
    expect(seSolapan(r('2027-01-01', '2027-01-31'), r('2027-01-10', '2027-01-12'))).toBe(true);
    expect(seSolapan(r('2027-01-11', '2027-01-11'), r('2027-01-11', '2027-01-11'))).toBe(true);
  });

  it('un rango invertido no se cruza con nada', () => {
    expect(seSolapan(r('2027-01-12', '2027-01-10'), r('2027-01-01', '2027-01-31'))).toBe(false);
    expect(seSolapan(r('2027-01-01', '2027-01-31'), r('2027-01-12', '2027-01-10'))).toBe(false);
  });

  it('días incluidos, también al cambiar de año', () => {
    expect(diasIncluidos('2027-01-10', '2027-01-10')).toBe(1);
    expect(diasIncluidos('2026-12-30', '2027-01-02')).toBe(4);
  });
});

describe('confirmado o tentativo (RN-03, RN-06 propuesta, RF-19)', () => {
  it('pedido activo con anticipo confirmado → CONFIRMADO; sin anticipo → TENTATIVO', () => {
    for (const estado of ['PENDIENTE', 'EN_PROCESO', 'LISTO']) {
      expect(tipoDePedido({ estado, anticipoConfirmado: true }, conAnticipo)).toBe('CONFIRMADO');
      expect(tipoDePedido({ estado, anticipoConfirmado: false }, conAnticipo)).toBe('TENTATIVO');
    }
  });

  it('sin exigir anticipo (solo RN-03) todo pedido activo es CONFIRMADO', () => {
    expect(
      tipoDePedido({ estado: 'PENDIENTE', anticipoConfirmado: false }, { exigirAnticipo: false }),
    ).toBe('CONFIRMADO');
  });

  it('cancelados fuera; entregados solo como historial', () => {
    expect(tipoDePedido({ estado: 'CANCELADO', anticipoConfirmado: true }, conAnticipo, true)).toBe(
      null,
    );
    expect(tipoDePedido({ estado: 'ENTREGADO', anticipoConfirmado: true }, conAnticipo)).toBe(null);
    expect(tipoDePedido({ estado: 'ENTREGADO', anticipoConfirmado: true }, conAnticipo, true)).toBe(
      'ENTREGADO',
    );
  });

  it('el evento del pedido lleva motivo, fechas, servicio y cliente', () => {
    expect(eventoDePedido(pedido('p1', { anticipoConfirmado: false }), conAnticipo)).toEqual({
      tipo: 'TENTATIVO',
      origen: 'PEDIDO',
      motivoTentativo: MOTIVO_PENDIENTE_ANTICIPO,
      codigoTentativo: 'PENDIENTE_ANTICIPO',
      pedidoId: 'p1',
      solicitudId: null,
      cotizacionId: null,
      servicio: SERVICIO,
      cliente: CLIENTE,
      estado: 'PENDIENTE',
      fechaInicio: '2027-01-10',
      fechaFin: '2027-01-12',
      duracionEstimadaDias: 3,
      anticipoConfirmado: false,
    });
    expect(eventoDePedido(pedido('p2'), conAnticipo)).toMatchObject({
      tipo: 'CONFIRMADO',
      motivoTentativo: null,
      codigoTentativo: null,
    });
    expect(eventoDePedido(pedido('p3', { estado: 'CANCELADO' }), conAnticipo)).toBeNull();
  });

  it('solicitudes PENDIENTE o ENVIADA: tentativas de un día; el resto no aparece', () => {
    expect(eventoDeSolicitud(solicitud('s1', { estado: 'ENVIADA' }))).toMatchObject({
      tipo: 'TENTATIVO',
      origen: 'SOLICITUD',
      motivoTentativo: MOTIVO_SOLICITUD_PENDIENTE,
      pedidoId: null,
      solicitudId: 's1',
      fechaInicio: '2027-01-11',
      fechaFin: '2027-01-11',
      duracionEstimadaDias: null,
      anticipoConfirmado: null,
    });
    expect(eventoDeSolicitud(solicitud('s0'))).toMatchObject({
      motivoTentativo: MOTIVO_SOLICITUD_PENDIENTE,
      codigoTentativo: 'SOLICITUD_PENDIENTE',
    });
    expect(eventoDeSolicitud(solicitud('s3', { estado: 'RECHAZADA' }))).toBeNull();
  });

  it('solicitud ACEPTADA sin pedido: tentativa con su propio motivo y código (RF-19, RN-03)', () => {
    expect(eventoDeSolicitud(solicitud('s2', { estado: 'ACEPTADA' }))).toMatchObject({
      tipo: 'TENTATIVO',
      origen: 'SOLICITUD',
      estado: 'ACEPTADA',
      motivoTentativo: MOTIVO_ACEPTADA_SIN_PEDIDO,
      codigoTentativo: 'ACEPTADA_SIN_PEDIDO',
      pedidoId: null,
      solicitudId: 's2',
    });
    expect(MOTIVO_ACEPTADA_SIN_PEDIDO).toBe('Aceptada, falta crear el pedido');
  });

  it('sin duplicar: la solicitud con pedido (directo o por su cotización) no sale', () => {
    const agenda = construirAgenda(
      r('2027-01-01', '2027-01-31'),
      [
        pedido('p1', { solicitudId: 's-directa' }),
        pedido('p2', { cotizacionId: 'c-convertida', anticipoConfirmado: false }),
      ],
      [
        solicitud('s-directa', { estado: 'ACEPTADA' }),
        solicitud('s-por-cotizacion', { estado: 'ACEPTADA', cotizacionId: 'c-convertida' }),
        solicitud('s-sin-pedido', { estado: 'ACEPTADA', cotizacionId: 'c-libre' }),
      ],
      conAnticipo,
    );
    expect(agenda.map((e) => [e.pedidoId ?? e.solicitudId, e.codigoTentativo])).toEqual([
      ['p1', null],
      ['p2', 'PENDIENTE_ANTICIPO'],
      ['s-sin-pedido', 'ACEPTADA_SIN_PEDIDO'],
    ]);
  });

  it('construye la agenda del rango, filtrada y ordenada', () => {
    const agenda = construirAgenda(
      r('2027-01-11', '2027-01-20'),
      [
        pedido('b', { fechaInicio: '2027-01-15', fechaEntregaPrevista: '2027-01-16' }),
        pedido('a', { anticipoConfirmado: false }),
        pedido('fuera', { fechaInicio: '2027-01-01', fechaEntregaPrevista: '2027-01-05' }),
        pedido('e', { estado: 'ENTREGADO' }),
      ],
      [solicitud('s'), solicitud('s-fuera', { fechaDeseada: '2027-02-01' })],
      conAnticipo,
    );
    expect(agenda.map((e) => [e.pedidoId ?? e.solicitudId, e.tipo])).toEqual([
      ['a', 'TENTATIVO'],
      ['s', 'TENTATIVO'],
      ['b', 'CONFIRMADO'],
    ]);
  });

  it('orden estable: fecha de inicio, fin, tipo e id', () => {
    const [x, y] = eventos(pedido('y'), pedido('x'));
    const z = {
      ...(x as EventoAgenda),
      tipo: 'TENTATIVO' as const,
      pedidoId: null,
      solicitudId: null,
    };
    const sinId = { ...(x as EventoAgenda), pedidoId: null, solicitudId: null };
    expect(
      ordenarEventos([z, y as EventoAgenda, x as EventoAgenda, sinId]).map((e) => e.pedidoId),
    ).toEqual([null, 'x', 'y', null]);
  });
});

describe('detección de cruces (RF-17, función pura)', () => {
  const lista = eventos(
    pedido('confirmado'),
    pedido('tentativo', { anticipoConfirmado: false, fechaInicio: '2027-01-12' }),
    pedido('cancelado', { estado: 'CANCELADO' }),
    pedido('entregado', { estado: 'ENTREGADO' }),
    pedido('lejos', { fechaInicio: '2027-03-01', fechaEntregaPrevista: '2027-03-02' }),
  );

  it('separa confirmados y tentativos; ignora cancelados, entregados y lo que no se cruza', () => {
    const aviso = detectarCruces(r('2027-01-12', '2027-01-20'), lista);
    expect(aviso.hayConflicto).toBe(true);
    expect(aviso.confirmados.map((c) => c.pedidoId)).toEqual(['confirmado']);
    expect(aviso.tentativos.map((c) => c.pedidoId)).toEqual(['tentativo']);
    expect(aviso.confirmados[0]).toMatchObject({
      cruceDesde: '2027-01-12',
      cruceHasta: '2027-01-12',
      diasCruzados: 1,
    });
    expect(aviso.mensaje).toBe(
      'Las fechas se cruzan con 1 trabajo confirmado y 1 trabajo tentativo. Puedes registrarlo igualmente, modificar las fechas o reprogramar.',
    );
  });

  it('excluye el propio pedido (al editarlo o al confirmar su anticipo)', () => {
    const aviso = detectarCruces(r('2027-01-10', '2027-01-12'), lista, 'confirmado');
    expect(aviso.hayConflicto).toBe(false);
    expect(aviso.tentativos).toHaveLength(1);
    expect(aviso.tentativos[0]).toMatchObject({ cruceDesde: '2027-01-12', diasCruzados: 1 });
    expect(aviso.mensaje).toBe(
      'Las fechas se cruzan con 1 trabajo tentativo. No ocupan todavía la agenda.',
    );
  });

  it('sin cruces o con el rango invertido: sin conflicto ni mensaje', () => {
    expect(detectarCruces(r('2027-02-01', '2027-02-05'), lista)).toEqual({
      hayConflicto: false,
      confirmados: [],
      tentativos: [],
      mensaje: null,
    });
    expect(detectarCruces(r('2027-01-12', '2027-01-10'), lista).hayConflicto).toBe(false);
  });

  it('el cruce con un rango contenido cuenta solo los días en común', () => {
    const [aviso] = detectarCruces(r('2027-01-05', '2027-01-30'), lista).confirmados;
    expect(aviso).toMatchObject({
      cruceDesde: '2027-01-10',
      cruceHasta: '2027-01-12',
      diasCruzados: 3,
    });
  });

  it('mensajes en plural', () => {
    expect(mensajeAviso(2, 3)).toBe(
      'Las fechas se cruzan con 2 trabajos confirmados y 3 trabajos tentativos. Puedes registrarlo igualmente, modificar las fechas o reprogramar.',
    );
    expect(mensajeAviso(0, 0)).toBeNull();
  });
});

describe('servicio de la agenda', () => {
  function repositorio(pedidos: PedidoAgenda[], solicitudes: SolicitudAgenda[] = []) {
    const llamadas: { rango: Rango; incluirEntregados?: boolean }[] = [];
    const repo: AgendaRepository = {
      pedidosEnRango: (rango, incluirEntregados) => {
        llamadas.push({ rango, incluirEntregados });
        return Promise.resolve(pedidos);
      },
      solicitudesEnRango: (rango) => {
        llamadas.push({ rango });
        return Promise.resolve(solicitudes);
      },
    };
    return { repo, llamadas };
  }

  it('devuelve los eventos del rango y el resumen por tipo', async () => {
    const { repo, llamadas } = repositorio(
      [
        pedido('a'),
        pedido('b', { anticipoConfirmado: false }),
        pedido('e', { estado: 'ENTREGADO' }),
      ],
      [solicitud('s')],
    );
    const servicio = crearAgendaService({ repositorio: repo });
    const vista = await servicio.obtener({
      desde: '2027-01-01',
      hasta: '2027-01-31',
      incluirEntregados: true,
    });
    expect(vista).toMatchObject({
      desde: '2027-01-01',
      hasta: '2027-01-31',
      exigeAnticipo: true,
      resumen: { confirmados: 1, tentativos: 2, entregados: 1 },
    });
    expect(llamadas[0]).toEqual({ rango: r('2027-01-01', '2027-01-31'), incluirEntregados: true });
  });

  it('400 si el rango supera el máximo configurado', async () => {
    const servicio = crearAgendaService({ repositorio: repositorio([]).repo, rangoMaximoDias: 31 });
    await expect(
      servicio.obtener({ desde: '2027-01-01', hasta: '2027-02-01', incluirEntregados: false }),
    ).rejects.toMatchObject({ estado: 400, detalles: [{ campo: 'hasta' }] });
    await expect(
      servicio.obtener({ desde: '2027-01-01', hasta: '2027-01-31', incluirEntregados: false }),
    ).resolves.toMatchObject({ eventos: [] });
  });

  it('comprobar: sin entregados, con exclusión y sin exigir anticipo si así se configura', async () => {
    const { repo, llamadas } = repositorio([
      pedido('a', { anticipoConfirmado: false }),
      pedido('b'),
    ]);
    const servicio = crearAgendaService({ repositorio: repo, exigirAnticipo: false });
    const aviso = await servicio.comprobarFechas({
      fechaInicio: '2027-01-11',
      fechaEntregaPrevista: '2027-01-11',
      pedidoIdExcluir: 'b',
    });
    expect(aviso.confirmados.map((c) => c.pedidoId)).toEqual(['a']);
    expect(llamadas[0]).toEqual({ rango: r('2027-01-11', '2027-01-11'), incluirEntregados: false });
    const sinExcluir = await servicio.comprobarFechas({
      fechaInicio: '2027-01-11',
      fechaEntregaPrevista: '2027-01-11',
    });
    expect(sinExcluir.confirmados).toHaveLength(2);
  });
});

describe('esquemas de la agenda', () => {
  it('rango obligatorio, fechas reales y hasta >= desde', () => {
    const q = esquemasAgenda.query;
    expect(q.parse({ desde: '2027-01-01', hasta: '2027-01-31' })).toEqual({
      desde: '2027-01-01',
      hasta: '2027-01-31',
      incluirEntregados: false,
    });
    expect(
      q.parse({ desde: '2027-01-01', hasta: '2027-01-01', incluirEntregados: 'true' })
        .incluirEntregados,
    ).toBe(true);
    expect(q.safeParse({ desde: '2027-01-01' }).error?.issues[0]?.message).toBe(
      'hasta es obligatoria',
    );
    expect(q.safeParse({ desde: '2027-02-30', hasta: '2027-03-01' }).success).toBe(false);
    expect(
      q.safeParse({ desde: '2027-01-02', hasta: '2027-01-01' }).error?.issues[0],
    ).toMatchObject({ path: ['hasta'], message: 'hasta no puede ser anterior a desde' });
    expect(
      q.safeParse({ desde: '2027-01-01', hasta: '2027-01-02', incluirEntregados: 'si' }).success,
    ).toBe(false);
  });

  it('comprobar: estricto, entrega >= inicio y como mucho 731 días', () => {
    const b = esquemasComprobar.body;
    expect(b.safeParse(undefined).success).toBe(false);
    expect(
      b.safeParse({ fechaInicio: '2027-01-10', fechaEntregaPrevista: '2027-01-10' }).success,
    ).toBe(true);
    expect(
      b.safeParse({
        fechaInicio: '2027-01-10',
        fechaEntregaPrevista: '2027-01-12',
        pedidoIdExcluir: null,
      }).success,
    ).toBe(true);
    expect(
      b.safeParse({ fechaInicio: '2027-01-12', fechaEntregaPrevista: '2027-01-10' }).error
        ?.issues[0],
    ).toMatchObject({ path: ['fechaEntregaPrevista'] });
    expect(
      b.safeParse({ fechaInicio: '2027-01-01', fechaEntregaPrevista: '2029-01-02' }).error
        ?.issues[0]?.message,
    ).toBe('El rango no puede superar 731 días.');
    expect(
      b.safeParse({ fechaInicio: 20270110, fechaEntregaPrevista: '2027-01-12' }).error?.issues[0]
        ?.message,
    ).toBe('La fecha de inicio debe tener el formato AAAA-MM-DD (por ejemplo 2027-01-15)');
    expect(
      b.safeParse({
        fechaInicio: '2027-01-10',
        fechaEntregaPrevista: '2027-01-12',
        pedidoIdExcluir: 'no-es-uuid',
      }).success,
    ).toBe(false);
    expect(
      b.safeParse({ fechaInicio: '2027-01-10', fechaEntregaPrevista: '2027-01-12', otro: 1 })
        .success,
    ).toBe(false);
  });
});

describe('variables de entorno de la agenda', () => {
  const base = { DATABASE_URL: 'postgresql://u:c@localhost:5432/x', JWT_SECRET: 'x'.repeat(32) };

  it('por defecto exige anticipo (RN-06 propuesta) y 93 días de rango', () => {
    const env = cargarEnv(base);
    expect(env.AGENDA_EXIGIR_ANTICIPO).toBe(true);
    expect(env.AGENDA_RANGO_MAX_DIAS).toBe(93);
  });

  it('configurables y validadas', () => {
    const env = cargarEnv({
      ...base,
      AGENDA_EXIGIR_ANTICIPO: 'false',
      AGENDA_RANGO_MAX_DIAS: '31',
    });
    expect(env.AGENDA_EXIGIR_ANTICIPO).toBe(false);
    expect(env.AGENDA_RANGO_MAX_DIAS).toBe(31);
    expect(() => cargarEnv({ ...base, AGENDA_EXIGIR_ANTICIPO: 'si' })).toThrow(
      /AGENDA_EXIGIR_ANTICIPO/,
    );
    expect(() => cargarEnv({ ...base, AGENDA_RANGO_MAX_DIAS: '400' })).toThrow(
      /AGENDA_RANGO_MAX_DIAS/,
    );
  });
});
