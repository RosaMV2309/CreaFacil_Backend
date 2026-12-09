import type { AlmacenamientoArchivos } from '../../shared/almacenamiento/almacenamiento.js';
import { AppError } from '../../shared/errors/index.js';
import { esCotizable } from '../servicios/receta.js';
import { urlDeFoto } from '../servicios/servicios.service.js';
import type {
  CatalogoRepository,
  CategoriaCatalogoGuardada,
  FichaPublicaGuardada,
} from './catalogo.repository.js';
import type { FiltroCatalogo } from './catalogo.schemas.js';

/**
 * Reglas del catálogo PÚBLICO (RF-03, RF-04, RF-05, RN-01). Sin sesión: lo ve cualquiera.
 *
 * LISTA BLANCA: cada respuesta se construye campo a campo con estos DTO públicos. Nunca se hace
 * `...objeto` de lo que viene de la base de datos, así que un campo nuevo en el modelo no se
 * publica por accidente (lo comprueban las pruebas de lista blanca).
 *
 * - RF-05: un servicio inexistente, inactivo o de una categoría inactiva responde EL MISMO 404,
 *   para no revelar si existe.
 * - RN-01: el precio base se publica como `precioReferencial: { desde, esReferencial: true }`;
 *   la app lo muestra como «Desde $X (referencial)». Sin precio → `null`.
 * - Fase 3: `cotizable` (booleano) indica si el servicio se puede cotizar en la app. Si es false, la
 *   app muestra «Se cotiza por WhatsApp». NO se publican las horas ni las cantidades de la receta.
 * - Fase 3 · 3.4a: la ficha añade `materialesCotizables` [{ id, nombre }] (materiales de la receta
 *   que el cliente puede elegir al cotizar, RF-06). Vacía si no es cotizable.
 */

export const MENSAJE_NO_DISPONIBLE = 'El servicio no existe o no está disponible.';

export interface PrecioReferencial {
  /** Texto con 2 decimales, por ejemplo "120.50". */
  readonly desde: string;
  /** Siempre true: es orientativo, el precio final lo confirma la administradora (RN-01). */
  readonly esReferencial: true;
}

export interface ServicioCatalogoPublico {
  readonly id: string;
  readonly nombre: string;
  readonly portadaUrl: string | null;
  readonly precioReferencial: PrecioReferencial | null;
  /** true = se puede cotizar en la app; false = «Se cotiza por WhatsApp». */
  readonly cotizable: boolean;
}

export interface CategoriaCatalogoPublica {
  readonly id: string;
  readonly nombre: string;
  readonly descripcion: string | null;
  readonly servicios: ServicioCatalogoPublico[];
}

export interface CatalogoPublico {
  readonly categorias: CategoriaCatalogoPublica[];
}

export interface MaterialCotizable {
  readonly id: string;
  readonly nombre: string;
}

export interface FichaPublica {
  readonly id: string;
  readonly nombre: string;
  readonly categoria: { readonly id: string; readonly nombre: string };
  readonly descripcion: string | null;
  readonly dimensionesOrientativas: string | null;
  readonly observaciones: string | null;
  readonly materialesHabituales: string[];
  /**
   * RF-06: materiales que el cliente puede elegir al cotizar (sus `id` son los que aceptan
   * `POST /cotizaciones/calcular` y `POST /cotizaciones` en `materialIds`). Solo id y nombre: sin
   * cantidades, unidades ni precios (RN-01, RF-07). Vacía si el servicio no es cotizable.
   */
  readonly materialesCotizables: MaterialCotizable[];
  readonly fotos: { readonly url: string }[];
  readonly precioReferencial: PrecioReferencial | null;
  /** true = se puede cotizar en la app; false = «Se cotiza por WhatsApp». */
  readonly cotizable: boolean;
}

export interface CatalogoService {
  listar(filtro: FiltroCatalogo): Promise<CatalogoPublico>;
  obtenerFicha(id: string): Promise<FichaPublica>;
}

/** RN-01: forma pública del precio base (función pura). */
export function aPrecioReferencial(precio: string | null): PrecioReferencial | null {
  return precio === null ? null : { desde: precio, esReferencial: true };
}

export function categoriaAPublica(
  categoria: CategoriaCatalogoGuardada,
  almacenamiento: AlmacenamientoArchivos,
): CategoriaCatalogoPublica {
  return {
    id: categoria.id,
    nombre: categoria.nombre,
    descripcion: categoria.descripcion,
    servicios: categoria.servicios.map((servicio) => ({
      id: servicio.id,
      nombre: servicio.nombre,
      portadaUrl: servicio.portada ? urlDeFoto(servicio.portada, almacenamiento) : null,
      precioReferencial: aPrecioReferencial(servicio.precioBaseReferencial),
      cotizable: esCotizable(servicio.horasManoObraReferencia, servicio.materialesDeReceta),
    })),
  };
}

export function fichaAPublica(
  ficha: FichaPublicaGuardada,
  almacenamiento: AlmacenamientoArchivos,
): FichaPublica {
  const cotizable = esCotizable(ficha.horasManoObraReferencia, ficha.materialesDeReceta);
  return {
    id: ficha.id,
    nombre: ficha.nombre,
    categoria: { id: ficha.categoria.id, nombre: ficha.categoria.nombre },
    descripcion: ficha.descripcion,
    dimensionesOrientativas: ficha.dimensionesOrientativas,
    observaciones: ficha.observaciones,
    materialesHabituales: [...ficha.materiales],
    materialesCotizables: cotizable
      ? ficha.materialesCotizables.map((material) => ({ id: material.id, nombre: material.nombre }))
      : [],
    fotos: ficha.fotos.map((foto) => ({ url: urlDeFoto(foto, almacenamiento) })),
    precioReferencial: aPrecioReferencial(ficha.precioBaseReferencial),
    cotizable,
  };
}

export function crearCatalogoService(
  repositorio: CatalogoRepository,
  almacenamiento: AlmacenamientoArchivos,
): CatalogoService {
  return {
    listar: async ({ q, categoriaId }) => {
      const categorias = await repositorio.listar({ q, categoriaId });
      return {
        // Defensa extra: una categoría sin servicios visibles nunca sale (RF-03).
        categorias: categorias
          .filter((categoria) => categoria.servicios.length > 0)
          .map((categoria) => categoriaAPublica(categoria, almacenamiento)),
      };
    },

    obtenerFicha: async (id) => {
      const ficha = await repositorio.obtenerFicha(id);
      if (!ficha) {
        throw AppError.noEncontrado(MENSAJE_NO_DISPONIBLE);
      }
      return fichaAPublica(ficha, almacenamiento);
    },
  };
}
