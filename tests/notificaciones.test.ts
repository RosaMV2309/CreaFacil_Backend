/** Avisos dentro de la app (6.1, RF-20): textos, avisador, reglas del servicio y script. */
import { describe, expect, it, vi } from 'vitest';

import { cargarEnv, cargarEnvAvisos } from '../src/config/env.js';
import {
  avisoAbonoConfirmado,
  avisoAbonoRechazado,
  avisoCambioEstado,
  avisoCotizacionDisponible,
  avisoEntregaProxima,
  avisoPedidoAceptado,
  crearAvisador,
  destinoDe,
  type NuevoAviso,
  SIN_AVISOS,
} from '../src/modules/notificaciones/avisos.js';
import {
  AYUDA_ENTREGA_PROXIMA,
  ejecutarEntregaProximaCli,
} from '../src/modules/notificaciones/entrega-proxima.cli.js';
import type {
  NotificacionGuardada,
  NotificacionesRepository,
} from '../src/modules/notificaciones/notificaciones.repository.js';
import {
  crearNotificacionesService,
  diasEntre,
  MENSAJE_NOTIFICACION_NO_EXISTE,
} from '../src/modules/notificaciones/notificaciones.service.js';
import { crearPrismaSinBaseDatos, URL_SIN_BASE_DATOS } from './helpers.js';

const CLIENTE = '11111111-1111-4111-8111-111111111111';
const PEDIDO = '22222222-2222-4222-8222-222222222222';

describe('textos de los avisos (funciones puras)', () => {
  it('cotización disponible: estimada (RN-01) o con precio final', () => {
    const base = {
      clienteId: CLIENTE,
      cotizacionId: PEDIDO,
      servicio: 'Mural',
      valorEstimado: '10.00',
    };
    expect(avisoCotizacionDisponible({ ...base, precioFinal: null })).toEqual({
      usuarioId: CLIENTE,
      tipo: 'COTIZACION_DISPONIBLE',
      titulo: 'Tu cotización está lista',
      mensaje:
        'La cotización de «Mural» ya está disponible: valor estimado $ 10.00 (precio por confirmar). Revísala para aceptarla o rechazarla.',
      referenciaId: PEDIDO,
    });
    expect(avisoCotizacionDisponible({ ...base, precioFinal: '12.00' }).mensaje).toContain(
      'disponible: precio $ 12.00.',
    );
  });

  it('pedido aceptado y cambio de estado (con y sin servicio y comentario)', () => {
    expect(
      avisoPedidoAceptado({
        clienteId: CLIENTE,
        pedidoId: PEDIDO,
        servicio: null,
        precioAcordado: '30.00',
        fechaEntregaPrevista: '2027-01-15',
      }).mensaje,
    ).toBe('Tu pedido quedó registrado por $ 30.00, con entrega prevista para el 15/01/2027.');
    const cambio = avisoCambioEstado({
      clienteId: CLIENTE,
      pedidoId: PEDIDO,
      servicio: 'Piñata',
      estado: 'EN_PROCESO',
      comentario: 'Ya empezamos',
    });
    expect(cambio.titulo).toBe('Tu pedido está en proceso');
    expect(cambio.mensaje).toBe(
      'Tu pedido de «Piñata» pasó a «en proceso». Comentario: «Ya empezamos».',
    );
    expect(
      avisoCambioEstado({
        ...cambio,
        clienteId: CLIENTE,
        pedidoId: PEDIDO,
        servicio: null,
        estado: 'CANCELADO',
        comentario: null,
      }).mensaje,
    ).toBe('Tu pedido pasó a «cancelado».');
  });

  it('abonos confirmados (revisión, efectivo, transferencia) y rechazados', () => {
    const base = { clienteId: CLIENTE, pedidoId: PEDIDO, monto: '5.00' };
    expect(avisoAbonoConfirmado({ ...base, registradoPorAdmin: null }).mensaje).toBe(
      'Confirmamos tu abono de $ 5.00. Ya cuenta en el pago de tu pedido.',
    );
    expect(avisoAbonoConfirmado({ ...base, registradoPorAdmin: 'EFECTIVO' }).mensaje).toContain(
      'en efectivo',
    );
    expect(
      avisoAbonoConfirmado({ ...base, registradoPorAdmin: 'TRANSFERENCIA' }).mensaje,
    ).toContain('por transferencia');
    const rechazado = avisoAbonoRechazado({ ...base, motivo: 'Comprobante ilegible' });
    expect(rechazado).toMatchObject({ tipo: 'ABONO_RECHAZADO', titulo: 'Abono rechazado' });
    expect(rechazado.mensaje).toContain('Motivo: «Comprobante ilegible».');
  });

  it('entrega próxima: hoy, mañana o dentro de N días; destino según el tipo', () => {
    const base = {
      clienteId: CLIENTE,
      pedidoId: PEDIDO,
      servicio: null,
      fechaEntregaPrevista: '2027-01-15',
    };
    expect(avisoEntregaProxima({ ...base, dias: 0 }).mensaje).toBe(
      'La entrega de tu pedido está prevista para hoy, 15/01/2027.',
    );
    expect(avisoEntregaProxima({ ...base, dias: 1 }).mensaje).toContain('para mañana, 15/01/2027.');
    expect(avisoEntregaProxima({ ...base, dias: 3 }).mensaje).toContain(
      'dentro de 3 días, 15/01/2027.',
    );
    expect(destinoDe('COTIZACION_DISPONIBLE', PEDIDO)).toEqual({ tipo: 'COTIZACION', id: PEDIDO });
    expect(destinoDe('ENTREGA_PROXIMA', PEDIDO)).toEqual({ tipo: 'PEDIDO', id: PEDIDO });
    expect(destinoDe('ABONO_RECHAZADO', null)).toBeNull();
    expect(diasEntre('2026-12-30', '2027-01-02')).toBe(3);
  });
});

