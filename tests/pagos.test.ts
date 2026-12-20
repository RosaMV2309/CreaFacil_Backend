/**
 * Pagos (4.4–4.5, borrador DERCAS v1.1): funciones puras (montos exactos, cédula, referencia,
 * resumen, plazo), esquemas, limpieza de la configuración ficticia y ramas del servicio con un
 * repositorio falso (sin base de datos). El flujo HTTP completo está en
 * `tests/integracion/pagos.integracion.test.ts`.
 */
import multer from 'multer';
import { describe, expect, it, vi } from 'vitest';

import {
  describirConfiguracionPagos,
  esConfiguracionPagosDePrueba,
} from '../scripts/limpieza-configuracion-pagos.js';
import {
  abonoPorDefecto,
  aTexto,
  calcularAnticipo,
  errorFechaPago,
  esCedulaValida,
  MENSAJE_ABONOS_EN_REVISION,
  MENSAJE_COMPROBANTE_DUPLICADO,
  MENSAJE_PEDIDO_PAGADO,
  MENSAJE_REFERENCIA_DUPLICADA,
  mensajeTopeAbono,
  montosDelPedido,
  normalizarReferencia,
  plazoDelAnticipo,
  restar,
  resumirPagos,
  sumar,
} from '../src/modules/pagos/calculo-pagos.js';
import { traducirErrorComprobante } from '../src/modules/pagos/comprobante.js';
import type {
  NuevoPago,
  PagoConPedido,
  PagosRepository,
  PedidoParaPago,
} from '../src/modules/pagos/pagos.repository.js';
import {
  esquemaPagoSaldoAlEntregar,
  esquemaReferencia,
  esquemasGuardarConfiguracion,
  esquemasPagoEfectivo,
  esquemasRechazar,
  esquemasSubirComprobante,
  MENSAJE_REFERENCIA,
} from '../src/modules/pagos/pagos.schemas.js';
import {
  crearPagosService,
  MENSAJE_COMPROBANTE_NO_EXISTE,
  MENSAJE_PAGO_NO_EXISTE,
} from '../src/modules/pagos/pagos.service.js';
import type { AvisoAgenda } from '../src/modules/agenda/agenda.calculo.js';
import type { ComprobadorAgenda } from '../src/modules/agenda/agenda.service.js';
import { crearFirmadorEnlaces } from '../src/modules/solicitudes/imagenes-solicitud.js';
import type { AlmacenamientoArchivos } from '../src/shared/almacenamiento/almacenamiento.js';
import { AppError } from '../src/shared/errors/index.js';
import { ErrorImagen } from '../src/shared/imagenes/procesar-imagen.js';
import { crearAlmacenamientoMemoria } from './helpers.js';

const AHORA = new Date('2026-12-11T15:00:00.000Z');
const HOY = '2026-12-11';
const PEDIDO = '00000000-0000-4000-8000-0000000000a1';
const PAGO = '00000000-0000-4000-8000-0000000000b1';
const CLIENTE = '00000000-0000-4000-8000-00000000000c';
const ADMIN = '00000000-0000-4000-8000-00000000000a';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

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

describe('montos exactos (función pura, sin float)', () => {
  it.each([
    ['19.88', 50, '9.94', '9.94'],
    ['10.31', 50, '5.16', '5.15'],
    ['0.01', 50, '0.01', '0.00'],
    ['0.01', 1, '0.00', '0.01'],
    ['0.05', 10, '0.01', '0.04'],
    ['0.04', 10, '0.00', '0.04'],
    ['99999.99', 100, '99999.99', '0.00'],
    ['33.33', 33, '11.00', '22.33'],
  ])(
    '%s × %i %% → anticipo %s y saldo %s (suman el precio)',
    (precio, porcentaje, anticipo, saldo) => {
      expect(calcularAnticipo(precio, porcentaje)).toBe(anticipo);
      expect(restar(precio, anticipo)).toBe(saldo);
      expect(sumar([anticipo, saldo])).toBe(precio);
    },
  );

  it('texto de centésimas, también negativas', () => {
    expect(aTexto(5n)).toBe('0.05');
    expect(aTexto(-505n)).toBe('-5.05');
    expect(sumar([])).toBe('0.00');
  });

  it('anticipo fijado manda; sin fijar se calcula con el porcentaje vigente', () => {
    expect(
      montosDelPedido(
        { precioAcordado: '20.00', porcentajeAnticipo: 50, montoAnticipo: '10.00' },
        30,
      ),
    ).toEqual({
      precioAcordado: '20.00',
      porcentajeAnticipo: 50,
      anticipo: '10.00',
      saldo: '10.00',
      anticipoFijado: true,
    });
    expect(
      montosDelPedido(
        { precioAcordado: '20.00', porcentajeAnticipo: null, montoAnticipo: null },
        30,
      ),
    ).toMatchObject({
      porcentajeAnticipo: 30,
      anticipo: '6.00',
      saldo: '14.00',
      anticipoFijado: false,
    });
  });
});

