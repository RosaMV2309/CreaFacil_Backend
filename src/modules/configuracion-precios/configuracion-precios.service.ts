import { AppError } from '../../shared/errors/index.js';
import type {
  ConfiguracionPreciosRepository,
  VersionGuardada,
} from './configuracion-precios.repository.js';
import type { DatosConfiguracion } from './configuracion-precios.schemas.js';

/**
 * Reglas de la configuración de precios (RF-08). El rol ADMIN se comprueba antes, en `/admin`.
 *
 * - RF-08 «Un cambio en los parámetros se refleja en las cotizaciones nuevas»: cada cambio es una
 *   VERSIÓN nueva; la anterior se cierra y se conserva en el historial. Las cotizaciones ya
 *   guardadas conservan su versión y su copia de los valores (RN-02).
 * - La versión vigente es la única con `vigenteHasta = null`.
 * - `creadaPor` sale del TOKEN de la administradora, nunca del cuerpo (RN-05).
 * - Importes y factores siempre como texto con 2 decimales.
 */

export const MENSAJE_SIN_VIGENTE =
  'No hay una configuración de precios vigente. Crea una con la tarifa de mano de obra y los ' +
  'factores de complejidad.';

export interface VersionVigenteRespuesta {
  readonly id: string;
  readonly costoManoObraHora: string;
  readonly factores: { readonly BAJA: string; readonly MEDIA: string; readonly ALTA: string };
  readonly vigenteDesde: string;
  readonly creadaPor: { readonly nombre: string } | null;
}

export interface VersionHistoricaRespuesta extends VersionVigenteRespuesta {
  readonly vigenteHasta: string;
}

export interface ConfiguracionRespuesta {
  readonly vigente: VersionVigenteRespuesta;
  /** Versiones anteriores, de la más reciente a la más antigua. */
  readonly historial: VersionHistoricaRespuesta[];
}

/**
 * Respuesta del POST: la misma forma que el GET más `creada`. `creada: false` significa que los
 * valores eran IGUALES a los de la vigente (RF-08): no se creó ninguna versión (HTTP 200).
 */
export interface ResultadoCrearConfiguracion extends ConfiguracionRespuesta {
  readonly creada: boolean;
}

export interface ConfiguracionPreciosService {
  obtener(): Promise<ConfiguracionRespuesta>;
  crear(datos: DatosConfiguracion, creadaPorId: string): Promise<ResultadoCrearConfiguracion>;
}

function aVigente(version: VersionGuardada): VersionVigenteRespuesta {
  return {
    id: version.id,
    costoManoObraHora: version.costoManoObraHora,
    factores: { ...version.factores },
    vigenteDesde: version.vigenteDesde.toISOString(),
    creadaPor: version.creadaPor ? { nombre: version.creadaPor.nombre } : null,
  };
}

/**
 * Separa la vigente del historial (función pura). Las versiones llegan de la más reciente a la más
 * antigua. Si no hay ninguna vigente → 404 con un aviso claro.
 */
export function armarConfiguracion(versiones: readonly VersionGuardada[]): ConfiguracionRespuesta {
  const vigente = versiones.find((version) => version.vigenteHasta === null);
  if (!vigente) {
    throw AppError.noEncontrado(MENSAJE_SIN_VIGENTE);
  }
  const historial: VersionHistoricaRespuesta[] = [];
  for (const version of versiones) {
    if (version.vigenteHasta !== null) {
      historial.push({ ...aVigente(version), vigenteHasta: version.vigenteHasta.toISOString() });
    }
  }
  return { vigente: aVigente(vigente), historial };
}

export function crearConfiguracionPreciosService(
  repositorio: ConfiguracionPreciosRepository,
): ConfiguracionPreciosService {
  return {
    obtener: async () => armarConfiguracion(await repositorio.listarVersiones()),

    crear: async (datos, creadaPorId) => {
      // Si los valores no cambian, el repositorio no crea nada (comprobado dentro de la transacción).
      const creada = await repositorio.crearVersion(datos, creadaPorId);
      return { creada, ...armarConfiguracion(await repositorio.listarVersiones()) };
    },
  };
}
