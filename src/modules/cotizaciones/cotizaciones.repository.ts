import type { PrismaClient } from '../../shared/database/prisma.js';
import type { EstadoPedido } from '../pedidos/pedidos.schemas.js';
import { MATERIAL_DE_RECETA } from '../servicios/receta.js';
import type { LineaMaterial, MaterialDeCalculo } from './calculo.js';
import type { Complejidad, EstadoCotizacion, FiltroListado } from './cotizaciones.schemas.js';

/**
 * Acceso a datos de las cotizaciones (RF-06, RF-07, RF-09, RF-11; RNF-07). Sin reglas de negocio:
 * las decide el servicio. Los importes salen de aquí como texto con 2 decimales.
 *
 * RN-05: las consultas del cliente filtran SIEMPRE por el `clienteId` del token (`where`).
 * RN-02: la cotización COPIA la tarifa, el factor, las horas y el precio unitario de cada material;
 * leerla después nunca consulta los precios actuales.
 */

type Decimal = { toFixed(decimales: number): string };
const texto = (valor: Decimal) => valor.toFixed(2);
const textoONulo = (valor: Decimal | null) => (valor === null ? null : valor.toFixed(2));

export interface ConfiguracionVigente {
  readonly id: string;
  readonly costoManoObraHora: string;
  readonly factores: Readonly<Record<Complejidad, string>>;
}

export interface ServicioParaCotizar {
  readonly id: string;
  readonly nombre: string;
  /** Activo y con la categoría activa (lo mismo que el catálogo público, RF-05). */
  readonly disponible: boolean;
  readonly horasManoObra: string | null;
  /** Solo los materiales que cuentan para la receta (activos y con cantidad > 0). */
  readonly materiales: MaterialDeCalculo[];
}

export interface NuevaCotizacion {
  readonly clienteId: string;
  readonly servicioId: string;
  readonly configuracionPreciosId: string;
  readonly anchoCm: string | null;
  readonly altoCm: string | null;
  readonly cantidad: number;
  readonly detallesDiseno: string;
  readonly complejidad: Complejidad;
  readonly horasManoObra: string;
  readonly costoManoObraHora: string;
  readonly factorComplejidad: string;
  readonly subtotalMateriales: string;
  readonly costoManoObra: string;
  readonly valorEstimado: string;
  readonly materiales: readonly LineaMaterial[];
}

export interface CotizacionGuardada {
  readonly id: string;
  readonly clienteId: string;
  readonly cliente: { readonly id: string; readonly nombre: string; readonly email: string };
  readonly servicio: { readonly id: string; readonly nombre: string };
  readonly configuracionPrecios: { readonly id: string; readonly vigenteDesde: Date };
  readonly anchoCm: string | null;
  readonly altoCm: string | null;
  readonly cantidad: number;
  readonly detallesDiseno: string;
  readonly complejidad: Complejidad;
  readonly horasManoObra: string;
  readonly costoManoObraHora: string;
  readonly factorComplejidad: string;
  readonly subtotalMateriales: string;
  readonly costoManoObra: string;
  readonly valorEstimado: string;
  readonly precioFinal: string | null;
  readonly esEstimada: boolean;
  readonly estado: EstadoCotizacion;
  readonly observacionesAdmin: string | null;
  readonly enviadaEn: Date | null;
  readonly respondidaEn: Date | null;
  readonly createdAt: Date;
  /** Pedido en el que se convirtió (4.2, RF-12) o `null`. */
  readonly pedido: { readonly id: string; readonly estado: EstadoPedido } | null;
  readonly materiales: LineaMaterial[];
}

/** Cambio de estado atómico: solo se aplica si la cotización sigue en el estado `desde`. */
export interface CambioEstado {
  readonly id: string;
  readonly desde: EstadoCotizacion;
  /** Si se indica, la cotización además debe ser de este cliente (RN-05). */
  readonly clienteId?: string;
  readonly datos: {
    readonly estado: EstadoCotizacion;
    readonly precioFinal?: string | null;
    readonly esEstimada?: boolean;
    readonly observacionesAdmin?: string | null;
    readonly enviadaEn?: Date;
    readonly respondidaEn?: Date;
  };
}

export interface CotizacionesRepository {
  obtenerServicioParaCotizar(servicioId: string): Promise<ServicioParaCotizar | null>;
  obtenerConfiguracionVigente(): Promise<ConfiguracionVigente | null>;
  /** Crea la cotización y sus detalles en UNA transacción. Devuelve el id. */
  crear(datos: NuevaCotizacion): Promise<string>;
  /** `clienteId` null = todas (administradora). */
  listar(
    clienteId: string | null,
    filtro: FiltroListado,
  ): Promise<{ filas: CotizacionGuardada[]; total: number }>;
  /** `clienteId` null = cualquiera (administradora); si no, solo si es suya (RN-05). */
  obtener(id: string, clienteId: string | null): Promise<CotizacionGuardada | null>;
  /** true si se aplicó; false si no existe, no es del cliente o ya no está en `desde`. */
  cambiarEstado(cambio: CambioEstado): Promise<boolean>;
}