describe('cédula ecuatoriana (módulo 10, función pura)', () => {
  it.each(['1700000001', '0100000009', '0950000000', '3000000004', '2400000002'])(
    '%s es válida',
    (cedula) => {
      expect(esCedulaValida(cedula)).toBe(true);
    },
  );
  it.each([
    ['1700000002', 'dígito verificador'],
    ['2500000000', 'provincia 25'],
    ['0000000000', 'provincia 00'],
    ['1760000000', 'tercer dígito 6'],
    ['170000000', '9 dígitos'],
    ['17000000011', '11 dígitos'],
    ['17000000a1', 'letras'],
  ])('%s no es válida (%s)', (cedula) => {
    expect(esCedulaValida(cedula)).toBe(false);
  });
});

describe('referencia, resumen, plazo y fecha (funciones puras)', () => {
  it('normaliza la referencia: sin espacios ni guiones y en mayúsculas', () => {
    expect(normalizarReferencia(' ab-12 34\t-x ')).toBe('AB1234X');
  });

  const montos = montosDelPedido(
    { precioAcordado: '10.00', porcentajeAnticipo: 50, montoAnticipo: '5.00' },
    50,
  );

  it('resumen: ignora rechazados; en revisión, confirmado y total pagado', () => {
    expect(resumirPagos(montos, [])).toMatchObject({
      estadoAnticipo: 'PENDIENTE',
      estadoSaldo: 'PENDIENTE',
      anticipoConfirmado: false,
      saldoPagado: false,
      totalPagado: '0.00',
    });
    expect(
      resumirPagos(montos, [
        { tipo: 'ANTICIPO', estado: 'RECHAZADO', monto: '5.00' },
        { tipo: 'ANTICIPO', estado: 'PENDIENTE_REVISION', monto: '5.00' },
      ]),
    ).toMatchObject({ estadoAnticipo: 'EN_REVISION', totalPagado: '0.00' });
    expect(
      resumirPagos(montos, [
        { tipo: 'ANTICIPO', estado: 'CONFIRMADO', monto: '5.00' },
        { tipo: 'SALDO', estado: 'CONFIRMADO', monto: '5.00' },
      ]),
    ).toMatchObject({
      estadoAnticipo: 'CONFIRMADO',
      estadoSaldo: 'PAGADO',
      anticipoConfirmado: true,
      saldoPagado: true,
      totalPagado: '10.00',
    });
    const sinNada = montosDelPedido(
      { precioAcordado: '0.01', porcentajeAnticipo: 100, montoAnticipo: '0.01' },
      50,
    );
    expect(resumirPagos(sinNada, [])).toMatchObject({
      estadoSaldo: 'NO_APLICA',
      saldoPagado: true,
    });
  });

  it('abonos (4.8a): parcial, más del mínimo, total, en revisión y rechazados', () => {
    const abono = (estado: 'CONFIRMADO' | 'PENDIENTE_REVISION' | 'RECHAZADO', monto: string) => ({
      tipo: 'ABONO' as const,
      estado,
      monto,
    });
    // Parcial (menos del mínimo): no asegura el pedido.
    expect(resumirPagos(montos, [abono('CONFIRMADO', '2.00')])).toMatchObject({
      minimo: '5.00',
      estadoAnticipo: 'PENDIENTE',
      anticipoConfirmado: false,
      totalPagado: '2.00',
      saldoPendiente: '8.00',
      maximoPermitido: '8.00',
      faltaParaMinimo: '3.00',
    });
    // Varios abonos que suman el mínimo (también los ANTICIPO anteriores cuentan).
    expect(
      resumirPagos(montos, [
        { tipo: 'ANTICIPO', estado: 'CONFIRMADO', monto: '3.00' },
        abono('CONFIRMADO', '2.00'),
      ]),
    ).toMatchObject({
      estadoAnticipo: 'CONFIRMADO',
      anticipoConfirmado: true,
      faltaParaMinimo: '0.00',
    });
    // Más del mínimo: reduce el saldo pendiente.
    expect(resumirPagos(montos, [abono('CONFIRMADO', '7.50')])).toMatchObject({
      anticipoConfirmado: true,
      saldoPagado: false,
      saldoPendiente: '2.50',
    });
    // Total de una vez.
    expect(resumirPagos(montos, [abono('CONFIRMADO', '10.00')])).toMatchObject({
      estadoSaldo: 'PAGADO',
      saldoPagado: true,
      saldoPendiente: '0.00',
      maximoPermitido: '0.00',
    });
    // En revisión: reduce el máximo pero no el saldo; los rechazados no cuentan.
    expect(
      resumirPagos(montos, [
        abono('PENDIENTE_REVISION', '4.00'),
        abono('RECHAZADO', '6.00'),
        abono('CONFIRMADO', '1.00'),
      ]),
    ).toMatchObject({
      estadoAnticipo: 'EN_REVISION',
      totalEnRevision: '4.00',
      saldoPendiente: '9.00',
      maximoPermitido: '5.00',
    });
  });

  it('abono por defecto: lo que falta para el mínimo sin cubrir; si no, todo lo que falta', () => {
    const r = (pagos: Parameters<typeof resumirPagos>[1]) => resumirPagos(montos, pagos);
    expect(abonoPorDefecto(r([]))).toBe('5.00');
    expect(
      abonoPorDefecto(r([{ tipo: 'ABONO', estado: 'PENDIENTE_REVISION', monto: '3.00' }])),
    ).toBe('2.00');
    expect(abonoPorDefecto(r([{ tipo: 'ABONO', estado: 'CONFIRMADO', monto: '6.00' }]))).toBe(
      '4.00',
    );
    expect(
      abonoPorDefecto(r([{ tipo: 'ABONO', estado: 'PENDIENTE_REVISION', monto: '5.00' }])),
    ).toBe('5.00');
  });

  it('plazo: sin plazo no avisa; vencido solo sin anticipo confirmado y sin cancelar', () => {
    const creado = new Date('2026-12-10T10:00:00.000Z');
    expect(plazoDelAnticipo(creado, null, false, false, AHORA)).toEqual({
      anticipoVenceEn: null,
      anticipoVencido: false,
    });
    expect(plazoDelAnticipo(creado, 24, false, false, AHORA)).toEqual({
      anticipoVenceEn: '2026-12-11T10:00:00.000Z',
      anticipoVencido: true,
    });
    expect(plazoDelAnticipo(creado, 24, true, false, AHORA).anticipoVencido).toBe(false);
    expect(plazoDelAnticipo(creado, 24, false, true, AHORA).anticipoVencido).toBe(false);
    expect(plazoDelAnticipo(creado, 48, false, false, AHORA).anticipoVencido).toBe(false);
  });

  it('fecha de pago: ni futura ni de hace más de un año', () => {
    expect(errorFechaPago(HOY, HOY)).toBeNull();
    expect(errorFechaPago('2025-12-11', HOY)).toBeNull();
    expect(errorFechaPago('2026-12-12', HOY)).toBe(
      'La fecha de pago no puede ser posterior a hoy.',
    );
    expect(errorFechaPago('2025-12-10', HOY)).toBe(
      'La fecha de pago no puede ser anterior al 11/12/2025.',
    );
  });
});

