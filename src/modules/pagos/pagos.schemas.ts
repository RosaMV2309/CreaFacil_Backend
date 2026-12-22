import { z } from 'zod';

import { esquemaPaginacion, esquemaParamsId } from '../../shared/utils/consultas.js';
import {
  conCuerpoPorDefecto,
  cuerpoEstricto,
  textoNormalizado,
} from '../../shared/utils/esquemas.js';
import { crearEsquemaPrecio } from '../../shared/utils/precio.js';
import { esFechaDeCalendario } from '../solicitudes/solicitudes.schemas.js';
import {
  BANCO_POR_DEFECTO,
  esCedulaValida,
  ESTADOS_PAGO,
  METODOS_PAGO,
  normalizarReferencia,
  PORCENTAJE_ANTICIPO_POR_DEFECTO,
  TIPOS_CUENTA,
  TIPOS_PAGO,
} from './calculo-pagos.js';

/**
 * Validación de entrada de los pagos (borrador DERCAS v1.1; RNF-04). Abonos (4.8a): el cliente y la
 * administradora indican el monto de cada abono (> 0, dos decimales); el servicio comprueba con el
 * pedido bloqueado que no supere lo que falta. Si el cliente no lo indica, el servidor propone el
 * que falta para el mínimo (compatibilidad con la app anterior).
 */

export const POLITICA_MAX = 2000;
export const COMENTARIO_PAGO_MAX = 500;
export const MOTIVO_MIN = 5;
export const MOTIVO_MAX = 500;
/** Plazo máximo configurable del anticipo: un año, en horas. */
export const PLAZO_MAXIMO_HORAS = 8760;

export const MENSAJE_REFERENCIA =
  'La referencia debe tener entre 4 y 30 letras o números (los espacios y guiones no cuentan)';
export const MENSAJE_FECHA_PAGO =
  'La fecha de pago es obligatoria y debe tener el formato AAAA-MM-DD (por ejemplo 2026-12-11)';
export const MENSAJE_CEDULA =
  'La cédula del titular no es válida: revisa los 10 dígitos (se comprueba el dígito verificador)';

/** En multipart un campo vacío equivale a «no enviado». */
const vacioANoEnviado = (valor: unknown) =>
  typeof valor === 'string' && valor.trim() === '' ? undefined : valor;

/** Referencia de transferencia → normalizada (sin espacios ni guiones, en mayúsculas). */
export const esquemaReferencia = z
  .string({
    error: (issue) =>
      issue.input === undefined
        ? 'La referencia de la transferencia es obligatoria'
        : MENSAJE_REFERENCIA,
  })
  .transform(normalizarReferencia)
  .pipe(z.string().regex(/^[A-Z0-9]{4,30}$/, MENSAJE_REFERENCIA));

/** Fecha del pago (día). Que no sea futura ni demasiado antigua lo comprueba el servicio. */
export const esquemaFechaPago = z
  .string({ error: MENSAJE_FECHA_PAGO })
  .trim()
  .refine(esFechaDeCalendario, MENSAJE_FECHA_PAGO);

const comentario = z
  .string({ error: 'El comentario debe ser un texto o null' })
  .trim()
  .max(COMENTARIO_PAGO_MAX, `El comentario no puede superar ${COMENTARIO_PAGO_MAX} caracteres`)
  .nullable()
  .optional()
  .transform((valor) => (valor === '' || valor === undefined ? null : valor));

const entero = (mensaje: string, minimo: number, maximo: number) =>
  z.number({ error: mensaje }).int(mensaje).min(minimo, mensaje).max(maximo, mensaje);

