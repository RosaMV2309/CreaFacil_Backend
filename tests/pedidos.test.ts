/**
 * Pedidos (4.2): funciones puras (transiciones, fechas), esquemas y reglas del servicio con un
 * repositorio falso (sin base de datos). El flujo HTTP completo está en
 * `tests/integracion/pedidos.integracion.test.ts`.
 */
import { describe, expect, it } from 'vitest';

import type { CotizacionGuardada } from '../src/modules/cotizaciones/cotizaciones.repository.js';
import type {
  CambioEstadoPedido,
  CotizacionParaConvertir,
  EdicionPedido,
  NuevoPedido,
  PedidoGuardado,
  PedidosRepository,
} from '../src/modules/pedidos/pedidos.repository.js';
import {
  ESTADOS_PEDIDO,
  esquemasCambiarEstado,
  esquemasCrear,
  esquemasEditar,
  esquemasListarAdmin,
  type EstadoPedido,
} from '../src/modules/pedidos/pedidos.schemas.js';
import {
  aResumenCliente,
  aVistaCliente,
  crearPedidosService,
  diasDelIntervalo,
  esTransicionValida,
  MENSAJE_COTIZACION_NO_EXISTE,
  MENSAJE_PEDIDO_NO_EXISTE,
  MENSAJE_YA_TIENE_PEDIDO,
  mensajeTransicionPedido,
  resolverFechas,
} from '../src/modules/pedidos/pedidos.service.js';
import { AppError } from '../src/shared/errors/index.js';

// 10/12/2026 a las 10:00 en Ecuador.
const AHORA = new Date('2026-12-10T15:00:00.000Z');
const HOY = '2026-12-10';
const ADMIN = '00000000-0000-4000-8000-00000000000a';
const CLIENTE = '00000000-0000-4000-8000-00000000000c';
const COTIZ = '00000000-0000-4000-8000-0000000000c1';
const SOLIC = '00000000-0000-4000-8000-000000000051';

const VALIDAS: [EstadoPedido, EstadoPedido][] = [
  ['PENDIENTE', 'EN_PROCESO'],
  ['PENDIENTE', 'CANCELADO'],
  ['EN_PROCESO', 'LISTO'],
  ['EN_PROCESO', 'CANCELADO'],
  ['LISTO', 'ENTREGADO'],
  ['LISTO', 'CANCELADO'],
];