/** Selección de una cotización con todo lo que necesitan sus vistas (la reutiliza solicitudes). */
export const SELECCION_COTIZACION = {
  id: true,
  clienteId: true,
  cliente: { select: { id: true, nombre: true, email: true } },
  servicio: { select: { id: true, nombre: true } },
  configuracionPrecios: { select: { id: true, vigenteDesde: true } },
  anchoCm: true,
  altoCm: true,
  cantidad: true,
  detallesDiseno: true,
  complejidad: true,
  horasManoObra: true,
  costoManoObraHora: true,
  factorComplejidad: true,
  subtotalMateriales: true,
  costoManoObra: true,
  valorEstimado: true,
  precioFinal: true,
  esEstimada: true,
  estado: true,
  observacionesAdmin: true,
  enviadaEn: true,
  respondidaEn: true,
  createdAt: true,
  // 4.2 (RF-14): resumen del pedido en el que se convirtió (si ya se convirtió).
  pedido: { select: { id: true, estado: true } },
  materiales: {
    select: {
      materialId: true,
      cantidad: true,
      precioUnitario: true,
      subtotal: true,
      material: { select: { nombre: true, unidad: true } },
    },
    orderBy: { material: { nombre: 'asc' } },
  },
} as const;

export interface FilaCotizacion {
  id: string;
  clienteId: string;
  cliente: { id: string; nombre: string; email: string };
  servicio: { id: string; nombre: string };
  configuracionPrecios: { id: string; vigenteDesde: Date };
  anchoCm: Decimal | null;
  altoCm: Decimal | null;
  cantidad: number;
  detallesDiseno: string;
  complejidad: Complejidad;
  horasManoObra: Decimal;
  costoManoObraHora: Decimal;
  factorComplejidad: Decimal;
  subtotalMateriales: Decimal;
  costoManoObra: Decimal;
  valorEstimado: Decimal;
  precioFinal: Decimal | null;
  esEstimada: boolean;
  estado: EstadoCotizacion;
  observacionesAdmin: string | null;
  enviadaEn: Date | null;
  respondidaEn: Date | null;
  createdAt: Date;
  pedido: { id: string; estado: EstadoPedido } | null;
  materiales: {
    materialId: string;
    cantidad: Decimal;
    precioUnitario: Decimal;
    subtotal: Decimal;
    material: { nombre: string; unidad: string };
  }[];
}

export function mapearCotizacion(fila: FilaCotizacion): CotizacionGuardada {
  return {
    id: fila.id,
    clienteId: fila.clienteId,
    cliente: { id: fila.cliente.id, nombre: fila.cliente.nombre, email: fila.cliente.email },
    servicio: { id: fila.servicio.id, nombre: fila.servicio.nombre },
    configuracionPrecios: {
      id: fila.configuracionPrecios.id,
      vigenteDesde: fila.configuracionPrecios.vigenteDesde,
    },
    anchoCm: textoONulo(fila.anchoCm),
    altoCm: textoONulo(fila.altoCm),
    cantidad: fila.cantidad,
    detallesDiseno: fila.detallesDiseno,
    complejidad: fila.complejidad,
    horasManoObra: texto(fila.horasManoObra),
    costoManoObraHora: texto(fila.costoManoObraHora),
    factorComplejidad: texto(fila.factorComplejidad),
    subtotalMateriales: texto(fila.subtotalMateriales),
    costoManoObra: texto(fila.costoManoObra),
    valorEstimado: texto(fila.valorEstimado),
    precioFinal: textoONulo(fila.precioFinal),
    esEstimada: fila.esEstimada,
    estado: fila.estado,
    observacionesAdmin: fila.observacionesAdmin,
    enviadaEn: fila.enviadaEn,
    respondidaEn: fila.respondidaEn,
    createdAt: fila.createdAt,
    pedido: fila.pedido ? { id: fila.pedido.id, estado: fila.pedido.estado } : null,
    materiales: fila.materiales.map((detalle) => ({
      materialId: detalle.materialId,
      nombre: detalle.material.nombre,
      unidad: detalle.material.unidad,
      cantidad: texto(detalle.cantidad),
      precioUnitario: texto(detalle.precioUnitario),
      subtotal: texto(detalle.subtotal),
    })),
  };
}