describe('avisador', () => {
  const aviso: NuevoAviso = avisoAbonoRechazado({
    clienteId: CLIENTE,
    pedidoId: PEDIDO,
    monto: '1.00',
    motivo: 'x',
  });

  it('guarda el aviso; si falla, lo registra y NO rechaza (no rompe la operación)', async () => {
    const guardar = vi.fn().mockResolvedValue(undefined);
    await crearAvisador({ guardar }).notificar(aviso);
    expect(guardar).toHaveBeenCalledWith(aviso);

    const avisar = vi.fn();
    const error = new Error('caída');
    await expect(
      crearAvisador({ guardar: () => Promise.reject(error), avisar }).notificar(aviso),
    ).resolves.toBeUndefined();
    expect(avisar).toHaveBeenCalledWith(
      `No se pudo guardar el aviso ABONO_RECHAZADO de ${PEDIDO}.`,
      error,
    );
    await expect(SIN_AVISOS.notificar(aviso)).resolves.toBeUndefined();
  });

  it('por defecto registra el fallo con console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await crearAvisador({ guardar: () => Promise.reject(new Error('x')) }).notificar(aviso);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

function guardada(parcial: Partial<NotificacionGuardada> = {}): NotificacionGuardada {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    tipo: 'PEDIDO_ACEPTADO',
    titulo: 't',
    mensaje: 'm',
    leida: false,
    leidaEn: null,
    referenciaId: PEDIDO,
    createdAt: new Date('2026-12-22T10:00:00Z'),
    ...parcial,
  };
}

function repositorioFalso(
  parcial: Partial<NotificacionesRepository> = {},
): NotificacionesRepository {
  return {
    crear: vi.fn().mockResolvedValue(undefined),
    listar: vi.fn().mockResolvedValue({ filas: [guardada()], total: 1 }),
    contarNoLeidas: vi.fn().mockResolvedValue(1),
    marcarLeida: vi.fn().mockResolvedValue(null),
    marcarTodas: vi.fn().mockResolvedValue(3),
    pedidosEntregaProxima: vi.fn().mockResolvedValue([]),
    crearEntregaProximaSiFalta: vi.fn().mockResolvedValue(true),
    pendientesAdmin: vi.fn().mockResolvedValue({
      comprobantes: [],
      totalComprobantes: 0,
      solicitudes: [],
      totalSolicitudes: 0,
    }),
    ...parcial,
  };
}

describe('servicio de avisos', () => {
  // 23:30 en Ecuador del 22/12/2026 = 04:30 UTC del 23: «hoy» es el día de Ecuador.
  const ahora = () => new Date('2026-12-23T04:30:00Z');

  it('genera los de entrega próxima con la ventana de AVISO_ENTREGA_DIAS en días de Ecuador', async () => {
    const pedidosEntregaProxima = vi.fn().mockResolvedValue([
      { id: PEDIDO, clienteId: CLIENTE, fechaEntregaPrevista: '2026-12-24', servicio: 'Mural' },
      { id: 'otro', clienteId: CLIENTE, fechaEntregaPrevista: '2026-12-25', servicio: null },
    ]);
    const crearEntregaProximaSiFalta = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const repositorio = repositorioFalso({ pedidosEntregaProxima, crearEntregaProximaSiFalta });
    const servicio = crearNotificacionesService({ repositorio, diasEntrega: 3, ahora });
    await expect(servicio.generarEntregaProxima(null)).resolves.toEqual({
      revisados: 2,
      creados: 1,
    });
    expect(pedidosEntregaProxima).toHaveBeenCalledWith('2026-12-22', '2026-12-25', null);
    expect(crearEntregaProximaSiFalta).toHaveBeenCalledWith(
      expect.objectContaining({
        tipo: 'ENTREGA_PROXIMA',
        mensaje:
          'La entrega de tu pedido de «Mural» está prevista para dentro de 2 días, 24/12/2026.',
      }),
      '24/12/2026.',
    );
  });

  it('lista con destino y noLeidas; si fallan los de entrega próxima, la consulta responde igual', async () => {
    const avisar = vi.fn();
    const listar = vi.fn().mockResolvedValue({ filas: [guardada()], total: 1 });
    const repositorio = repositorioFalso({
      listar,
      pedidosEntregaProxima: vi.fn().mockRejectedValue(new Error('caída')),
    });
    const servicio = crearNotificacionesService({ repositorio, ahora, avisar });
    const lista = await servicio.listar(CLIENTE, { soloNoLeidas: false, pagina: 1, porPagina: 20 });
    expect(lista).toEqual({
      datos: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          tipo: 'PEDIDO_ACEPTADO',
          titulo: 't',
          mensaje: 'm',
          leida: false,
          leidaEn: null,
          referenciaId: PEDIDO,
          destino: { tipo: 'PEDIDO', id: PEDIDO },
          creadaEn: '2026-12-22T10:00:00.000Z',
        },
      ],
      paginacion: { pagina: 1, porPagina: 20, total: 1, totalPaginas: 1 },
      noLeidas: 1,
    });
    await expect(servicio.contador(CLIENTE)).resolves.toEqual({ noLeidas: 1 });
    expect(avisar).toHaveBeenCalledTimes(2);
    expect(listar).toHaveBeenCalledWith(CLIENTE, {
      soloNoLeidas: false,
      pagina: 1,
      porPagina: 20,
    });
  });

  it('marcar leída: 404 si no es suya; si lo es, la vista y el contador; marcar todas', async () => {
    const vacio = crearNotificacionesService({ repositorio: repositorioFalso(), ahora });
    await expect(vacio.marcarLeida(CLIENTE, PEDIDO)).rejects.toMatchObject({
      estado: 404,
      message: MENSAJE_NOTIFICACION_NO_EXISTE,
    });
    const leidaEn = new Date('2026-12-22T11:00:00Z');
    const marcarLeida = vi.fn().mockResolvedValue(guardada({ leida: true, leidaEn }));
    const repositorio = repositorioFalso({
      marcarLeida,
      contarNoLeidas: vi.fn().mockResolvedValue(0),
    });
    const servicio = crearNotificacionesService({ repositorio, ahora });
    const marcada = await servicio.marcarLeida(CLIENTE, PEDIDO);
    expect(marcada.notificacion).toMatchObject({ leida: true, leidaEn: leidaEn.toISOString() });
    expect(marcada.noLeidas).toBe(0);
    expect(marcarLeida).toHaveBeenCalledWith(PEDIDO, CLIENTE, ahora());
    await expect(servicio.marcarTodas(CLIENTE)).resolves.toEqual({ marcadas: 3, noLeidas: 0 });
  });

  it('pendientes de la administradora: mezcla, ordena (más reciente primero) y recorta', async () => {
    const fecha = new Date('2026-12-22T10:00:00Z');
    const repositorio = repositorioFalso({
      pendientesAdmin: vi.fn().mockResolvedValue({
        comprobantes: [
          { id: 'b', cliente: 'Ana', servicio: 'Mural', monto: '5.00', creadoEn: fecha },
          { id: 'a', cliente: 'Ana', servicio: null, monto: null, creadoEn: fecha },
        ],
        totalComprobantes: 4,
        solicitudes: [
          {
            id: 'c',
            cliente: 'Luis',
            servicio: null,
            monto: null,
            creadoEn: new Date('2026-12-22T12:00:00Z'),
          },
          {
            id: 'd',
            cliente: 'Luis',
            servicio: 'Piñata',
            monto: null,
            creadoEn: new Date('2026-12-21T12:00:00Z'),
          },
        ],
        totalSolicitudes: 2,
      }),
    });
    const servicio = crearNotificacionesService({ repositorio });
    const vista = await servicio.pendientesAdmin(3);
    expect(vista).toMatchObject({ total: 6, comprobantesPorRevisar: 4, solicitudesPendientes: 2 });
    expect(vista.datos.map((d) => d.referenciaId)).toEqual(['c', 'b', 'a']);
    expect(vista.datos[0]).toEqual({
      tipo: 'SOLICITUD_NUEVA',
      titulo: 'Solicitud por responder',
      mensaje: 'Luis envió una solicitud.',
      referenciaId: 'c',
      destino: { tipo: 'SOLICITUD', id: 'c' },
      creadaEn: '2026-12-22T12:00:00.000Z',
    });
    expect(vista.datos[1]?.mensaje).toBe('Ana subió un abono de $ 5.00 del pedido de «Mural».');
    expect(vista.datos[2]?.mensaje).toBe('Ana subió un abono de $ 0.00 del pedido.');
    const todos = await servicio.pendientesAdmin(10);
    expect(todos.datos.map((d) => d.referenciaId)).toEqual(['c', 'b', 'a', 'd']);
    expect(todos.datos[3]?.mensaje).toBe('Luis envió una solicitud de «Piñata».');
  });

  it('por defecto avisa 2 días antes y registra los fallos con console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const repositorio = repositorioFalso({
      pedidosEntregaProxima: vi.fn().mockRejectedValue(new Error('x')),
    });
    await crearNotificacionesService({ repositorio }).contador(CLIENTE);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    const pedidosEntregaProxima = vi.fn().mockResolvedValue([]);
    await crearNotificacionesService({
      repositorio: repositorioFalso({ pedidosEntregaProxima }),
      ahora,
    }).generarEntregaProxima(CLIENTE);
    expect(pedidosEntregaProxima).toHaveBeenCalledWith('2026-12-22', '2026-12-24', CLIENTE);
  });
});

