import type { PrismaClient } from '../../shared/database/prisma.js';
import {
  type CotizacionGuardada,
  datosNuevaCotizacion,
  mapearCotizacion,
  type NuevaCotizacion,
  SELECCION_COTIZACION,
} from '../cotizaciones/cotizaciones.repository.js';
import type { Complejidad } from '../cotizaciones/cotizaciones.schemas.js';
import type { EstadoPedido } from '../pedidos/pedidos.schemas.js';
import type { EstadoSolicitud, FiltroSolicitudes } from './solicitudes.schemas.js';

/**
 * Acceso a datos de las solicitudes (RF-10, RF-11, RF-21; RNF-07). Sin reglas de negocio.
 *
 * - RN-05: las consultas del cliente filtran SIEMPRE por el `clienteId` del token (`where`).
 * - Imágenes: la columna `imagenes_solicitud.url` guarda la REFERENCIA PRIVADA del almacenamiento
 *   (`privado:<uuid>.jpg` en disco o `cloudinary-privado:<carpeta>/<uuid>.jpg`), NUNCA una URL
 *   pública. La API la convierte en un enlace temporal solo para el cliente dueño y la ADMIN.
 */

export interface ImagenGuardada {
  readonly id: string;
  readonly orden: number;
  /** Referencia privada del almacenamiento (columna `url`). */
  readonly referencia: string;
}

export interface SolicitudGuardada {
  readonly id: string;
  readonly clienteId: string;
  readonly cliente: {
    readonly id: string;
    readonly nombre: string;
    readonly email: string;
    readonly telefono: string | null;
  };
  readonly servicio: { readonly id: string; readonly nombre: string } | null;
  readonly descripcion: string;
  readonly fechaDeseada: Date;
  readonly estado: EstadoSolicitud;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly imagenes: ImagenGuardada[];
  readonly cotizacion: CotizacionGuardada | null;
  readonly pedido: { readonly id: string; readonly estado: EstadoPedido } | null;
}

export interface NuevaSolicitud {
  readonly clienteId: string;
  readonly servicioId: string;
  readonly descripcion: string;
  readonly fechaDeseada: Date;
  /** Cotización calculada que se crea en la MISMA transacción (servicio cotizable). */
  readonly cotizacion: NuevaCotizacion | null;
  /** Referencias privadas de las imágenes, en orden. */
  readonly imagenes: readonly string[];
}

/** Cotización con precio confirmado para una solicitud sin cotización (RF-11). */
export interface CotizacionManual {
  readonly clienteId: string;
  readonly servicioId: string;
  readonly configuracionPreciosId: string;
  readonly detallesDiseno: string;
  readonly complejidad: Complejidad;
  readonly precioFinal: string;
  readonly observacionesAdmin: string | null;
  readonly enviadaEn: Date;
}

export interface SolicitudesRepository {
  /** Crea la solicitud, su cotización (si hay) y sus imágenes en UNA transacción. Devuelve el id. */
  crear(datos: NuevaSolicitud): Promise<string>;
  /** `clienteId` null = todas (administradora). */
  listar(
    clienteId: string | null,
    filtro: FiltroSolicitudes,
  ): Promise<{ filas: SolicitudGuardada[]; total: number }>;
  /** `clienteId` null = cualquiera (administradora); si no, solo si es suya (RN-05). */
  obtener(id: string, clienteId: string | null): Promise<SolicitudGuardada | null>;
  /**
   * Crea la cotización ENVIADA y la enlaza a la solicitud en UNA transacción, solo si la solicitud
   * sigue PENDIENTE y sin cotización. `false` si otra petición se adelantó (no se guarda nada).
   */
  responderConPrecio(solicitudId: string, cotizacion: CotizacionManual): Promise<boolean>;
  obtenerImagen(imagenId: string): Promise<{ readonly referencia: string } | null>;
}

const SELECCION = {
  id: true,
  clienteId: true,
  cliente: { select: { id: true, nombre: true, email: true, telefono: true } },
  servicio: { select: { id: true, nombre: true } },
  descripcion: true,
  fechaDeseada: true,
  estado: true,
  createdAt: true,
  updatedAt: true,
  imagenes: {
    select: { id: true, orden: true, url: true },
    orderBy: [{ orden: 'asc' as const }, { id: 'asc' as const }],
  },
  cotizacion: { select: SELECCION_COTIZACION },
  // 4.2 (RF-14): pedido en el que se convirtió (si ya se convirtió).
  pedido: { select: { id: true, estado: true } },
};