/**
 * Datos de Prisma para crear una cotización PENDIENTE y estimada con sus líneas de materiales
 * (RN-01, RN-02). Lo usan `crear` y la creación de una solicitud con cotización (4.1), que la
 * guarda dentro de su propia transacción.
 */
export function datosNuevaCotizacion({ materiales, ...datos }: NuevaCotizacion) {
  return {
    ...datos,
    estado: 'PENDIENTE' as const,
    esEstimada: true,
    materiales: {
      create: materiales.map((linea) => ({
        materialId: linea.materialId,
        cantidad: linea.cantidad,
        precioUnitario: linea.precioUnitario,
        subtotal: linea.subtotal,
      })),
    },
  };
}

export function crearCotizacionesRepository(prisma: PrismaClient): CotizacionesRepository {
  return {
    obtenerServicioParaCotizar: async (servicioId) => {
      const fila = await prisma.servicio.findUnique({
        where: { id: servicioId },
        select: {
          id: true,
          nombre: true,
          activo: true,
          categoria: { select: { activa: true } },
          horasManoObraReferencia: true,
          materialesHabituales: {
            where: MATERIAL_DE_RECETA,
            select: {
              materialId: true,
              cantidadReferencial: true,
              material: { select: { nombre: true, unidad: true, precioUnitario: true } },
            },
            orderBy: { material: { nombre: 'asc' } },
          },
        },
      });
      if (!fila) {
        return null;
      }
      return {
        id: fila.id,
        nombre: fila.nombre,
        disponible: fila.activo && fila.categoria.activa,
        horasManoObra: textoONulo(fila.horasManoObraReferencia),
        materiales: fila.materialesHabituales.map((habitual) => ({
          materialId: habitual.materialId,
          nombre: habitual.material.nombre,
          unidad: habitual.material.unidad,
          // El filtro MATERIAL_DE_RECETA garantiza cantidad > 0 (no null).
          cantidadReferencial: textoONulo(habitual.cantidadReferencial) ?? '0.00',
          precioUnitario: texto(habitual.material.precioUnitario),
        })),
      };
    },

    obtenerConfiguracionVigente: async () => {
      const vigente = await prisma.configuracionPrecios.findFirst({
        where: { vigenteHasta: null },
        orderBy: { vigenteDesde: 'desc' },
        select: {
          id: true,
          costoManoObraHora: true,
          factorComplejidadBaja: true,
          factorComplejidadMedia: true,
          factorComplejidadAlta: true,
        },
      });
      if (!vigente) {
        return null;
      }
      return {
        id: vigente.id,
        costoManoObraHora: texto(vigente.costoManoObraHora),
        factores: {
          BAJA: texto(vigente.factorComplejidadBaja),
          MEDIA: texto(vigente.factorComplejidadMedia),
          ALTA: texto(vigente.factorComplejidadAlta),
        },
      };
    },

    crear: async (nueva) => {
      // Una sola sentencia anidada: Prisma la ejecuta en una transacción (todo o nada).
      const creada = await prisma.cotizacion.create({
        data: datosNuevaCotizacion(nueva),
        select: { id: true },
      });
      return creada.id;
    },

    listar: async (clienteId, { pagina, porPagina, estado }) => {
      const where = {
        ...(clienteId === null ? {} : { clienteId }),
        ...(estado ? { estado } : {}),
      };
      const [filas, total] = await prisma.$transaction([
        prisma.cotizacion.findMany({
          where,
          select: SELECCION_COTIZACION,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          skip: (pagina - 1) * porPagina,
          take: porPagina,
        }),
        prisma.cotizacion.count({ where }),
      ]);
      return { filas: filas.map(mapearCotizacion), total };
    },

    obtener: async (id, clienteId) => {
      const fila = await prisma.cotizacion.findFirst({
        where: { id, ...(clienteId === null ? {} : { clienteId }) },
        select: SELECCION_COTIZACION,
      });
      return fila ? mapearCotizacion(fila) : null;
    },

    cambiarEstado: ({ id, desde, clienteId, datos }) =>
      prisma.$transaction(async (tx) => {
        // updateMany con el estado de origen en el WHERE: si dos peticiones llegan a la vez, solo una
        // encuentra la cotización en `desde` y la otra no cambia nada (sin carreras).
        const { count } = await tx.cotizacion.updateMany({
          where: { id, estado: desde, ...(clienteId === undefined ? {} : { clienteId }) },
          data: datos,
        });
        if (count !== 1) {
          return false;
        }
        // 4.1 (RF-10, RF-21): la solicitud enlazada refleja el MISMO estado, en la misma transacción.
        await tx.solicitud.updateMany({
          where: { cotizacionId: id },
          data: { estado: datos.estado },
        });
        return true;
      }),
  };
}
