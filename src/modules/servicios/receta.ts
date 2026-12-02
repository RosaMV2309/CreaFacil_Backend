/**
 * Receta de un servicio (RF-08, base de RF-07): horas de mano de obra de referencia y cantidad
 * referencial de cada material habitual. La fórmula de la cotización (Fase 3 · 3.2) las usa así:
 *
 *   materiales = Σ (cantidadReferencial × cantidad) × precioUnitario
 *   manoObra   = horasManoObraReferencia × cantidad × tarifa
 *   valor      = (materiales + manoObra) × factor de complejidad
 *
 * REGLA DE «COTIZABLE»: un servicio se puede cotizar en la app si tiene horas de mano de obra
 * mayores que 0 Y al menos un material ACTIVO con cantidad referencial mayor que 0. Si no, la app
 * muestra «Se cotiza por WhatsApp». Es la misma regla en el panel y en el catálogo público.
 */

/** Condición de Prisma de un material que cuenta para la receta (activo y con cantidad > 0). */
export const MATERIAL_DE_RECETA = {
  cantidadReferencial: { gt: 0 },
  material: { activo: true },
} as const;

/** ¿Un decimal en texto («0.00», «2.50») o null es mayor que 0? Sin float. Función pura. */
export function esPositivo(valor: string | null): boolean {
  return valor !== null && /[1-9]/.test(valor);
}

/**
 * Regla de «cotizable» (función pura).
 * @param horas horas de mano de obra de referencia en texto («4.50») o null.
 * @param materialesDeReceta número de materiales ACTIVOS con cantidad referencial > 0.
 */
export function esCotizable(horas: string | null, materialesDeReceta: number): boolean {
  return esPositivo(horas) && materialesDeReceta > 0;
}