/** PUT /admin/configuracion-pagos: reemplaza la configuración completa. */
export const esquemasGuardarConfiguracion = {
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        banco: textoNormalizado('El banco', 2, 80).default(BANCO_POR_DEFECTO),
        tipoCuenta: z.enum(TIPOS_CUENTA, {
          error: (issue) =>
            issue.input === undefined
              ? 'El tipo de cuenta es obligatorio'
              : 'El tipo de cuenta debe ser AHORROS o CORRIENTE',
        }),
        numeroCuenta: z
          .string({
            error: (issue) =>
              issue.input === undefined
                ? 'El número de cuenta es obligatorio'
                : 'El número de cuenta debe ser un texto',
          })
          .trim()
          .regex(/^\d{6,20}$/, 'El número de cuenta debe tener solo dígitos (entre 6 y 20)'),
        titular: textoNormalizado('El titular', 3, 120),
        cedulaTitular: z
          .string({
            error: (issue) =>
              issue.input === undefined
                ? 'La cédula del titular es obligatoria'
                : 'La cédula del titular debe ser un texto',
          })
          .trim()
          .refine(esCedulaValida, MENSAJE_CEDULA),
        porcentajeAnticipo: entero(
          'El porcentaje del anticipo debe ser un número entero entre 1 y 100',
          1,
          100,
        ).default(PORCENTAJE_ANTICIPO_POR_DEFECTO),
        plazoAnticipoHoras: entero(
          `El plazo del anticipo debe ser un número entero de horas entre 1 y ${PLAZO_MAXIMO_HORAS}, o null (sin plazo)`,
          1,
          PLAZO_MAXIMO_HORAS,
        )
          .nullable()
          .default(null),
        politicaDevolucion: z
          .string({ error: 'La política de devolución debe ser un texto o null' })
          .trim()
          .max(
            POLITICA_MAX,
            `La política de devolución no puede superar ${POLITICA_MAX} caracteres`,
          )
          .nullable()
          .optional()
          .transform((valor) => (valor === '' || valor === undefined ? null : valor)),
      },
      'banco, tipoCuenta, numeroCuenta, titular, cedulaTitular, porcentajeAnticipo, plazoAnticipoHoras y politicaDevolucion',
    ),
  ),
};
export type DatosConfiguracionPagos = z.output<typeof esquemasGuardarConfiguracion.body>;

/** El cuerpo de multer no tiene prototipo: se copia a un objeto normal antes de validarlo. */
const aObjetoNormal = (valor: unknown) =>
  typeof valor === 'object' && valor !== null && !Array.isArray(valor) ? { ...valor } : valor;

/** POST /pedidos/:id/pagos (multipart): anticipo por transferencia con comprobante. */
export const esquemasSubirComprobante = {
  params: esquemaParamsId,
  body: z.preprocess(
    aObjetoNormal,
    conCuerpoPorDefecto(
      cuerpoEstricto(
        {
          referencia: z.preprocess(vacioANoEnviado, esquemaReferencia),
          fechaPago: z.preprocess(vacioANoEnviado, esquemaFechaPago),
          monto: z.preprocess(vacioANoEnviado, crearEsquemaPrecio('El monto').optional()),
        },
        'referencia, fechaPago, monto y comprobante (imagen)',
      ),
    ),
  ),
};
export type DatosSubirComprobante = z.output<typeof esquemasSubirComprobante.body>;

/**
 * Tipo del pago que registra la administradora. Desde la 4.8a es OPCIONAL y solo se acepta por
 * compatibilidad con el panel anterior: todo pago nuevo se guarda como ABONO.
 */
const tipoPago = z
  .enum(TIPOS_PAGO, { error: 'El tipo de pago debe ser ANTICIPO, SALDO o ABONO' })
  .optional();

/** POST /admin/pedidos/:id/pagos/efectivo: efectivo recibido (sin comprobante). */
export const esquemasPagoEfectivo = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        tipo: tipoPago,
        monto: crearEsquemaPrecio('El monto'),
        fechaPago: esquemaFechaPago,
        comentario,
      },
      'tipo, monto, fechaPago y comentario',
    ),
  ),
};
export type DatosPagoEfectivo = z.output<typeof esquemasPagoEfectivo.body>;

/** POST /admin/pedidos/:id/pagos/transferencia: transferencia ya verificada por la administradora. */
export const esquemasPagoTransferenciaAdmin = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        tipo: tipoPago,
        monto: crearEsquemaPrecio('El monto'),
        fechaPago: esquemaFechaPago,
        referencia: esquemaReferencia,
        comentario,
      },
      'tipo, monto, fechaPago, referencia y comentario',
    ),
  ),
};
export type DatosPagoTransferenciaAdmin = z.output<typeof esquemasPagoTransferenciaAdmin.body>;