describe('esquemas de pagos', () => {
  it('configuración: valores por defecto y cédula validada', () => {
    const datos = esquemasGuardarConfiguracion.body.parse({
      tipoCuenta: 'CORRIENTE',
      numeroCuenta: ' 0000000000 ',
      titular: '  Titular   Ficticio ',
      cedulaTitular: '1700000001',
      politicaDevolucion: '',
    });
    expect(datos).toEqual({
      banco: 'Banco Pichincha',
      tipoCuenta: 'CORRIENTE',
      numeroCuenta: '0000000000',
      titular: 'Titular Ficticio',
      cedulaTitular: '1700000001',
      porcentajeAnticipo: 50,
      plazoAnticipoHoras: null,
      politicaDevolucion: null,
    });
    const errores = esquemasGuardarConfiguracion.body.safeParse({
      tipoCuenta: 1,
      numeroCuenta: 5,
      titular: 7,
      cedulaTitular: 9,
      politicaDevolucion: 3,
    });
    expect(errores.error?.issues.map((i) => i.message)).toEqual(
      expect.arrayContaining([
        'El tipo de cuenta debe ser AHORROS o CORRIENTE',
        'El número de cuenta debe ser un texto',
        'La cédula del titular debe ser un texto',
        'La política de devolución debe ser un texto o null',
      ]),
    );
    expect(
      esquemasGuardarConfiguracion.body.safeParse(undefined).error?.issues.map((i) => i.message),
    ).toEqual(
      expect.arrayContaining([
        'El tipo de cuenta es obligatorio',
        'El número de cuenta es obligatorio',
        'La cédula del titular es obligatoria',
      ]),
    );
  });

  it('mensajes de tipo, motivo y cuerpo no válido', () => {
    expect(esquemaReferencia.safeParse(1234).error?.issues[0]?.message).toBe(MENSAJE_REFERENCIA);
    const efectivo = (cuerpo: unknown) =>
      esquemasPagoEfectivo.body.safeParse(cuerpo).error?.issues.map((i) => i.message) ?? [];
    // 4.8a: el tipo es opcional (todo pago nuevo es un ABONO); el monto sigue siendo obligatorio.
    expect(efectivo({})).toContain('El monto es obligatorio');
    expect(efectivo({}).some((m) => m.startsWith('El tipo'))).toBe(false);
    expect(efectivo({ tipo: 'TOTAL' })).toContain(
      'El tipo de pago debe ser ANTICIPO, SALDO o ABONO',
    );
    const rechazo = (cuerpo: unknown) =>
      esquemasRechazar.body.safeParse(cuerpo).error?.issues[0]?.message;
    expect(rechazo({})).toBe('El motivo del rechazo es obligatorio');
    expect(rechazo({ motivo: 5 })).toBe('El motivo del rechazo debe ser un texto');
    expect(esquemasSubirComprobante.body.safeParse('texto').success).toBe(false);
  });

  it('referencia: normalizada y entre 4 y 30 caracteres', () => {
    expect(esquemaReferencia.parse(' 001-234 ')).toBe('001234');
    expect(esquemaReferencia.safeParse('a-b').success).toBe(false);
    expect(esquemaReferencia.safeParse('x'.repeat(31)).success).toBe(false);
    expect(esquemaReferencia.safeParse(undefined).error?.issues[0]?.message).toBe(
      'La referencia de la transferencia es obligatoria',
    );
  });

  it('formulario del comprobante: campos vacíos = no enviados; monto opcional; campos extra → error', () => {
    const vacio = esquemasSubirComprobante.body.safeParse({
      referencia: ' ',
      fechaPago: '',
      monto: '',
    });
    expect(vacio.error?.issues.map((i) => i.path.join('.'))).toEqual(['referencia', 'fechaPago']);
    const conMonto = esquemasSubirComprobante.body.safeParse({
      referencia: 'ABCD',
      fechaPago: HOY,
      monto: '2.5',
    });
    expect(conMonto.success && conMonto.data.monto).toBe('2.50');
    for (const monto of ['0', '-1', '1.234']) {
      expect(
        esquemasSubirComprobante.body.safeParse({ referencia: 'ABCD', fechaPago: HOY, monto })
          .success,
      ).toBe(false);
    }
    expect(
      esquemasSubirComprobante.body.safeParse({ referencia: 'ABCD', fechaPago: HOY, tipo: 'SALDO' })
        .success,
    ).toBe(false);
  });

  it('pago final: referencia obligatoria en transferencia y prohibida en efectivo', () => {
    expect(
      esquemaPagoSaldoAlEntregar.safeParse({ metodo: 'TRANSFERENCIA', fechaPago: HOY }).success,
    ).toBe(false);
    expect(
      esquemaPagoSaldoAlEntregar.safeParse({
        metodo: 'EFECTIVO',
        fechaPago: HOY,
        referencia: 'ABCD',
      }).success,
    ).toBe(false);
    expect(esquemaPagoSaldoAlEntregar.safeParse({ fechaPago: HOY }).error?.issues[0]?.message).toBe(
      'El método del pago final es obligatorio (TRANSFERENCIA o EFECTIVO)',
    );
  });
});