type FilaSolicitud = Omit<SolicitudGuardada, 'imagenes' | 'cotizacion'> & {
  imagenes: { id: string; orden: number; url: string }[];
  cotizacion: Parameters<typeof mapearCotizacion>[0] | null;
};

export function mapearSolicitud(fila: FilaSolicitud): SolicitudGuardada {
  return {
    id: fila.id,
    clienteId: fila.clienteId,
    cliente: { ...fila.cliente },
    servicio: fila.servicio ? { id: fila.servicio.id, nombre: fila.servicio.nombre } : null,
    descripcion: fila.descripcion,
    fechaDeseada: fila.fechaDeseada,
    estado: fila.estado,
    createdAt: fila.createdAt,
    updatedAt: fila.updatedAt,
    imagenes: fila.imagenes.map((imagen) => ({
      id: imagen.id,
      orden: imagen.orden,
      referencia: imagen.url,
    })),
    cotizacion: fila.cotizacion ? mapearCotizacion(fila.cotizacion) : null,
    pedido: fila.pedido ? { id: fila.pedido.id, estado: fila.pedido.estado } : null,
  };
}

/** Señal interna para revertir la transacción de `responderConPrecio`. */
class SolicitudYaRespondida extends Error {}

export function crearSolicitudesRepository(prisma: PrismaClient): SolicitudesRepository {
  return {
    crear: ({ cotizacion, imagenes, ...datos }) =>
      prisma.$transaction(async (tx) => {
        const cotizacionId = cotizacion
          ? (
              await tx.cotizacion.create({
                data: datosNuevaCotizacion(cotizacion),
                select: { id: true },
              })
            ).id
          : null;
        const creada = await tx.solicitud.create({
          data: {
            ...datos,
            cotizacionId,
            estado: 'PENDIENTE',
            imagenes: { create: imagenes.map((url, orden) => ({ url, orden })) },
          },
          select: { id: true },
        });
        return creada.id;
      }),

    listar: async (clienteId, { pagina, porPagina, estado }) => {
      const where = {
        ...(clienteId === null ? {} : { clienteId }),
        ...(estado ? { estado } : {}),
      };
      const [filas, total] = await prisma.$transaction([
        prisma.solicitud.findMany({
          where,
          select: SELECCION,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          skip: (pagina - 1) * porPagina,
          take: porPagina,
        }),
        prisma.solicitud.count({ where }),
      ]);
      return { filas: filas.map(mapearSolicitud), total };
    },

    obtener: async (id, clienteId) => {
      const fila = await prisma.solicitud.findFirst({
        where: { id, ...(clienteId === null ? {} : { clienteId }) },
        select: SELECCION,
      });
      return fila ? mapearSolicitud(fila) : null;
    },

    responderConPrecio: async (solicitudId, cotizacion) => {
      try {
        await prisma.$transaction(async (tx) => {
          const creada = await tx.cotizacion.create({
            data: {
              ...cotizacion,
              anchoCm: null,
              altoCm: null,
              cantidad: 1,
              // Cotización MANUAL (servicio que se cotiza por WhatsApp): sin desglose. Los campos
              // de cálculo, obligatorios en el modelo, van a 0 (factor neutro 1.00) y el valor
              // es el precio confirmado (RN-01: esEstimada = false).
              horasManoObra: '0.00',
              costoManoObraHora: '0.00',
              factorComplejidad: '1.00',
              subtotalMateriales: '0.00',
              costoManoObra: '0.00',
              valorEstimado: cotizacion.precioFinal,
              esEstimada: false,
              estado: 'ENVIADA',
            },
            select: { id: true },
          });
          const { count } = await tx.solicitud.updateMany({
            where: { id: solicitudId, estado: 'PENDIENTE', cotizacionId: null },
            data: { cotizacionId: creada.id, estado: 'ENVIADA' },
          });
          if (count !== 1) {
            throw new SolicitudYaRespondida();
          }
        });
        return true;
      } catch (error) {
        if (error instanceof SolicitudYaRespondida) {
          return false;
        }
        throw error;
      }
    },

    obtenerImagen: async (imagenId) => {
      const imagen = await prisma.imagenSolicitud.findUnique({
        where: { id: imagenId },
        select: { url: true },
      });
      return imagen ? { referencia: imagen.url } : null;
    },
  };
}
