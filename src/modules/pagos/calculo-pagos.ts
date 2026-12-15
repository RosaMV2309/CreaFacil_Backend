import { aCentesimas } from '../../shared/utils/precio.js';

/**
 * Cálculos PUROS de los pagos (borrador DERCAS v1.1; RN-02). Sin base de datos ni HTTP.
 *
 * - Los importes se manejan como TEXTO «x.xx» y se operan en centésimas con `bigint`: nunca float.
 * - anticipo = precioAcordado × porcentaje / 100, redondeado a centavos «half-up» (la mitad sube).
 * - saldo = precioAcordado − anticipo: las dos partes suman EXACTAMENTE el precio acordado.
 */

/** Porcentaje del anticipo que pidió la dueña del negocio (v1.1), si no hay configuración. */
export const PORCENTAJE_ANTICIPO_POR_DEFECTO = 50;
export const BANCO_POR_DEFECTO = 'Banco Pichincha';

export const TIPOS_PAGO = ['ANTICIPO', 'SALDO'] as const;
export type TipoPago = (typeof TIPOS_PAGO)[number];
export const METODOS_PAGO = ['TRANSFERENCIA', 'EFECTIVO'] as const;
export type MetodoPago = (typeof METODOS_PAGO)[number];
export const ESTADOS_PAGO = ['PENDIENTE_REVISION', 'CONFIRMADO', 'RECHAZADO'] as const;
export type EstadoPago = (typeof ESTADOS_PAGO)[number];
export const TIPOS_CUENTA = ['AHORROS', 'CORRIENTE'] as const;
export type TipoCuenta = (typeof TIPOS_CUENTA)[number];

export const MENSAJE_REFERENCIA_DUPLICADA =
  'Esta referencia de transferencia ya está registrada en otro pago. Revisa el número; si el problema sigue, contacta por WhatsApp.';
export const MENSAJE_COMPROBANTE_DUPLICADO =
  'Este comprobante ya se subió antes. Si hiciste otra transferencia, sube el comprobante de esa transferencia.';
export const MENSAJE_SALDO_REGISTRADO = 'El saldo de este pedido ya está registrado.';
export const MENSAJE_SIN_SALDO = 'Este pedido no tiene saldo pendiente.';

/** Formato de los importes en los mensajes: «$ 12.50». */
export const dinero = (importe: string): string => `$ ${importe}`;

/** Centésimas → «x.xx». Función pura. */
export function aTexto(centesimas: bigint): string {
  const signo = centesimas < 0n ? '-' : '';
  const valor = centesimas < 0n ? -centesimas : centesimas;
  return `${signo}${String(valor / 100n)}.${String(valor % 100n).padStart(2, '0')}`;
}

/** Anticipo redondeado half-up a centavos (importe ≥ 0, porcentaje entero 1–100). Función pura. */
export function calcularAnticipo(precioAcordado: string, porcentaje: number): string {
  const producto = aCentesimas(precioAcordado) * BigInt(porcentaje);
  // Dividir entre 100 redondeando la mitad hacia arriba (valores no negativos).
  return aTexto((producto + 50n) / 100n);
}

/** a − b con importes «x.xx». Función pura. */
export const restar = (a: string, b: string): string => aTexto(aCentesimas(a) - aCentesimas(b));

/** Suma de importes «x.xx». Función pura. */
export const sumar = (importes: readonly string[]): string =>
  aTexto(importes.reduce((total, importe) => total + aCentesimas(importe), 0n));

export interface MontosPedido {
  readonly precioAcordado: string;
  readonly porcentajeAnticipo: number;
  readonly anticipo: string;
  readonly saldo: string;
  /** true si el anticipo ya está fijado en el pedido (no cambia aunque cambie el porcentaje). */
  readonly anticipoFijado: boolean;
}

export interface DatosMontosPedido {
  readonly precioAcordado: string;
  readonly porcentajeAnticipo: number | null;
  readonly montoAnticipo: string | null;
}

/**
 * Montos del pedido. Si el anticipo está FIJADO en el pedido se usa tal cual (RN-02); si no
 * (pedidos anteriores a los pagos), se calcula con el porcentaje vigente. Función pura.
 */
export function montosDelPedido(
  pedido: DatosMontosPedido,
  porcentajeVigente: number,
): MontosPedido {
  const fijado = pedido.montoAnticipo !== null;
  const porcentaje = pedido.porcentajeAnticipo ?? porcentajeVigente;
  const anticipo = pedido.montoAnticipo ?? calcularAnticipo(pedido.precioAcordado, porcentaje);
  return {
    precioAcordado: pedido.precioAcordado,
    porcentajeAnticipo: porcentaje,
    anticipo,
    saldo: restar(pedido.precioAcordado, anticipo),
    anticipoFijado: fijado,
  };
}

/**
 * Cédula ecuatoriana (persona natural): 10 dígitos, provincia 01–24 (o 30, registrados en el
 * exterior), tercer dígito 0–5 y dígito verificador por MÓDULO 10 (coeficientes 2,1,2,1…; si el
 * producto pasa de 9 se le resta 9). Función pura.
 */