describe('limpieza de la configuración de pagos ficticia', () => {
  it('solo la de titular [newman] y cuenta de ceros', () => {
    expect(esConfiguracionPagosDePrueba('[newman] Titular', '0000000000')).toBe(true);
    expect(esConfiguracionPagosDePrueba('[newman] Titular', '2200000000')).toBe(false);
    expect(esConfiguracionPagosDePrueba('Titular real', '0000000000')).toBe(false);
    expect(describirConfiguracionPagos(false, false)).toEqual([
      'Configuración de pagos de prueba: ninguna (la real, si existe, no se toca).',
    ]);
    expect(describirConfiguracionPagos(true, true)).toEqual([
      'SIMULACIÓN: se borraría la configuración de pagos ficticia de newman.',
    ]);
    expect(describirConfiguracionPagos(true, false)).toEqual([
      'Configuración de pagos ficticia de newman borrada.',
    ]);
  });
});

describe('recepción del comprobante (multer)', () => {
  it('traduce los errores de multer', () => {
    const grande = traducirErrorComprobante(new multer.MulterError('LIMIT_FILE_SIZE'), 1024);
    expect(grande.estado).toBe(413);
    const otro = traducirErrorComprobante(new multer.MulterError('LIMIT_UNEXPECTED_FILE'), 1024);
    expect(otro.detalles?.[0]?.campo).toBe('comprobante');
    expect(traducirErrorComprobante(new multer.MulterError('LIMIT_FIELD_COUNT'), 1).estado).toBe(
      400,
    );
    expect(traducirErrorComprobante(new Error('roto'), 1).codigo).toBe('SOLICITUD_INVALIDA');
  });
});

// ---------------------------------------------------------------------------
// Servicio con un repositorio falso
// ---------------------------------------------------------------------------

const pagoBase: PagoConPedido = {
  id: PAGO,
  pedidoId: PEDIDO,
  tipo: 'ANTICIPO',
  metodo: 'TRANSFERENCIA',
  monto: '5.00',
  estado: 'PENDIENTE_REVISION',
  referencia: 'ABC123',
  claveComprobante: 'privado:comprobante.jpg',
  fechaPago: new Date(`${HOY}T00:00:00.000Z`),
  comentario: null,
  motivoRechazo: null,
  registradoPor: { id: CLIENTE, nombre: 'Ana' },
  revisadoPor: null,
  revisadoEn: null,
  createdAt: AHORA,
  pedido: { id: PEDIDO, clienteId: CLIENTE, estado: 'PENDIENTE', precioAcordado: '10.00' },
  cliente: { id: CLIENTE, nombre: 'Ana', email: 'ana@x.test', telefono: null },
};