describe('AVISO_ENTREGA_DIAS y script avisos:entrega-proxima', () => {
  const base = { DATABASE_URL: URL_SIN_BASE_DATOS, JWT_SECRET: 'x'.repeat(32) };

  it('AVISO_ENTREGA_DIAS: 2 por defecto, entre 0 y 30', () => {
    expect(cargarEnv(base).AVISO_ENTREGA_DIAS).toBe(2);
    expect(cargarEnv({ ...base, AVISO_ENTREGA_DIAS: '0' }).AVISO_ENTREGA_DIAS).toBe(0);
    expect(() => cargarEnv({ ...base, AVISO_ENTREGA_DIAS: '-1' })).toThrow(
      'AVISO_ENTREGA_DIAS no puede ser negativo',
    );
    expect(() => cargarEnv({ ...base, AVISO_ENTREGA_DIAS: '31' })).toThrow(
      'AVISO_ENTREGA_DIAS no puede superar 30',
    );
    expect(() => cargarEnvAvisos({ ...base, AVISO_ENTREGA_DIAS: 'dos' })).toThrow(
      'AVISO_ENTREGA_DIAS debe ser un número entero de días',
    );
  });

  function dependencias() {
    const salida: string[] = [];
    const errores: string[] = [];
    return {
      salida,
      errores,
      crearPrisma: vi.fn(() => crearPrismaSinBaseDatos()),
      escribir: (linea: string) => salida.push(linea),
      escribirError: (linea: string) => errores.push(linea),
    };
  }

  it('--ayuda, argumento desconocido y configuración inválida (sin tocar la BD)', async () => {
    const d = dependencias();
    await expect(ejecutarEntregaProximaCli(['--ayuda'], {}, d)).resolves.toBe(0);
    expect(d.salida).toEqual([AYUDA_ENTREGA_PROXIMA]);
    await expect(ejecutarEntregaProximaCli(['--ya'], {}, d)).resolves.toBe(1);
    expect(d.errores[0]).toMatch(/^Argumento desconocido: «--ya»/);
    await expect(ejecutarEntregaProximaCli([], {}, d)).resolves.toBe(1);
    expect(d.errores[1]).toContain('DATABASE_URL es obligatoria');
    expect(d.crearPrisma).not.toHaveBeenCalled();
  });

  it('si la base de datos falla, termina con 1 y un mensaje (sin la URL)', async () => {
    const d = dependencias();
    await expect(
      ejecutarEntregaProximaCli(
        [],
        { DATABASE_URL: URL_SIN_BASE_DATOS },
        {
          ...d,
          ahora: () => new Date('2026-12-22T12:00:00Z'),
        },
      ),
    ).resolves.toBe(1);
    expect(d.errores[0]).toMatch(/^No se pudieron generar los avisos: /);
    expect(d.errores[0]).not.toContain('clave');
  }, 30_000);
});