export function esCedulaValida(cedula: string): boolean {
  if (!/^\d{10}$/.test(cedula)) {
    return false;
  }
  // Ya se comprobó que son 10 dígitos ASCII.
  const digitos = Array.from({ length: 10 }, (_, indice) => Number(cedula.charAt(indice)));
  const provincia = Number(cedula.slice(0, 2));
  if (!((provincia >= 1 && provincia <= 24) || provincia === 30) || Number(cedula.charAt(2)) > 5) {
    return false;
  }
  const suma = digitos.slice(0, 9).reduce((total, digito, indice) => {
    const producto = digito * (indice % 2 === 0 ? 2 : 1);
    return total + (producto > 9 ? producto - 9 : producto);
  }, 0);
  return (10 - (suma % 10)) % 10 === digitos[9];
}

/** Referencia bancaria normalizada: sin espacios ni guiones y en mayúsculas. Función pura. */
export function normalizarReferencia(referencia: string): string {
  return referencia.replace(/[\s-]+/g, '').toUpperCase();
}

export type EstadoAnticipo = 'PENDIENTE' | 'EN_REVISION' | 'CONFIRMADO' | 'NO_APLICA';
export type EstadoSaldo = 'PENDIENTE' | 'PAGADO' | 'NO_APLICA';

/** Lo que el resumen necesita de cada pago (los rechazados se ignoran). */
export interface PagoParaResumen {
  readonly tipo: TipoPago;
  readonly estado: EstadoPago;
  readonly monto: string;
}

export interface ResumenPagos {
  readonly porcentajeAnticipo: number;
  readonly anticipo: string;
  readonly saldo: string;
  readonly estadoAnticipo: EstadoAnticipo;
  readonly estadoSaldo: EstadoSaldo;
  readonly anticipoConfirmado: boolean;
  readonly saldoPagado: boolean;
  /** Suma de los pagos CONFIRMADOS. */
  readonly totalPagado: string;
}

/** Resumen de pagos de un pedido. Función pura. */
export function resumirPagos(
  montos: MontosPedido,
  pagos: readonly PagoParaResumen[],
): ResumenPagos {
  const vigente = (tipo: TipoPago) =>
    pagos.find((pago) => pago.tipo === tipo && pago.estado !== 'RECHAZADO');
  const anticipo = vigente('ANTICIPO');
  const saldo = vigente('SALDO');
  let estadoAnticipo: EstadoAnticipo = 'PENDIENTE';
  if (aCentesimas(montos.anticipo) === 0n) {
    estadoAnticipo = 'NO_APLICA';
  } else if (anticipo) {
    estadoAnticipo = anticipo.estado === 'CONFIRMADO' ? 'CONFIRMADO' : 'EN_REVISION';
  }
  let estadoSaldo: EstadoSaldo = 'PENDIENTE';
  if (aCentesimas(montos.saldo) === 0n) {
    estadoSaldo = 'NO_APLICA';
  } else if (saldo?.estado === 'CONFIRMADO') {
    estadoSaldo = 'PAGADO';
  }
  return {
    porcentajeAnticipo: montos.porcentajeAnticipo,
    anticipo: montos.anticipo,
    saldo: montos.saldo,
    estadoAnticipo,
    estadoSaldo,
    anticipoConfirmado: estadoAnticipo === 'CONFIRMADO' || estadoAnticipo === 'NO_APLICA',
    saldoPagado: estadoSaldo === 'PAGADO' || estadoSaldo === 'NO_APLICA',
    totalPagado: sumar(pagos.filter((p) => p.estado === 'CONFIRMADO').map((p) => p.monto)),
  };
}

/** Antigüedad máxima de la fecha de un pago: un año. */
export const DIAS_ANTIGUEDAD_MAXIMA_PAGO = 365;

/**
 * Mensaje de error de la fecha de un pago (AAAA-MM-DD ya validada), o `null` si es correcta:
 * no puede ser posterior a hoy (Ecuador) ni de hace más de un año. Función pura.
 */
export function errorFechaPago(fecha: string, hoy: string): string | null {
  if (fecha > hoy) {
    return 'La fecha de pago no puede ser posterior a hoy.';
  }
  const minima = new Date(`${hoy}T00:00:00.000Z`);
  minima.setUTCDate(minima.getUTCDate() - DIAS_ANTIGUEDAD_MAXIMA_PAGO);
  const texto = minima.toISOString().slice(0, 10);
  if (fecha < texto) {
    return `La fecha de pago no puede ser anterior al ${texto.split('-').reverse().join('/')}.`;
  }
  return null;
}

export interface PlazoAnticipo {
  /** ISO; null si no hay plazo configurado. */
  readonly anticipoVenceEn: string | null;
  /** true si pasó el plazo sin anticipo confirmado. SOLO AVISA: no cancela nada. */
  readonly anticipoVencido: boolean;
}

/** Plazo del anticipo (desde la creación del pedido). Función pura. */
export function plazoDelAnticipo(
  creadoEn: Date,
  plazoHoras: number | null,
  anticipoConfirmado: boolean,
  cancelado: boolean,
  ahora: Date,
): PlazoAnticipo {
  if (plazoHoras === null) {
    return { anticipoVenceEn: null, anticipoVencido: false };
  }
  const vence = new Date(creadoEn.getTime() + plazoHoras * 3_600_000);
  return {
    anticipoVenceEn: vence.toISOString(),
    anticipoVencido: !anticipoConfirmado && !cancelado && ahora.getTime() > vence.getTime(),
  };
}