function preparar(
  opciones: { almacenamiento?: AlmacenamientoArchivos; agenda?: ComprobadorAgenda } = {},
) {
  const estado = {
    pedido: {
      id: PEDIDO,
      clienteId: CLIENTE,
      cliente: pagoBase.cliente,
      estado: 'PENDIENTE',
      precioAcordado: '10.00',
      porcentajeAnticipo: 50,
      montoAnticipo: '5.00',
      anticipoConfirmadoEn: null,
      fechaInicio: '2027-01-10',
      fechaEntregaPrevista: '2027-01-12',
      createdAt: AHORA,
      pagos: [],
    } as PedidoParaPago,
    pago: pagoBase as PagoConPedido | null,
    duplicados: [] as { referencia: boolean; hash: boolean }[],
    registrar: 'ok' as 'ok' | 'carrera' | 'excede' | 'falla',
    confirmar: true,
    rechazar: true,
    registrados: [] as NuevoPago[],
  };
  const repositorio: PagosRepository = {
    obtenerConfiguracion: () => Promise.resolve(null),
    guardarConfiguracion: () => Promise.reject(new Error('no se usa')),
    obtenerPedido: () => Promise.resolve(estado.pedido),
    buscarDuplicados: () =>
      Promise.resolve(estado.duplicados.shift() ?? { referencia: false, hash: false }),
    registrar: (pago) => {
      estado.registrados.push(pago);
      if (estado.registrar === 'falla') {
        return Promise.reject(new Error('BD caída'));
      }
      if (estado.registrar === 'carrera') {
        return Promise.resolve({ ok: false as const, motivo: 'duplicado' as const });
      }
      if (estado.registrar === 'excede') {
        return Promise.resolve({ ok: false as const, motivo: 'excede' as const });
      }
      return Promise.resolve({ ok: true as const, id: PAGO });
    },
    obtenerPago: () => Promise.resolve(estado.pago),
    confirmar: () => Promise.resolve(estado.confirmar),
    rechazar: () => Promise.resolve(estado.rechazar),
    listar: () => Promise.resolve({ filas: [], total: 0 }),
  };
  const almacenamiento = opciones.almacenamiento ?? crearAlmacenamientoMemoria();
  const avisar = vi.fn();
  const firmador = crearFirmadorEnlaces({
    secreto: 's'.repeat(64),
    segundos: 300,
    ahora: () => AHORA,
    ambito: 'comprobante-pago',
  });
  const procesar = vi.fn(() =>
    Promise.resolve({
      contenido: Buffer.from('procesada'),
      tipoMime: 'image/jpeg' as const,
      extension: 'jpg' as const,
      ancho: 1,
      alto: 1,
    }),
  );
  const servicio = crearPagosService({
    repositorio,
    almacenamiento,
    firmador,
    urlBase: 'http://api.test',
    uuid: () => '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b',
    tamanoMaximo: 100,
    procesar,
    ahora: () => AHORA,
    avisar,
    ...(opciones.agenda ? { agenda: opciones.agenda } : {}),
  });
  return { servicio, estado, avisar, procesar, almacenamiento, firmador };
}

const datosSubida = { referencia: 'ABC123', fechaPago: HOY };