async function capturar(promesa: Promise<unknown>): Promise<AppError> {
  try {
    await promesa;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error('No lanzó ningún error');
}

const capturarSync = (funcion: () => unknown): Promise<AppError> =>
  capturar(Promise.resolve().then(funcion));

describe('transiciones de estado (RF-13, función pura)', () => {
  it('solo las 6 transiciones del DERCAS son válidas; ENTREGADO y CANCELADO son finales', () => {
    for (const desde of ESTADOS_PEDIDO) {
      for (const hacia of ESTADOS_PEDIDO) {
        const esperada = VALIDAS.some(([d, h]) => d === desde && h === hacia);
        expect(esTransicionValida(desde, hacia), `${desde} → ${hacia}`).toBe(esperada);
      }
    }
  });

  it('mensajes del 409 en español', () => {
    expect(mensajeTransicionPedido('PENDIENTE', 'LISTO')).toBe(
      'Un pedido pendiente no puede pasar a listo: solo a en proceso o cancelado.',
    );
    expect(mensajeTransicionPedido('ENTREGADO', 'CANCELADO')).toBe(
      'El pedido está entregado y ya no puede cambiar de estado.',
    );
    expect(mensajeTransicionPedido('CANCELADO', 'PENDIENTE')).toMatch(/cancelado y ya no puede/);
  });
});

describe('fechas del pedido (RF-16, función pura)', () => {
  it('días del intervalo con ambos extremos incluidos', () => {
    expect(diasDelIntervalo('2027-01-10', '2027-01-10')).toBe(1);
    expect(diasDelIntervalo('2027-01-10', '2027-01-12')).toBe(3);
    expect(diasDelIntervalo('2027-02-27', '2027-03-01')).toBe(3);
  });

  it('duración por defecto = intervalo completo; indicada, dentro del intervalo', () => {
    expect(resolverFechas(HOY, '2026-12-14', undefined, { hoy: HOY })).toEqual({
      fechaInicio: HOY,
      fechaEntregaPrevista: '2026-12-14',
      duracionEstimadaDias: 5,
    });
    expect(resolverFechas(HOY, '2026-12-14', 2, { hoy: HOY }).duracionEstimadaDias).toBe(2);
    const error = capturarSync(() => resolverFechas(HOY, '2026-12-14', 6, { hoy: HOY }));
    return expect(error).resolves.toMatchObject({
      estado: 400,
      detalles: [{ campo: 'duracionEstimadaDias' }],
      message: 'La duración estimada no puede superar los 5 día(s) entre el inicio y la entrega.',
    });
  });

  it.each([
    [
      'inicio en el pasado',
      '2026-12-09',
      '2026-12-20',
      'fechaInicio',
      /a partir de hoy \(10\/12\/2026\)/,
    ],
    [
      'inicio a más de 2 años',
      '2028-12-10',
      '2028-12-11',
      'fechaInicio',
      /posterior al 09\/12\/2028/,
    ],
    [
      'entrega antes del inicio',
      '2026-12-20',
      '2026-12-19',
      'fechaEntregaPrevista',
      /anterior a la fecha de inicio/,
    ],
    [
      'entrega a más de 2 años',
      HOY,
      '2028-12-11',
      'fechaEntregaPrevista',
      /posterior al 09\/12\/2028/,
    ],
  ])('400 si %s', async (_caso, inicio, entrega, campo, mensaje) => {
    const error = await capturarSync(() =>
      resolverFechas(inicio, entrega, undefined, { hoy: HOY }),
    );
    expect(error.estado).toBe(400);
    expect(error.detalles?.[0]?.campo).toBe(campo);
    expect(error.message).toMatch(mensaje);
  });

  it('en una edición el inicio guardado puede quedar en el pasado y la duración se conserva si cabe', () => {
    const opciones = { hoy: HOY, inicioActual: '2026-12-01', duracionActual: 4 };
    expect(
      resolverFechas('2026-12-01', '2026-12-20', undefined, opciones).duracionEstimadaDias,
    ).toBe(4);
    // Si ya no cabe en el intervalo nuevo, pasa a ser el intervalo completo.
    expect(
      resolverFechas('2026-12-01', '2026-12-02', undefined, opciones).duracionEstimadaDias,
    ).toBe(2);
  });
});

describe('esquemas', () => {
  it('crear: estricto, fechas reales, notas y comentario vacíos → null', () => {
    expect(
      esquemasCrear.body.parse({
        cotizacionId: COTIZ,
        fechaInicio: ' 2027-01-10 ',
        fechaEntregaPrevista: '2027-01-12',
        notas: '',
      }),
    ).toEqual({
      cotizacionId: COTIZ,
      fechaInicio: '2027-01-10',
      fechaEntregaPrevista: '2027-01-12',
      notas: null,
      comentario: null,
    });
    for (const malo of [
      {},
      { cotizacionId: COTIZ, fechaInicio: '2027-02-30', fechaEntregaPrevista: '2027-03-01' },
      {
        cotizacionId: COTIZ,
        fechaInicio: '2027-01-10',
        fechaEntregaPrevista: '2027-01-12',
        duracionEstimadaDias: 0,
      },
      {
        cotizacionId: COTIZ,
        fechaInicio: '2027-01-10',
        fechaEntregaPrevista: '2027-01-12',
        duracionEstimadaDias: 1.5,
      },
      {
        cotizacionId: COTIZ,
        fechaInicio: '2027-01-10',
        fechaEntregaPrevista: '2027-01-12',
        precioAcordado: 1,
      },
    ]) {
      expect(esquemasCrear.body.safeParse(malo).success, JSON.stringify(malo)).toBe(false);
    }
    const sinFecha = esquemasCrear.body.safeParse({ cotizacionId: COTIZ });
    expect(sinFecha.error?.issues.map((i) => i.message)).toContain(
      'La fecha de inicio es obligatoria',
    );
  });

  it('estado: obligatorio y de la lista', () => {
    expect(esquemasCambiarEstado.body.parse({ estado: 'LISTO' })).toEqual({
      estado: 'LISTO',
      comentario: null,
    });
    expect(esquemasCambiarEstado.body.safeParse({}).error?.issues[0]?.message).toBe(
      'El estado nuevo es obligatorio',
    );
    expect(esquemasCambiarEstado.body.safeParse({ estado: 'en proceso' }).success).toBe(false);
  });

  it('editar: al menos un campo y nunca el precio (RN-02)', () => {
    expect(esquemasEditar.body.safeParse({}).success).toBe(false);
    expect(esquemasEditar.body.parse({ notas: '' })).toEqual({ notas: null });
    expect(esquemasEditar.body.parse({ notas: null })).toEqual({ notas: null });
    const precio = esquemasEditar.body.safeParse({ precioAcordado: '1.00' });
    expect(precio.error?.issues[0]?.message).toMatch(/el precio acordado no se puede cambiar/);
  });

  it('listado admin: rango de entrega coherente', () => {
    expect(
      esquemasListarAdmin.query.parse({ entregaDesde: '2027-01-01', entregaHasta: '2027-01-31' }),
    ).toMatchObject({ pagina: 1, porPagina: 20 });
    const malo = esquemasListarAdmin.query.safeParse({
      entregaDesde: '2027-02-01',
      entregaHasta: '2027-01-31',
    });
    expect(malo.error?.issues[0]?.path).toEqual(['entregaHasta']);
  });
});

// ---------------------------------------------------------------------------------------------
// Servicio con un repositorio falso
// ---------------------------------------------------------------------------------------------

function cotizacionGuardada(): CotizacionGuardada {
  return {
    id: COTIZ,
    clienteId: CLIENTE,
    cliente: { id: CLIENTE, nombre: 'Ana', email: 'ana@x.test' },
    servicio: { id: COTIZ, nombre: 'Piñata' },
    configuracionPrecios: { id: COTIZ, vigenteDesde: AHORA },
    anchoCm: null,
    altoCm: null,
    cantidad: 1,
    detallesDiseno: 'Piñata de prueba',
    complejidad: 'MEDIA',
    horasManoObra: '2.00',
    costoManoObraHora: '5.00',
    factorComplejidad: '1.25',
    subtotalMateriales: '1.00',
    costoManoObra: '10.00',
    valorEstimado: '13.75',
    precioFinal: '15.00',
    esEstimada: false,
    estado: 'ACEPTADA',
    observacionesAdmin: null,
    enviadaEn: AHORA,
    respondidaEn: AHORA,
    createdAt: AHORA,
    pedido: null,
    materiales: [],
  };
}

function crearRepositorioFalso() {
  const pedidos = new Map<string, PedidoGuardado>();
  const cotizaciones = new Map<string, CotizacionParaConvertir>();
  const creados: NuevoPedido[] = [];
  const cambios: CambioEstadoPedido[] = [];
  const ediciones: EdicionPedido[] = [];
  const control = { carreraCrear: false, carreraEstado: false, carreraEditar: false };
  let siguiente = 0;

  const repositorio: PedidosRepository = {
    obtenerCotizacionParaConvertir: (id) => Promise.resolve(cotizaciones.get(id) ?? null),
    crear: (datos) => {
      creados.push(datos);
      if (control.carreraCrear) {
        return Promise.resolve(null);
      }
      siguiente += 1;
      const id = `00000000-0000-4000-8000-${String(siguiente).padStart(12, '0')}`;
      pedidos.set(id, {
        id,
        clienteId: datos.clienteId,
        cliente: { id: datos.clienteId, nombre: 'Ana', email: 'ana@x.test', telefono: null },
        solicitud: datos.solicitudId
          ? {
              id: datos.solicitudId,
              descripcion: 'Piñata grande',
              fechaDeseada: new Date('2026-12-20T00:00:00.000Z'),
              estado: 'ACEPTADA',
              totalImagenes: 2,
              servicio: null,
            }
          : null,
        cotizacion: cotizacionGuardada(),
        precioAcordado: datos.precioAcordado,
        fechaInicio: datos.fechaInicio,
        fechaEntregaPrevista: datos.fechaEntregaPrevista,
        duracionEstimadaDias: datos.duracionEstimadaDias,
        estado: 'PENDIENTE',
        notas: datos.notas,
        entregadoEn: null,
        createdAt: AHORA,
        updatedAt: AHORA,
        historial: [
          {
            id: 'h0',
            estadoAnterior: null,
            estadoNuevo: 'PENDIENTE',
            comentario: datos.comentario,
            fecha: AHORA,
            usuario: { id: datos.usuarioId, nombre: 'Admin' },
          },
        ],
      });
      return Promise.resolve(id);
    },
    listar: (clienteId) => {
      const filas = [...pedidos.values()].filter(
        (p) => clienteId === null || p.clienteId === clienteId,
      );
      return Promise.resolve({ filas, total: filas.length });
    },
    obtener: (id, clienteId) => {
      const pedido = pedidos.get(id);
      return Promise.resolve(
        pedido && (clienteId === null || pedido.clienteId === clienteId) ? pedido : null,
      );
    },
    cambiarEstado: (cambio) => {
      cambios.push(cambio);
      const pedido = pedidos.get(cambio.id);
      if (!pedido || control.carreraEstado) {
        if (pedido) {
          pedidos.set(cambio.id, { ...pedido, estado: 'CANCELADO' });
        }
        return Promise.resolve(false);
      }
      pedidos.set(cambio.id, {
        ...pedido,
        estado: cambio.hacia,
        entregadoEn: cambio.entregadoEn ?? pedido.entregadoEn,
        historial: [
          ...pedido.historial,
          {
            id: `h${String(pedido.historial.length)}`,
            estadoAnterior: cambio.desde,
            estadoNuevo: cambio.hacia,
            comentario: cambio.comentario,
            fecha: AHORA,
            usuario: { id: cambio.usuarioId, nombre: 'Admin' },
          },
        ],
      });
      return Promise.resolve(true);
    },
    editar: (id, _finales, datos) => {
      ediciones.push(datos);
      const pedido = pedidos.get(id);
      if (!pedido || control.carreraEditar) {
        if (pedido) {
          pedidos.set(id, { ...pedido, estado: 'ENTREGADO' });
        }
        return Promise.resolve(false);
      }
      pedidos.set(id, {
        ...pedido,
        ...datos,
        notas: datos.notas === undefined ? pedido.notas : datos.notas,
      });
      return Promise.resolve(true);
    },
  };
  return { repositorio, pedidos, cotizaciones, creados, cambios, ediciones, control };
}

function preparar() {
  const falso = crearRepositorioFalso();
  falso.cotizaciones.set(COTIZ, {
    id: COTIZ,
    clienteId: CLIENTE,
    estado: 'ACEPTADA',
    valorEstimado: '13.75',
    precioFinal: '15.00',
    solicitudId: SOLIC,
    pedidoId: null,
  });
  const servicio = crearPedidosService({ repositorio: falso.repositorio, ahora: () => AHORA });
  return { ...falso, servicio };
}

const datosCrear = {
  cotizacionId: COTIZ,
  fechaInicio: '2026-12-12',
  fechaEntregaPrevista: '2026-12-15',
  notas: 'Recoger en el local',
  comentario: 'Arrancamos el sábado',
};

describe('servicio de pedidos', () => {
  it('convierte una cotización aceptada: copia el precio final, enlaza la solicitud y crea el historial (RF-12, RN-02)', async () => {
    const { servicio, creados } = preparar();
    const pedido = await servicio.crear(ADMIN, { ...datosCrear, duracionEstimadaDias: undefined });
    expect(creados[0]).toEqual({
      clienteId: CLIENTE,
      cotizacionId: COTIZ,
      solicitudId: SOLIC,
      precioAcordado: '15.00',
      fechaInicio: new Date('2026-12-12T00:00:00.000Z'),
      fechaEntregaPrevista: new Date('2026-12-15T00:00:00.000Z'),
      duracionEstimadaDias: 4,
      notas: 'Recoger en el local',
      usuarioId: ADMIN,
      comentario: 'Arrancamos el sábado',
    });
    expect(pedido).toMatchObject({
      estado: 'PENDIENTE',
      precioAcordado: '15.00',
      fechaInicio: '2026-12-12',
      fechaEntregaPrevista: '2026-12-15',
      duracionEstimadaDias: 4,
      solicitudId: SOLIC,
      cotizacionId: COTIZ,
      notas: 'Recoger en el local',
      solicitud: { id: SOLIC, fechaDeseada: '2026-12-20', totalImagenes: 2 },
      historial: [{ estadoAnterior: null, estadoNuevo: 'PENDIENTE', usuario: { id: ADMIN } }],
    });
    expect(pedido.cotizacion?.desglose).toBeDefined();
  });

  it('sin precio final usa el valor estimado aceptado; sin solicitud, solicitudId null', async () => {
    const { servicio, cotizaciones, creados } = preparar();
    cotizaciones.set(COTIZ, {
      id: COTIZ,
      clienteId: CLIENTE,
      estado: 'ACEPTADA',
      valorEstimado: '13.75',
      precioFinal: null,
      solicitudId: null,
      pedidoId: null,
    });
    const pedido = await servicio.crear(ADMIN, datosCrear);
    expect(creados[0]).toMatchObject({ precioAcordado: '13.75', solicitudId: null });
    expect(pedido.solicitud).toBeNull();
  });

  it('404 si la cotización no existe; 409 si no está aceptada o ya tiene pedido', async () => {
    const { servicio, cotizaciones } = preparar();
    await expect(
      capturar(servicio.crear(ADMIN, { ...datosCrear, cotizacionId: SOLIC })),
    ).resolves.toMatchObject({ estado: 404, message: MENSAJE_COTIZACION_NO_EXISTE });

    const base = cotizaciones.get(COTIZ) as CotizacionParaConvertir;
    for (const estado of ['PENDIENTE', 'ENVIADA', 'RECHAZADA'] as const) {
      cotizaciones.set(COTIZ, { ...base, estado });
      const error = await capturar(servicio.crear(ADMIN, datosCrear));
      expect(error.estado).toBe(409);
      expect(error.message).toMatch(/^Solo se puede convertir en pedido una cotización aceptada/);
    }
    cotizaciones.set(COTIZ, { ...base, pedidoId: COTIZ });
    await expect(capturar(servicio.crear(ADMIN, datosCrear))).resolves.toMatchObject({
      estado: 409,
      message: MENSAJE_YA_TIENE_PEDIDO,
    });
  });

  it('409 si otra petición la convirtió a la vez (índice único)', async () => {
    const { servicio, control } = preparar();
    control.carreraCrear = true;
    await expect(capturar(servicio.crear(ADMIN, datosCrear))).resolves.toMatchObject({
      estado: 409,
      message: MENSAJE_YA_TIENE_PEDIDO,
    });
  });

  it('400 con fechas inválidas antes de escribir nada', async () => {
    const { servicio, creados } = preparar();
    const error = await capturar(
      servicio.crear(ADMIN, { ...datosCrear, fechaEntregaPrevista: '2026-12-11' }),
    );
    expect(error.estado).toBe(400);
    expect(creados).toHaveLength(0);
  });

  it('recorre PENDIENTE → EN_PROCESO → LISTO → ENTREGADO con historial y entregadoEn (RF-13)', async () => {
    const { servicio, cambios } = preparar();
    const { id } = await servicio.crear(ADMIN, datosCrear);
    await servicio.cambiarEstado(ADMIN, id, { estado: 'EN_PROCESO', comentario: null });
    const listo = await servicio.cambiarEstado(ADMIN, id, { estado: 'LISTO', comentario: 'Listo' });
    expect(listo.entregadoEn).toBeNull();
    const entregado = await servicio.cambiarEstado(ADMIN, id, {
      estado: 'ENTREGADO',
      comentario: null,
    });
    expect(entregado.estado).toBe('ENTREGADO');
    expect(entregado.entregadoEn).toBe(AHORA.toISOString());
    expect(entregado.historial.map((c) => [c.estadoAnterior, c.estadoNuevo])).toEqual([
      [null, 'PENDIENTE'],
      ['PENDIENTE', 'EN_PROCESO'],
      ['EN_PROCESO', 'LISTO'],
      ['LISTO', 'ENTREGADO'],
    ]);
    expect(cambios.map((c) => c.entregadoEn)).toEqual([undefined, undefined, AHORA]);
    // Final: ninguna transición más.
    await expect(
      capturar(servicio.cambiarEstado(ADMIN, id, { estado: 'CANCELADO', comentario: null })),
    ).resolves.toMatchObject({ estado: 409 });
  });

  it('transición inválida → 409 sin escribir; pedido inexistente → 404', async () => {
    const { servicio, cambios } = preparar();
    const { id } = await servicio.crear(ADMIN, datosCrear);
    await expect(
      capturar(servicio.cambiarEstado(ADMIN, id, { estado: 'ENTREGADO', comentario: null })),
    ).resolves.toMatchObject({
      estado: 409,
      message: mensajeTransicionPedido('PENDIENTE', 'ENTREGADO'),
    });
    expect(cambios).toHaveLength(0);
    await expect(
      capturar(servicio.cambiarEstado(ADMIN, COTIZ, { estado: 'LISTO', comentario: null })),
    ).resolves.toMatchObject({ estado: 404, message: MENSAJE_PEDIDO_NO_EXISTE });
  });

  it('carrera al cambiar de estado → 409 con el estado real', async () => {
    const { servicio, control } = preparar();
    const { id } = await servicio.crear(ADMIN, datosCrear);
    control.carreraEstado = true;
    await expect(
      capturar(servicio.cambiarEstado(ADMIN, id, { estado: 'EN_PROCESO', comentario: null })),
    ).resolves.toMatchObject({ estado: 409, message: /cancelado y ya no puede/ });
  });

  it('edita fechas, duración y notas; no en estados finales (409) ni en carrera', async () => {
    const { servicio, ediciones, control } = preparar();
    const { id } = await servicio.crear(ADMIN, datosCrear);
    const editado = await servicio.editar(id, {
      fechaEntregaPrevista: '2026-12-20',
      notas: undefined,
    });
    // La duración guardada (4) cabe en el intervalo nuevo: se conserva; las notas no cambian.
    expect(editado).toMatchObject({
      fechaEntregaPrevista: '2026-12-20',
      duracionEstimadaDias: 4,
      notas: 'Recoger en el local',
    });
    expect(ediciones[0]).not.toHaveProperty('notas');
    const conNotas = await servicio.editar(id, { notas: null, duracionEstimadaDias: 9 });
    expect(conNotas).toMatchObject({ notas: null, duracionEstimadaDias: 9 });

    control.carreraEditar = true;
    await expect(capturar(servicio.editar(id, { notas: 'x' }))).resolves.toMatchObject({
      estado: 409,
      message: 'El pedido está entregado y ya no se puede modificar.',
    });
    control.carreraEditar = false;
    await expect(capturar(servicio.editar(id, { notas: 'x' }))).resolves.toMatchObject({
      estado: 409,
    });
  });

  it('vistas: el cliente solo ve lo suyo, sin desglose, notas ni usuario del cambio (RN-05)', async () => {
    const { servicio, pedidos } = preparar();
    const { id } = await servicio.crear(ADMIN, datosCrear);
    const vista = await servicio.obtenerDelCliente(CLIENTE, id);
    expect(Object.keys(vista).sort()).toEqual(
      [
        'id',
        'estado',
        'servicio',
        'precioAcordado',
        'fechaInicio',
        'fechaEntregaPrevista',
        'duracionEstimadaDias',
        'cotizacionId',
        'solicitudId',
        'entregadoEn',
        'creadoEn',
        'actualizadoEn',
        'historial',
      ].sort(),
    );
    expect(vista.historial[0]).toEqual({
      estadoAnterior: null,
      estadoNuevo: 'PENDIENTE',
      comentario: 'Arrancamos el sábado',
      fecha: AHORA.toISOString(),
    });
    expect(vista.servicio).toEqual({ id: COTIZ, nombre: 'Piñata' });
    await expect(capturar(servicio.obtenerDelCliente(ADMIN, id))).resolves.toMatchObject({
      estado: 404,
    });
    const lista = await servicio.listarDelCliente(CLIENTE, { pagina: 1, porPagina: 20 });
    expect(lista.paginacion.total).toBe(1);
    expect(lista.datos[0]).not.toHaveProperty('historial');
    const admin = await servicio.listarAdmin({ pagina: 1, porPagina: 20 });
    expect(admin.datos[0]?.cliente.email).toBe('ana@x.test');
    await expect(servicio.obtenerAdmin(id)).resolves.toMatchObject({ id });

    // Sin cotización, el servicio sale de la solicitud (o null).
    const guardado = pedidos.get(id) as PedidoGuardado;
    const sinCotizacion = { ...guardado, cotizacion: null };
    expect(aResumenCliente(sinCotizacion).servicio).toBeNull();
    expect(
      aVistaCliente({
        ...sinCotizacion,
        solicitud: guardado.solicitud && {
          ...guardado.solicitud,
          servicio: { id: SOLIC, nombre: 'Mural' },
        },
      }).servicio,
    ).toEqual({ id: SOLIC, nombre: 'Mural' });
  });
});
