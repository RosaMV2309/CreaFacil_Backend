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

/** ABONO desde la 4.8a; ANTICIPO y SALDO solo en pagos anteriores (cuentan como abonos). */
export const TIPOS_PAGO = ['ANTICIPO', 'SALDO', 'ABONO'] as const;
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
export const MENSAJE_PEDIDO_PAGADO = 'Este pedido ya está pagado: no queda nada por abonar.';
export const MENSAJE_ABONOS_EN_REVISION =
  'Los abonos en revisión ya cubren todo lo que falta. Espera la verificación de la encargada.';

/** 400 si un abono supera lo que falta (contando los abonos en revisión). */
export const mensajeTopeAbono = (maximo: string): string =>
  `El abono no puede superar ${dinero(maximo)}: es lo que falta por pagar, contando los abonos en revisión.`;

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
  /** Mínimo para asegurar el pedido (porcentaje fijado al crearlo). Igual que `minimo`. */
  readonly anticipo: string;
  /** precio − mínimo: lo que quedaría tras abonar justo el mínimo. */
  readonly saldo: string;
  readonly estadoAnticipo: EstadoAnticipo;
  readonly estadoSaldo: EstadoSaldo;
  /** true si los abonos CONFIRMADOS alcanzan el mínimo (o no hay mínimo). */
  readonly anticipoConfirmado: boolean;
  /** true si los abonos CONFIRMADOS cubren el precio (o no hay saldo). */
  readonly saldoPagado: boolean;
  /** Suma de los abonos CONFIRMADOS. */
  readonly totalPagado: string;
  // --- Abonos (4.8a) ---
  /** Mínimo para asegurar el pedido y que entre en la agenda (RN-06 ajustada). */
  readonly minimo: string;
  /** Suma de los abonos PENDIENTES DE REVISIÓN. */
  readonly totalEnRevision: string;
  /** precio − confirmados: lo que el cliente aún debe. */
  readonly saldoPendiente: string;
  /** precio − confirmados − en revisión: el mayor abono que se admite ahora (≥ 0). */
  readonly maximoPermitido: string;
  /** Lo que falta CONFIRMAR para llegar al mínimo (≥ 0). */
  readonly faltaParaMinimo: string;
}

const maximo0 = (centesimas: bigint): bigint => (centesimas > 0n ? centesimas : 0n);

/**
 * Resumen de los ABONOS de un pedido (4.8a). Cuentan TODOS los pagos no rechazados, sean del tipo
 * que sean (los ANTICIPO y SALDO anteriores también son abonos). Función pura.
 *
 * - Mínimo alcanzado (RN-06 ajustada): confirmados ≥ mínimo.
 * - Pagado: confirmados ≥ precio.
 */
export function resumirPagos(
  montos: MontosPedido,
  pagos: readonly PagoParaResumen[],
): ResumenPagos {
  const suma = (estado: EstadoPago) =>
    pagos.filter((p) => p.estado === estado).reduce((t, p) => t + aCentesimas(p.monto), 0n);
  const confirmado = suma('CONFIRMADO');
  const enRevision = suma('PENDIENTE_REVISION');
  const precio = aCentesimas(montos.precioAcordado);
  const minimo = aCentesimas(montos.anticipo);

  let estadoAnticipo: EstadoAnticipo = 'PENDIENTE';
  if (minimo === 0n) {
    estadoAnticipo = 'NO_APLICA';
  } else if (confirmado >= minimo) {
    estadoAnticipo = 'CONFIRMADO';
  } else if (enRevision > 0n) {
    estadoAnticipo = 'EN_REVISION';
  }
  let estadoSaldo: EstadoSaldo = 'PENDIENTE';
  if (aCentesimas(montos.saldo) === 0n) {
    // Mínimo del 100 %: no hay «saldo» aparte; lo pendiente se ve en `saldoPendiente`.
    estadoSaldo = 'NO_APLICA';
  } else if (confirmado >= precio) {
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
    totalPagado: aTexto(confirmado),
    minimo: montos.anticipo,
    totalEnRevision: aTexto(enRevision),
    saldoPendiente: aTexto(maximo0(precio - confirmado)),
    maximoPermitido: aTexto(maximo0(precio - confirmado - enRevision)),
    faltaParaMinimo: aTexto(maximo0(minimo - confirmado)),
  };
}

/**
 * Monto por defecto de un abono del cliente que no indica monto (compatibilidad con la app
 * anterior): lo que falta para el mínimo sin contar lo que ya está en revisión; si el mínimo ya
 * está cubierto, todo lo que falta. Función pura.
 */
export function abonoPorDefecto(resumen: ResumenPagos): string {
  const minimoSinCubrir = maximo0(
    aCentesimas(resumen.faltaParaMinimo) - aCentesimas(resumen.totalEnRevision),
  );
  const maximo = aCentesimas(resumen.maximoPermitido);
  return aTexto(minimoSinCubrir > 0n && minimoSinCubrir < maximo ? minimoSinCubrir : maximo);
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