describe('servicio de pagos: comprobante', () => {
  it('imagen dañada, demasiado grande o error inesperado del procesador', async () => {
    const { servicio, procesar, estado } = preparar();
    procesar.mockRejectedValueOnce(new ErrorImagen('no-decodificable'));
    await expect(
      capturar(servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG })),
    ).resolves.toMatchObject({ estado: 400, detalles: [{ campo: 'comprobante' }] });
    procesar.mockRejectedValueOnce(new Error('sharp roto'));
    await expect(
      servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG }),
    ).rejects.toThrow('sharp roto');
    const grande = Buffer.concat([JPEG, Buffer.alloc(200)]);
    await expect(
      capturar(servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: grande })),
    ).resolves.toMatchObject({ estado: 413 });
    expect(estado.registrados).toHaveLength(0);
  });

  it('si falla la BD, borra el archivo y relanza; si borrar falla, avisa', async () => {
    const almacenamiento = crearAlmacenamientoMemoria();
    const { servicio, estado, avisar } = preparar({
      almacenamiento: { ...almacenamiento, eliminar: () => Promise.reject(new Error('EPERM')) },
    });
    estado.registrar = 'falla';
    await expect(
      servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG }),
    ).rejects.toThrow('BD caída');
    expect(avisar).toHaveBeenCalledWith(
      expect.stringMatching(/No se pudo borrar el comprobante privado/),
      expect.any(Error),
    );
  });

  it('carrera (índice único): explica qué chocó y borra el archivo', async () => {
    const { servicio, estado, almacenamiento } = preparar();
    estado.registrar = 'carrera';
    const casos: [{ referencia: boolean; hash: boolean }, string][] = [
      [{ referencia: true, hash: false }, MENSAJE_REFERENCIA_DUPLICADA],
      [{ referencia: false, hash: true }, MENSAJE_COMPROBANTE_DUPLICADO],
      [{ referencia: false, hash: false }, MENSAJE_REFERENCIA_DUPLICADA],
    ];
    for (const [duplicado, mensaje] of casos) {
      // 1.ª consulta (antes de guardar): sin duplicados; 2.ª (tras el P2002): el choque.
      estado.duplicados = [{ referencia: false, hash: false }, duplicado];
      await expect(
        capturar(servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG })),
      ).resolves.toMatchObject({ estado: 409, message: mensaje });
    }
    expect([
      ...(almacenamiento as ReturnType<typeof crearAlmacenamientoMemoria>).archivos.keys(),
    ]).toEqual([]);
  });

  it('abonos: tope de lo que falta, pedido pagado y abonos en revisión que lo cubren todo', async () => {
    const { servicio, estado } = preparar();
    const efectivo = (monto: string) =>
      capturar(
        servicio.registrarAdmin(ADMIN, PEDIDO, 'EFECTIVO', {
          monto,
          fechaPago: HOY,
          comentario: null,
        }),
      );
    // Precio 10.00, nada pagado: 10.01 supera lo que falta → 400 en «monto».
    await expect(efectivo('10.01')).resolves.toMatchObject({
      estado: 400,
      detalles: [{ campo: 'monto', mensaje: mensajeTopeAbono('10.00') }],
    });
    // Sin monto, el cliente abona lo que falta para el mínimo (5.00).
    await servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG });
    expect(estado.registrados.at(-1)).toMatchObject({ tipo: 'ABONO', monto: '5.00' });
    // Con un abono de 3.00 en revisión, lo que falta para el mínimo sin cubrir es 2.00.
    estado.pedido = { ...estado.pedido, pagos: [{ ...pagoBase, monto: '3.00' }] };
    await servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG });
    expect(estado.registrados.at(-1)).toMatchObject({ monto: '2.00' });
    // Mínimo ya confirmado: sin monto propone todo lo que falta (10 − 6 = 4.00).
    estado.pedido = {
      ...estado.pedido,
      pagos: [{ ...pagoBase, monto: '6.00', estado: 'CONFIRMADO' }],
    };
    await servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG });
    expect(estado.registrados.at(-1)).toMatchObject({ monto: '4.00' });
    // Abonos en revisión por todo lo que falta → 409.
    estado.pedido = { ...estado.pedido, pagos: [{ ...pagoBase, monto: '10.00' }] };
    await expect(
      capturar(servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG })),
    ).resolves.toMatchObject({ estado: 409, message: MENSAJE_ABONOS_EN_REVISION });
    // Todo confirmado → 409 «ya está pagado».
    estado.pedido = {
      ...estado.pedido,
      pagos: [{ ...pagoBase, monto: '10.00', estado: 'CONFIRMADO' }],
    };
    await expect(efectivo('0.01')).resolves.toMatchObject({
      estado: 409,
      message: MENSAJE_PEDIDO_PAGADO,
    });
    // Pedido sin mínimo (0.00): admite abonos hasta el precio.
    estado.pedido = { ...estado.pedido, montoAnticipo: '0.00', pagos: [] };
    await expect(
      servicio.registrarAdmin(ADMIN, PEDIDO, 'EFECTIVO', {
        monto: '10.00',
        fechaPago: HOY,
        comentario: null,
      }),
    ).resolves.toMatchObject({ pedidoId: PEDIDO });
  });

  it('carreras de la admin: referencia repetida → 409; el abono ya no cabe → 409 con el máximo; fecha futura → 400', async () => {
    const { servicio, estado } = preparar();
    estado.registrar = 'carrera';
    await expect(
      capturar(
        servicio.registrarAdmin(ADMIN, PEDIDO, 'EFECTIVO', {
          tipo: 'SALDO',
          monto: '5.00',
          fechaPago: HOY,
          comentario: null,
        }),
      ),
    ).resolves.toMatchObject({ estado: 409, message: MENSAJE_REFERENCIA_DUPLICADA });
    estado.registrar = 'excede';
    await expect(
      capturar(
        servicio.registrarAdmin(ADMIN, PEDIDO, 'EFECTIVO', {
          monto: '5.00',
          fechaPago: HOY,
          comentario: null,
        }),
      ),
    ).resolves.toMatchObject({ estado: 409, message: mensajeTopeAbono('10.00') });
    await expect(
      capturar(servicio.subirComprobante(CLIENTE, PEDIDO, datosSubida, { contenido: JPEG })),
    ).resolves.toMatchObject({ estado: 409, message: mensajeTopeAbono('10.00') });
    await expect(
      capturar(
        servicio.registrarAdmin(ADMIN, PEDIDO, 'EFECTIVO', {
          tipo: 'SALDO',
          monto: '5.00',
          fechaPago: '2026-12-12',
          comentario: null,
        }),
      ),
    ).resolves.toMatchObject({ estado: 400, detalles: [{ campo: 'fechaPago' }] });
  });
});