/** PATCH /admin/pagos/:id/confirmar: sin cuerpo. */
export const esquemasConfirmar = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(cuerpoEstricto({}, 'ningún campo (no envíes cuerpo)')),
};

/** PATCH /admin/pagos/:id/rechazar {motivo}. */
export const esquemasRechazar = {
  params: esquemaParamsId,
  body: conCuerpoPorDefecto(
    cuerpoEstricto(
      {
        motivo: z
          .string({
            error: (issue) =>
              issue.input === undefined
                ? 'El motivo del rechazo es obligatorio'
                : 'El motivo del rechazo debe ser un texto',
          })
          .trim()
          .min(MOTIVO_MIN, `El motivo del rechazo debe tener al menos ${MOTIVO_MIN} caracteres`)
          .max(MOTIVO_MAX, `El motivo del rechazo no puede superar ${MOTIVO_MAX} caracteres`),
      },
      'motivo',
    ),
  ),
};
export type DatosRechazar = z.output<typeof esquemasRechazar.body>;

/** GET /admin/pagos?estado&tipo&pagina&porPagina */
export const esquemasListar = {
  query: z.object({
    ...esquemaPaginacion,
    estado: z
      .enum(ESTADOS_PAGO, {
        error: 'El estado debe ser PENDIENTE_REVISION, CONFIRMADO o RECHAZADO',
      })
      .optional(),
    tipo: z.enum(TIPOS_PAGO, { error: 'El tipo debe ser ANTICIPO, SALDO o ABONO' }).optional(),
  }),
};
export type FiltroPagos = z.output<typeof esquemasListar.query>;

export const esquemasId = { params: esquemaParamsId };

/** GET /pedidos/:id/pagos/:pagoId/comprobante */
export const esquemasComprobanteCliente = {
  params: z.object({
    id: z.uuid({ error: 'El id debe ser un UUID válido' }),
    pagoId: z.uuid({ error: 'El id del pago debe ser un UUID válido' }),
  }),
};

export const MENSAJE_ENLACE_COMPROBANTE = 'El enlace del comprobante no es válido o ha caducado.';

/** Enlace temporal del comprobante guardado en el disco del servidor. */
export const esquemasArchivoComprobante = {
  params: z.object({ pagoId: z.uuid({ error: MENSAJE_ENLACE_COMPROBANTE }) }),
  query: z.object({
    caduca: z
      .string({ error: MENSAJE_ENLACE_COMPROBANTE })
      .regex(/^\d{1,12}$/, MENSAJE_ENLACE_COMPROBANTE)
      .transform(Number),
    firma: z
      .string({ error: MENSAJE_ENLACE_COMPROBANTE })
      .regex(/^[\w-]{43}$/, MENSAJE_ENLACE_COMPROBANTE),
  }),
};

/** Pago final al entregar (PATCH /admin/pedidos/:id/estado con estado ENTREGADO). */
export const esquemaPagoSaldoAlEntregar = cuerpoEstricto(
  {
    metodo: z.enum(METODOS_PAGO, {
      error: (issue) =>
        issue.input === undefined
          ? 'El método del pago final es obligatorio (TRANSFERENCIA o EFECTIVO)'
          : 'El método del pago final debe ser TRANSFERENCIA o EFECTIVO',
    }),
    fechaPago: esquemaFechaPago,
    referencia: esquemaReferencia.optional(),
  },
  'metodo, fechaPago y referencia',
).superRefine((pago, ctx) => {
  if (pago.metodo === 'TRANSFERENCIA' && pago.referencia === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['referencia'],
      message: 'Indica la referencia de la transferencia del pago final',
    });
  }
  if (pago.metodo === 'EFECTIVO' && pago.referencia !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['referencia'],
      message: 'Un pago en efectivo no lleva referencia',
    });
  }
});
export type DatosPagoSaldoAlEntregar = z.output<typeof esquemaPagoSaldoAlEntregar>;
