import { aCentesimas } from '../../shared/utils/precio.js';

/**
 * Cálculo del valor estimado de una cotización (RF-07, RF-08, RN-01). Funciones PURAS y deterministas:
 * con los mismos parámetros devuelven siempre el mismo valor (criterio de aceptación de RF-07).
 *
 * FÓRMULA (la misma que documentó la 3.1 en `servicios/receta.ts`):
 *
 *   por cada material de la receta:
 *     cantidadTotal = cantidadReferencial × cantidad
 *     subtotal      = redondeo(cantidadTotal × precioUnitario)
 *   subtotalMateriales = Σ subtotal
 *   costoManoObra      = redondeo(horasManoObraReferencia × cantidad × costoManoObraHora)
 *   valorEstimado      = redondeo((subtotalMateriales + costoManoObra) × factorComplejidad)
 *
 * - Todo con ENTEROS (centésimas en BigInt), nunca con float: «0.1 + 0.2» no existe aquí.
 * - redondeo = a centavos, «half-up» (0.005 → 0.01). Se redondea cada línea del desglose para que
 *   el desglose que ve la administradora sume exactamente lo que se muestra.
 * - Las medidas (ancho y alto) se guardan, pero NO intervienen en el cálculo (decisión de la Fase 3).
 */

/** Máximo que admite una columna `Decimal(12, 2)` (en centésimas). */
export const IMPORTE_MAXIMO_CENTESIMAS = 999_999_999_999n;
/** Máximo que admite `Decimal(10, 2)` (cantidad de un detalle). */
export const CANTIDAD_MAXIMA_CENTESIMAS = 9_999_999_999n;

export interface MaterialDeCalculo {
  readonly materialId: string;
  readonly nombre: string;
  readonly unidad: string;
  /** Decimal con 2 decimales en texto («2.50»). */
  readonly cantidadReferencial: string;
  /** Precio unitario vigente del material, en texto («0.75»). */
  readonly precioUnitario: string;
}

export interface ParametrosCalculo {
  readonly materiales: readonly MaterialDeCalculo[];
  /** Horas de mano de obra de referencia de UNA unidad («4.50»). */
  readonly horasManoObra: string;
  readonly costoManoObraHora: string;
  readonly factorComplejidad: string;
  /** Unidades del encargo (entero ≥ 1). */
  readonly cantidad: number;
}

export interface LineaMaterial {
  readonly materialId: string;
  readonly nombre: string;
  readonly unidad: string;
  readonly cantidad: string;
  readonly precioUnitario: string;
  readonly subtotal: string;
}

export interface ResultadoCalculo {
  readonly materiales: LineaMaterial[];
  readonly horasManoObra: string;
  readonly costoManoObraHora: string;
  readonly factorComplejidad: string;
  readonly subtotalMateriales: string;
  readonly costoManoObra: string;
  readonly valorEstimado: string;
  /** false si algún importe no cabe en la base de datos (encargo desproporcionado). */
  readonly cabeEnBaseDatos: boolean;
}

/** Centésimas → texto con 2 decimales («1250» → «12.50»). Función pura. */
export function deCentesimas(valor: bigint): string {
  const entera = valor / 100n;
  const decimales = (valor % 100n).toString().padStart(2, '0');
  return `${entera.toString()}.${decimales}`;
}

/**
 * Multiplica dos importes en centésimas y redondea el resultado a centésimas, «half-up».
 * (a/100) × (b/100) = a·b/10000 → a centésimas: a·b/100 con redondeo. Solo valores ≥ 0.
 */
export function multiplicarRedondeando(a: bigint, b: bigint): bigint {
  return (a * b + 50n) / 100n;
}

/** Calcula el desglose y el valor estimado (función pura). */
export function calcularCotizacion(parametros: ParametrosCalculo): ResultadoCalculo {
  const cantidad = BigInt(parametros.cantidad);
  let cabe = true;
  let subtotalMateriales = 0n;
  const materiales: LineaMaterial[] = parametros.materiales.map((material) => {
    const cantidadTotal = aCentesimas(material.cantidadReferencial) * cantidad;
    const subtotal = multiplicarRedondeando(cantidadTotal, aCentesimas(material.precioUnitario));
    if (cantidadTotal > CANTIDAD_MAXIMA_CENTESIMAS || subtotal > IMPORTE_MAXIMO_CENTESIMAS) {
      cabe = false;
    }
    subtotalMateriales += subtotal;
    return {
      materialId: material.materialId,
      nombre: material.nombre,
      unidad: material.unidad,
      cantidad: deCentesimas(cantidadTotal),
      precioUnitario: deCentesimas(aCentesimas(material.precioUnitario)),
      subtotal: deCentesimas(subtotal),
    };
  });
  const costoManoObra = multiplicarRedondeando(
    aCentesimas(parametros.horasManoObra) * cantidad,
    aCentesimas(parametros.costoManoObraHora),
  );
  const valorEstimado = multiplicarRedondeando(
    subtotalMateriales + costoManoObra,
    aCentesimas(parametros.factorComplejidad),
  );
  for (const importe of [subtotalMateriales, costoManoObra, valorEstimado]) {
    if (importe > IMPORTE_MAXIMO_CENTESIMAS) {
      cabe = false;
    }
  }
  return {
    materiales,
    horasManoObra: deCentesimas(aCentesimas(parametros.horasManoObra)),
    costoManoObraHora: deCentesimas(aCentesimas(parametros.costoManoObraHora)),
    factorComplejidad: deCentesimas(aCentesimas(parametros.factorComplejidad)),
    subtotalMateriales: deCentesimas(subtotalMateriales),
    costoManoObra: deCentesimas(costoManoObra),
    valorEstimado: deCentesimas(valorEstimado),
    cabeEnBaseDatos: cabe,
  };
}