describe('servicio de pagos: aviso de agenda al confirmar el anticipo (RF-18, RN-04, RN-06)', () => {
  const aviso: AvisoAgenda = {
    hayConflicto: true,
    confirmados: [],
    tentativos: [],
    mensaje: 'Las fechas se cruzan con 1 trabajo confirmado.',
  };
  function conAgenda() {
    const comprobar = vi.fn<ComprobadorAgenda['comprobar']>(() => Promise.resolve(aviso));
    return { comprobar, ...preparar({ agenda: { comprobar } }) };
  }
  const efectivo = (tipo: 'ANTICIPO' | 'SALDO', monto: string) => ({
    tipo,
    monto,
    fechaPago: HOY,
    comentario: null,
  });

  it('registrar el anticipo: avisa ANTES de guardar, excluye el propio pedido y no bloquea', async () => {
    const { servicio, comprobar, estado } = conAgenda();
    const res = await servicio.registrarAdmin(
      ADMIN,
      PEDIDO,
      'EFECTIVO',
      efectivo('ANTICIPO', '5.00'),
    );
    expect(res.avisoAgenda).toEqual(aviso);
    expect(comprobar).toHaveBeenCalledWith({ inicio: '2027-01-10', fin: '2027-01-12' }, PEDIDO);
    expect(estado.registrados).toHaveLength(1);
  });

  it('un abono que no completa el mínimo no cambia la agenda: avisoAgenda null', async () => {
    const { servicio, comprobar } = conAgenda();
    const res = await servicio.registrarAdmin(ADMIN, PEDIDO, 'EFECTIVO', efectivo('SALDO', '4.99'));
    expect(res.avisoAgenda).toBeNull();
    expect(comprobar).not.toHaveBeenCalled();
  });

  it('confirmar el comprobante del anticipo: avisoAgenda; sin agenda o pedido terminado: null', async () => {
    const preparado = conAgenda();
    await expect(preparado.servicio.confirmar(ADMIN, PAGO)).resolves.toMatchObject({
      avisoAgenda: aviso,
    });
    preparado.estado.pedido = { ...preparado.estado.pedido, estado: 'ENTREGADO' };
    await expect(preparado.servicio.confirmar(ADMIN, PAGO)).resolves.toMatchObject({
      avisoAgenda: null,
    });
    const sinAgenda = preparar();
    await expect(sinAgenda.servicio.confirmar(ADMIN, PAGO)).resolves.toMatchObject({
      avisoAgenda: null,
    });
    // Un abono que no llega al mínimo, o un pedido que ya ocupa la agenda: sin aviso.
    preparado.estado.pago = { ...pagoBase, monto: '1.00' };
    preparado.estado.pedido = { ...preparado.estado.pedido, estado: 'LISTO' };
    await expect(preparado.servicio.confirmar(ADMIN, PAGO)).resolves.toMatchObject({
      avisoAgenda: null,
    });
    preparado.estado.pago = pagoBase;
    preparado.estado.pedido = { ...preparado.estado.pedido, anticipoConfirmadoEn: AHORA };
    await expect(preparado.servicio.confirmar(ADMIN, PAGO)).resolves.toMatchObject({
      avisoAgenda: null,
    });
    expect(preparado.comprobar).toHaveBeenCalledTimes(1);
  });
});

describe('servicio de pagos: verificación en carrera', () => {
  it('confirmar o rechazar cuando otra petición ya lo cambió → 409 con el estado real', async () => {
    const { servicio, estado } = preparar();
    // El pago se leyó pendiente, pero el UPDATE condicionado no se aplicó (otra petición ganó).
    estado.confirmar = false;
    estado.rechazar = false;
    await expect(capturar(servicio.confirmar(ADMIN, PAGO))).resolves.toMatchObject({
      estado: 409,
      message: /^Solo se puede confirmar un pago pendiente de revisión/,
    });
    await expect(capturar(servicio.rechazar(ADMIN, PAGO, 'Motivo'))).resolves.toMatchObject({
      estado: 409,
      message: /Este pago está pendiente de revisión\.$/,
    });
  });
});

describe('servicio de pagos: enlaces y lectura de comprobantes', () => {
  it('Cloudinary: URL firmada del proveedor; si no puede, url null y aviso', async () => {
    const caducaEn = new Date('2026-12-11T15:05:00.000Z');
    const acceso = vi.fn<NonNullable<AlmacenamientoArchivos['accesoPrivado']>>();
    const base = crearAlmacenamientoMemoria();
    const { servicio, estado, avisar } = preparar({
      almacenamiento: { ...base, accesoPrivado: acceso },
    });
    estado.pago = { ...pagoBase, claveComprobante: 'cloudinary-privado:creafacil/x' };
    acceso.mockResolvedValueOnce({ tipo: 'url', url: 'https://cdn.test/firmada', caducaEn });
    await expect(servicio.enlaceComprobanteAdmin(PAGO)).resolves.toEqual({
      url: 'https://cdn.test/firmada',
      caducaEn: caducaEn.toISOString(),
    });
    acceso.mockResolvedValueOnce({ tipo: 'contenido', contenido: Buffer.from('x') });
    await expect(servicio.enlaceComprobanteAdmin(PAGO)).resolves.toEqual({
      url: null,
      caducaEn: null,
    });
    acceso.mockRejectedValueOnce(new Error('Cloudinary caído'));
    await expect(servicio.enlaceComprobanteAdmin(PAGO)).resolves.toEqual({
      url: null,
      caducaEn: null,
    });
    expect(avisar).toHaveBeenCalledTimes(1);
  });

  it('sin acceso privado en el almacenamiento: url null', async () => {
    const memoria = crearAlmacenamientoMemoria();
    const base: AlmacenamientoArchivos = {
      guardar: (archivo) => memoria.guardar(archivo),
      eliminar: (clave) => memoria.eliminar(clave),
      urlPublica: (clave) => memoria.urlPublica(clave),
    };
    const { servicio, estado } = preparar({ almacenamiento: base });
    estado.pago = { ...pagoBase, claveComprobante: 'cloudinary-privado:creafacil/x' };
    await expect(servicio.enlaceComprobanteAdmin(PAGO)).resolves.toEqual({
      url: null,
      caducaEn: null,
    });
    // Y la ruta de disco tampoco puede servirlo.
    const { caduca, firma } = crearFirmadorEnlaces({
      secreto: 's'.repeat(64),
      segundos: 300,
      ahora: () => AHORA,
      ambito: 'comprobante-pago',
    }).firmar(PAGO);
    estado.pago = pagoBase;
    await expect(capturar(servicio.leerComprobante(PAGO, caduca, firma))).resolves.toMatchObject({
      estado: 404,
      message: MENSAJE_COMPROBANTE_NO_EXISTE,
    });
  });

  it('enlace del cliente: un pago que no es de su pedido → 404', async () => {
    const { servicio } = preparar();
    await expect(
      capturar(servicio.enlaceComprobanteCliente(CLIENTE, PEDIDO, PAGO)),
    ).resolves.toMatchObject({ estado: 404, message: MENSAJE_PAGO_NO_EXISTE });
  });

  it('lectura por la ruta de disco: firma, existencia, proveedor y errores del almacenamiento', async () => {
    const acceso = vi.fn<NonNullable<AlmacenamientoArchivos['accesoPrivado']>>();
    const { servicio, estado, firmador, avisar } = preparar({
      almacenamiento: { ...crearAlmacenamientoMemoria(), accesoPrivado: acceso },
    });
    const { caduca, firma } = firmador.firmar(PAGO);
    await expect(
      capturar(servicio.leerComprobante(PAGO, caduca, 'x'.repeat(43))),
    ).resolves.toMatchObject({ estado: 403 });
    estado.pago = null;
    await expect(capturar(servicio.leerComprobante(PAGO, caduca, firma))).resolves.toMatchObject({
      estado: 404,
    });
    estado.pago = { ...pagoBase, claveComprobante: 'cloudinary-privado:x' };
    await expect(capturar(servicio.leerComprobante(PAGO, caduca, firma))).resolves.toMatchObject({
      estado: 404,
    });
    estado.pago = pagoBase;
    acceso.mockRejectedValueOnce(new Error('no existe'));
    await expect(capturar(servicio.leerComprobante(PAGO, caduca, firma))).resolves.toMatchObject({
      estado: 404,
    });
    expect(avisar).toHaveBeenCalledTimes(1);
    acceso.mockResolvedValueOnce({ tipo: 'url', url: 'https://x', caducaEn: AHORA });
    await expect(capturar(servicio.leerComprobante(PAGO, caduca, firma))).resolves.toMatchObject({
      estado: 404,
    });
    acceso.mockResolvedValueOnce({ tipo: 'contenido', contenido: Buffer.from('img') });
    await expect(servicio.leerComprobante(PAGO, caduca, firma)).resolves.toEqual({
      contenido: Buffer.from('img'),
      tipoMime: 'image/jpeg',
      segundosRestantes: 300,
    });
  });

  it('el aviso por defecto usa console.warn', async () => {
    const aviso = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const base = crearAlmacenamientoMemoria();
    const servicio = crearPagosService({
      repositorio: {
        obtenerPago: () =>
          Promise.resolve({ ...pagoBase, claveComprobante: 'cloudinary-privado:x' }),
      } as unknown as PagosRepository,
      almacenamiento: { ...base, accesoPrivado: () => Promise.reject(new Error('caído')) },
      firmador: crearFirmadorEnlaces({ secreto: 's', segundos: 60 }),
      urlBase: 'http://api.test',
      uuid: () => '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b',
    });
    await servicio.enlaceComprobanteAdmin(PAGO);
    expect(aviso).toHaveBeenCalledTimes(1);
    aviso.mockRestore();
  });
});
