import { createHash } from 'node:crypto';

import {
  type AlmacenamientoArchivos,
  detectarTipoImagen,
  generarClave,
  TAMANO_MAXIMO_FOTO,
} from '../../shared/almacenamiento/almacenamiento.js';
import { esReferenciaCloudinary } from '../../shared/almacenamiento/cloudinary.js';
import { AppError } from '../../shared/errors/index.js';
import {
  ErrorImagen,
  procesarImagen,
  type ProcesadorImagen,
} from '../../shared/imagenes/procesar-imagen.js';
import { calcularPaginacion, type Paginado } from '../../shared/utils/consultas.js';
import type { AvisoAgenda } from '../agenda/agenda.calculo.js';
import type { ComprobadorAgenda } from '../agenda/agenda.service.js';
import {
  type Avisador,
  avisoAbonoConfirmado,
  avisoAbonoRechazado,
  SIN_AVISOS,
} from '../notificaciones/avisos.js';
import {
  MENSAJE_DEMASIADOS_PIXELES,
  MENSAJE_NO_ES_IMAGEN,
  MENSAJE_NO_SE_PUEDE_LEER,
} from '../servicios/fotos.service.js';
import { type FirmadorEnlaces, tipoMimeDeReferencia } from '../solicitudes/imagenes-solicitud.js';
import { hoyEnZona } from '../solicitudes/solicitudes.service.js';
import { aCentesimas } from '../../shared/utils/precio.js';
import {
  abonoPorDefecto,
  BANCO_POR_DEFECTO,
  errorFechaPago,
  type EstadoPago,
  MENSAJE_ABONOS_EN_REVISION,
  MENSAJE_COMPROBANTE_DUPLICADO,
  MENSAJE_PEDIDO_PAGADO,
  MENSAJE_REFERENCIA_DUPLICADA,
  mensajeTopeAbono,
  type MetodoPago,
  type MontosPedido,
  montosDelPedido,
  PORCENTAJE_ANTICIPO_POR_DEFECTO,
  plazoDelAnticipo,
  type ResumenPagos,
  resumirPagos,
  type TipoCuenta,
  type TipoPago,
} from './calculo-pagos.js';
import {
  CAMPO_COMPROBANTE,
  MENSAJE_FALTA_COMPROBANTE,
  RUTA_ARCHIVOS_COMPROBANTES,
} from './comprobante.js';
import type {
  ConfiguracionPagosGuardada,
  PagoConPedido,
  PagoGuardado,
  PagosRepository,
  PedidoParaPago,
  ResultadoRegistro,
} from './pagos.repository.js';
import {
  type DatosConfiguracionPagos,
  type DatosPagoEfectivo,
  type DatosPagoTransferenciaAdmin,
  type DatosSubirComprobante,
  type FiltroPagos,
  MENSAJE_ENLACE_COMPROBANTE,
} from './pagos.schemas.js';

/**
 * Reglas de negocio de los pagos (borrador DERCAS v1.1; RN-02, RN-05, RNF-01, RNF-04).
 *
 * El sistema NO cobra ni mueve dinero: REGISTRA y VERIFICA pagos hechos fuera de la app.
 * - ABONOS (4.8a): montos exactos en el servidor (ver `calculo-pagos.ts`). Cada abono es > 0 y
 *   nunca supera lo que falta (contando los abonos en revisión); se comprueba con el pedido
 *   BLOQUEADO al guardar, así que dos abonos simultáneos no superan el precio.
 * - Abono por transferencia: el CLIENTE dueño sube comprobante + referencia (+ monto opcional) →
 *   PENDIENTE_REVISION; la ADMIN lo confirma o lo rechaza (con motivo). Efectivo o transferencia
 *   registrados por la ADMIN quedan CONFIRMADOS.
 * - Duplicados (409): misma referencia normalizada o mismo archivo (SHA-256) entre pagos no
 *   rechazados; también con peticiones simultáneas (índices únicos).
 * - Comprobantes PRIVADOS: solo el cliente dueño y la ADMIN reciben un enlace temporal.
 * - Datos de la cuenta: solo los ve el cliente dueño mientras tenga algo pendiente (RN-05).
 * - RN-06 (ajustada): cuando los abonos CONFIRMADOS alcanzan el mínimo se guarda
 *   `anticipoConfirmadoEn` → `ocupaAgenda`; se recalcula al registrar, confirmar o rechazar.
 */

export const MENSAJE_PEDIDO_NO_EXISTE = 'El pedido no existe.';
export const MENSAJE_PAGO_NO_EXISTE = 'El pago no existe.';
export const MENSAJE_COMPROBANTE_NO_EXISTE = 'El comprobante no existe.';
export const MENSAJE_SIN_DATOS_CUENTA =
  'Los datos de pago aún no están disponibles; contacta por WhatsApp.';
export const MENSAJE_PEDIDO_CANCELADO = 'El pedido está cancelado: no se pueden registrar pagos.';
export const MENSAJE_ANTICIPO_CONFIRMADO = 'El anticipo de este pedido ya está confirmado.';
export const MENSAJE_ANTICIPO_EN_REVISION =
  'Ya hay un comprobante del anticipo en revisión. Espera la verificación de la encargada.';
export const MENSAJE_ANTICIPO_EN_REVISION_ADMIN =
  'Hay un comprobante del anticipo en revisión: confírmalo o recházalo antes de registrar otro pago.';
export const MENSAJE_SIN_ANTICIPO = 'Este pedido no tiene anticipo que pagar.';

const NOMBRE_ESTADO_PAGO: Record<EstadoPago, string> = {
  PENDIENTE_REVISION: 'pendiente de revisión',
  CONFIRMADO: 'confirmado',
  RECHAZADO: 'rechazado',
};

const iso = (fecha: Date | null) => (fecha === null ? null : fecha.toISOString());
const aFecha = (fecha: Date) => fecha.toISOString().slice(0, 10);
const aDate = (fecha: string) => new Date(`${fecha}T00:00:00.000Z`);

// ---------------------------------------------------------------------------
// Vistas
// ---------------------------------------------------------------------------

export interface VistaConfiguracionPagos {
  readonly configurada: boolean;
  readonly banco: string;
  readonly tipoCuenta: TipoCuenta | null;
  readonly numeroCuenta: string | null;
  readonly titular: string | null;
  readonly cedulaTitular: string | null;
  readonly porcentajeAnticipo: number;
  readonly plazoAnticipoHoras: number | null;
  readonly politicaDevolucion: string | null;
  readonly actualizadaPor: { readonly id: string; readonly nombre: string } | null;
  readonly actualizadaEn: string | null;
}

export function aVistaConfiguracion(
  config: ConfiguracionPagosGuardada | null,
): VistaConfiguracionPagos {
  if (!config) {
    return {
      configurada: false,
      banco: BANCO_POR_DEFECTO,
      tipoCuenta: null,
      numeroCuenta: null,
      titular: null,
      cedulaTitular: null,
      porcentajeAnticipo: PORCENTAJE_ANTICIPO_POR_DEFECTO,
      plazoAnticipoHoras: null,
      politicaDevolucion: null,
      actualizadaPor: null,
      actualizadaEn: null,
    };
  }
  return {
    configurada: true,
    banco: config.banco,
    tipoCuenta: config.tipoCuenta,
    numeroCuenta: config.numeroCuenta,
    titular: config.titular,
    cedulaTitular: config.cedulaTitular,
    porcentajeAnticipo: config.porcentajeAnticipo,
    plazoAnticipoHoras: config.plazoAnticipoHoras,
    politicaDevolucion: config.politicaDevolucion,
    actualizadaPor: config.actualizadaPor,
    actualizadaEn: config.updatedAt.toISOString(),
  };
}

/** Pago visto por el cliente: sin quién lo registró ni comentarios internos (RN-05). */
export interface PagoCliente {
  readonly id: string;
  readonly tipo: TipoPago;
  readonly metodo: MetodoPago;
  readonly monto: string;
  readonly estado: EstadoPago;
  readonly referencia: string | null;
  /** AAAA-MM-DD */
  readonly fechaPago: string;
  readonly motivoRechazo: string | null;
  readonly tieneComprobante: boolean;
  readonly creadoEn: string;
  readonly revisadoEn: string | null;
}

export interface PagoAdmin extends PagoCliente {
  readonly comentario: string | null;
  readonly registradoPor: { readonly id: string; readonly nombre: string };
  readonly revisadoPor: { readonly id: string; readonly nombre: string } | null;
}

export interface PagoBandeja extends PagoAdmin {
  readonly pedido: {
    readonly id: string;
    readonly estado: string;
    readonly precioAcordado: string;
  };
  readonly cliente: PagoConPedido['cliente'];
}

export function aPagoCliente(pago: PagoGuardado): PagoCliente {
  return {
    id: pago.id,
    tipo: pago.tipo,
    metodo: pago.metodo,
    monto: pago.monto,
    estado: pago.estado,
    referencia: pago.referencia,
    fechaPago: aFecha(pago.fechaPago),
    motivoRechazo: pago.motivoRechazo,
    tieneComprobante: pago.claveComprobante !== null,
    creadoEn: pago.createdAt.toISOString(),
    revisadoEn: iso(pago.revisadoEn),
  };
}

export function aPagoAdmin(pago: PagoGuardado): PagoAdmin {
  return {
    ...aPagoCliente(pago),
    comentario: pago.comentario,
    registradoPor: pago.registradoPor,
    revisadoPor: pago.revisadoPor,
  };
}

export function aPagoBandeja(pago: PagoConPedido): PagoBandeja {
  return {
    ...aPagoAdmin(pago),
    pedido: {
      id: pago.pedido.id,
      estado: pago.pedido.estado,
      precioAcordado: pago.pedido.precioAcordado,
    },
    cliente: { ...pago.cliente },
  };
}

export interface CuentaBancaria {
  readonly banco: string;
  readonly tipoCuenta: TipoCuenta;
  readonly numeroCuenta: string;
  readonly titular: string;
  readonly cedulaTitular: string;
}

interface ComunPagoPedido extends ResumenPagos {
  readonly pedidoId: string;
  readonly estadoPedido: string;
  readonly precioAcordado: string;
  /** RN-06 (propuesta). */
  readonly ocupaAgenda: boolean;
  readonly plazoAnticipoHoras: number | null;
  readonly anticipoVenceEn: string | null;
  readonly anticipoVencido: boolean;
  readonly politicaDevolucion: string | null;
}

/** GET /pedidos/:id/pago (cliente dueño). */
export interface PagoPedidoCliente extends ComunPagoPedido {
  readonly puedeSubirComprobante: boolean;
  /** Solo mientras el anticipo o el saldo estén pendientes y haya configuración. */
  readonly cuenta: CuentaBancaria | null;
  /** «Los datos de pago aún no están disponibles…» si hay algo pendiente y no hay cuenta. */
  readonly mensajeCuenta: string | null;
  readonly pagosRegistrados: PagoCliente[];
}

/** GET /admin/pedidos/:id/pago */
export interface PagoPedidoAdmin extends ComunPagoPedido {
  readonly cliente: PagoConPedido['cliente'];
  readonly pagosRegistrados: PagoAdmin[];
}

export interface EnlaceComprobante {
  readonly url: string | null;
  readonly caducaEn: string | null;
}

export interface ComprobanteLeido {
  readonly contenido: Buffer;
  readonly tipoMime: string;
  readonly segundosRestantes: number;
}

// ---------------------------------------------------------------------------
// Servicio
// ---------------------------------------------------------------------------

export interface ArchivoComprobante {
  readonly contenido: Buffer;
}

export interface PagosService {
  obtenerConfiguracion(): Promise<VistaConfiguracionPagos>;
  guardarConfiguracion(
    adminId: string,
    datos: DatosConfiguracionPagos,
  ): Promise<VistaConfiguracionPagos>;
  pagoDelCliente(clienteId: string, pedidoId: string): Promise<PagoPedidoCliente>;
  pagoAdmin(pedidoId: string): Promise<PagoPedidoAdmin>;
  subirComprobante(
    clienteId: string,
    pedidoId: string,
    datos: DatosSubirComprobante,
    archivo: ArchivoComprobante | null,
  ): Promise<PagoPedidoCliente>;
  registrarAdmin(
    adminId: string,
    pedidoId: string,
    metodo: MetodoPago,
    datos: DatosPagoEfectivo | DatosPagoTransferenciaAdmin,
  ): Promise<ConAvisoAgenda<PagoPedidoAdmin>>;
  confirmar(adminId: string, pagoId: string): Promise<ConAvisoAgenda<PagoBandeja>>;
  rechazar(adminId: string, pagoId: string, motivo: string): Promise<PagoBandeja>;
  listar(filtro: FiltroPagos): Promise<Paginado<PagoBandeja>>;
  enlaceComprobanteCliente(
    clienteId: string,
    pedidoId: string,
    pagoId: string,
  ): Promise<EnlaceComprobante>;
  enlaceComprobanteAdmin(pagoId: string): Promise<EnlaceComprobante>;
  leerComprobante(pagoId: string, caduca: number, firma: string): Promise<ComprobanteLeido>;
}

/**
 * Respuesta de los pagos que confirman el ANTICIPO: con RN-06 (propuesta) el pedido pasa a ocupar
 * la agenda, así que se avisa de los cruces (RF-18), calculados ANTES de guardar. No bloquea
 * (RN-04). `null` si el pago es del saldo, el pedido ya terminó o no hay agenda configurada.
 */
export type ConAvisoAgenda<T> = T & { readonly avisoAgenda: AvisoAgenda | null };

export interface DependenciasPagos {
  readonly repositorio: PagosRepository;
  /** Agenda para el aviso de cruces al confirmar el anticipo (RF-18). */
  readonly agenda?: ComprobadorAgenda;
  readonly almacenamiento: AlmacenamientoArchivos;
  /** Firmador con el ámbito `comprobante-pago`. */
  readonly firmador: FirmadorEnlaces;
  /** PUBLIC_BASE_URL */
  readonly urlBase: string;
  readonly uuid: () => string;
  readonly tamanoMaximo?: number;
  readonly procesar?: ProcesadorImagen;
  readonly ahora?: () => Date;
  readonly avisar?: (mensaje: string, error: unknown) => void;
  /** Avisos dentro de la app (6.1, RF-20). Nunca rompen la operación. */
  readonly avisos?: Avisador;
}

const errorCampo = (campo: string, mensaje: string) =>
  AppError.validacion([{ campo, ubicacion: 'body', mensaje }], mensaje);

const ERROR_IMAGEN: Record<ErrorImagen['motivo'], string> = {
  'demasiados-pixeles': MENSAJE_DEMASIADOS_PIXELES,
  'no-decodificable': MENSAJE_NO_SE_PUEDE_LEER,
};

export function crearPagosService({
  repositorio,
  almacenamiento,
  firmador,
  urlBase,
  uuid,
  tamanoMaximo = TAMANO_MAXIMO_FOTO,
  procesar = procesarImagen,
  ahora = () => new Date(),
  avisar = (mensaje, error) => {
    console.warn(mensaje, error);
  },
  agenda,
  avisos = SIN_AVISOS,
}: DependenciasPagos): PagosService {
  /** Aviso de agenda del pedido cuyo anticipo se va a confirmar (antes de guardar). */
  async function avisoAlConfirmarAnticipo(pedido: PedidoParaPago): Promise<AvisoAgenda | null> {
    if (!agenda || pedido.estado === 'ENTREGADO' || pedido.estado === 'CANCELADO') {
      return null;
    }
    return agenda.comprobar(
      { inicio: pedido.fechaInicio, fin: pedido.fechaEntregaPrevista },
      pedido.id,
    );
  }

  async function pedidoOFallar(id: string, clienteId: string | null): Promise<PedidoParaPago> {
    const pedido = await repositorio.obtenerPedido(id, clienteId);
    if (!pedido) {
      throw AppError.noEncontrado(MENSAJE_PEDIDO_NO_EXISTE);
    }
    return pedido;
  }

  async function pagoOFallar(id: string): Promise<PagoConPedido> {
    const pago = await repositorio.obtenerPago(id);
    if (!pago) {
      throw AppError.noEncontrado(MENSAJE_PAGO_NO_EXISTE);
    }
    return pago;
  }

  function calcular(pedido: PedidoParaPago, config: ConfiguracionPagosGuardada | null) {
    const montos = montosDelPedido(
      pedido,
      config?.porcentajeAnticipo ?? PORCENTAJE_ANTICIPO_POR_DEFECTO,
    );
    return { montos, resumen: resumirPagos(montos, pedido.pagos) };
  }

  function comun(
    pedido: PedidoParaPago,
    config: ConfiguracionPagosGuardada | null,
    resumen: ResumenPagos,
  ): ComunPagoPedido {
    const plazo = config?.plazoAnticipoHoras ?? null;
    return {
      pedidoId: pedido.id,
      estadoPedido: pedido.estado,
      precioAcordado: pedido.precioAcordado,
      ...resumen,
      ocupaAgenda: pedido.anticipoConfirmadoEn !== null,
      plazoAnticipoHoras: plazo,
      ...plazoDelAnticipo(
        pedido.createdAt,
        plazo,
        resumen.anticipoConfirmado,
        pedido.estado === 'CANCELADO',
        ahora(),
      ),
      politicaDevolucion: config?.politicaDevolucion ?? null,
    };
  }

  async function vistaCliente(pedido: PedidoParaPago): Promise<PagoPedidoCliente> {
    const config = await repositorio.obtenerConfiguracion();
    const { resumen } = calcular(pedido, config);
    const cancelado = pedido.estado === 'CANCELADO';
    const pendiente = !cancelado && (!resumen.anticipoConfirmado || !resumen.saldoPagado);
    return {
      ...comun(pedido, config, resumen),
      // 4.8a: puede subir otro abono mientras quede algo por pagar (sin contar lo en revisión).
      puedeSubirComprobante: !cancelado && aCentesimas(resumen.maximoPermitido) > 0n,
      // RN-05: los datos de la cuenta solo los ve el cliente dueño mientras deba algo.
      cuenta:
        pendiente && config
          ? {
              banco: config.banco,
              tipoCuenta: config.tipoCuenta,
              numeroCuenta: config.numeroCuenta,
              titular: config.titular,
              cedulaTitular: config.cedulaTitular,
            }
          : null,
      mensajeCuenta: pendiente && !config ? MENSAJE_SIN_DATOS_CUENTA : null,
      pagosRegistrados: pedido.pagos.map(aPagoCliente),
    };
  }

  async function vistaAdmin(pedido: PedidoParaPago): Promise<PagoPedidoAdmin> {
    const config = await repositorio.obtenerConfiguracion();
    const { resumen } = calcular(pedido, config);
    return {
      ...comun(pedido, config, resumen),
      cliente: { ...pedido.cliente },
      pagosRegistrados: pedido.pagos.map(aPagoAdmin),
    };
  }

  function validarFecha(fecha: string): void {
    const error = errorFechaPago(fecha, hoyEnZona(ahora()));
    if (error !== null) {
      throw errorCampo('fechaPago', error);
    }
  }

  /**
   * Monto del abono (4.8a): el indicado o, si no se indica, el que falta para el mínimo. 409 si ya
   * no cabe ningún abono; 400 en `monto` si supera lo que falta (contando los abonos en revisión).
   * El tope se vuelve a comprobar con el pedido bloqueado al guardar.
   */
  function montoDelAbono(resumen: ResumenPagos, monto: string | undefined): string {
    if (aCentesimas(resumen.maximoPermitido) === 0n) {
      throw AppError.conflicto(
        aCentesimas(resumen.saldoPendiente) === 0n
          ? MENSAJE_PEDIDO_PAGADO
          : MENSAJE_ABONOS_EN_REVISION,
      );
    }
    const elegido = monto ?? abonoPorDefecto(resumen);
    if (aCentesimas(elegido) > aCentesimas(resumen.maximoPermitido)) {
      throw errorCampo('monto', mensajeTopeAbono(resumen.maximoPermitido));
    }
    return elegido;
  }

  /** ¿Con este abono CONFIRMADO el pedido pasa a ocupar la agenda? (para avisar de cruces). */
  function completaMinimo(pedido: PedidoParaPago, resumen: ResumenPagos, monto: string): boolean {
    return (
      pedido.anticipoConfirmadoEn === null &&
      aCentesimas(monto) >= aCentesimas(resumen.faltaParaMinimo)
    );
  }

  /** El abono ya no cabía al guardarlo (otro abono simultáneo ocupó el hueco): 409 con el máximo. */
  async function errorTopeEnCarrera(pedidoId: string): Promise<AppError> {
    const pedido = await pedidoOFallar(pedidoId, null);
    const { resumen } = calcular(pedido, await repositorio.obtenerConfiguracion());
    return AppError.conflicto(mensajeTopeAbono(resumen.maximoPermitido));
  }

  async function comprobarDuplicados(referencia: string | null, hash: string | null) {
    const duplicado = await repositorio.buscarDuplicados(referencia, hash);
    if (duplicado.referencia) {
      throw AppError.conflicto(MENSAJE_REFERENCIA_DUPLICADA);
    }
    if (duplicado.hash) {
      throw AppError.conflicto(MENSAJE_COMPROBANTE_DUPLICADO);
    }
  }

  /** Tras un P2002 (carrera) explica QUÉ chocó: la referencia o el archivo. */
  async function errorDeCarrera(referencia: string | null, hash: string | null): Promise<AppError> {
    const duplicado = await repositorio.buscarDuplicados(referencia, hash);
    return AppError.conflicto(
      duplicado.hash && !duplicado.referencia
        ? MENSAJE_COMPROBANTE_DUPLICADO
        : MENSAJE_REFERENCIA_DUPLICADA,
    );
  }

  const fijarAnticipo = (montos: MontosPedido) =>
    montos.anticipoFijado
      ? null
      : { porcentaje: montos.porcentajeAnticipo, monto: montos.anticipo };

  async function borrarArchivo(referencia: string): Promise<void> {
    try {
      await almacenamiento.eliminar(referencia);
    } catch (error) {
      avisar(`No se pudo borrar el comprobante privado ${referencia}.`, error);
    }
  }

  async function enlace(pago: PagoGuardado): Promise<EnlaceComprobante> {
    const referencia = pago.claveComprobante;
    if (referencia === null) {
      throw AppError.noEncontrado(MENSAJE_COMPROBANTE_NO_EXISTE);
    }
    if (!esReferenciaCloudinary(referencia)) {
      const { caduca, firma, caducaEn } = firmador.firmar(pago.id);
      return {
        url: `${urlBase}/api/v1${RUTA_ARCHIVOS_COMPROBANTES}/${pago.id}?caduca=${String(caduca)}&firma=${firma}`,
        caducaEn: caducaEn.toISOString(),
      };
    }
    try {
      if (!almacenamiento.accesoPrivado) {
        throw new Error('El almacenamiento no admite archivos privados.');
      }
      const acceso = await almacenamiento.accesoPrivado(referencia);
      return acceso.tipo === 'url'
        ? { url: acceso.url, caducaEn: acceso.caducaEn.toISOString() }
        : { url: null, caducaEn: null };
    } catch (error) {
      avisar(`No se pudo generar el enlace del comprobante ${pago.id}.`, error);
      return { url: null, caducaEn: null };
    }
  }

  /** Valida, procesa (2.8b) y guarda el comprobante como PRIVADO. Devuelve su referencia. */
  async function guardarComprobante(contenido: Buffer): Promise<string> {
    if (contenido.length === 0 || !detectarTipoImagen(contenido)) {
      throw errorCampo(CAMPO_COMPROBANTE, MENSAJE_NO_ES_IMAGEN);
    }
    if (contenido.length > tamanoMaximo) {
      throw new AppError({
        estado: 413,
        codigo: 'ARCHIVO_DEMASIADO_GRANDE',
        mensaje: 'El comprobante es demasiado grande.',
      });
    }
    let imagen;
    try {
      imagen = await procesar(contenido);
    } catch (error) {
      if (error instanceof ErrorImagen) {
        throw errorCampo(CAMPO_COMPROBANTE, ERROR_IMAGEN[error.motivo]);
      }
      throw error;
    }
    const { clave } = await almacenamiento.guardar({
      clave: generarClave(imagen, uuid),
      contenido: imagen.contenido,
      tipoMime: imagen.tipoMime,
      visibilidad: 'privada',
    });
    return clave;
  }

  return {
    obtenerConfiguracion: async () => aVistaConfiguracion(await repositorio.obtenerConfiguracion()),

    guardarConfiguracion: async (adminId, datos) =>
      aVistaConfiguracion(await repositorio.guardarConfiguracion(adminId, datos)),

    pagoDelCliente: async (clienteId, pedidoId) =>
      vistaCliente(await pedidoOFallar(pedidoId, clienteId)),

    pagoAdmin: async (pedidoId) => vistaAdmin(await pedidoOFallar(pedidoId, null)),

    subirComprobante: async (clienteId, pedidoId, datos, archivo) => {
      const pedido = await pedidoOFallar(pedidoId, clienteId);
      if (pedido.estado === 'CANCELADO') {
        throw AppError.conflicto(MENSAJE_PEDIDO_CANCELADO);
      }
      const { montos, resumen } = calcular(pedido, await repositorio.obtenerConfiguracion());
      const monto = montoDelAbono(resumen, datos.monto);
      validarFecha(datos.fechaPago);
      if (!archivo) {
        throw errorCampo(CAMPO_COMPROBANTE, MENSAJE_FALTA_COMPROBANTE);
      }
      // Huella del archivo TAL COMO LO SUBIÓ el cliente: el mismo archivo da la misma huella.
      const hash = createHash('sha256').update(archivo.contenido).digest('hex');
      await comprobarDuplicados(datos.referencia, hash);
      const clave = await guardarComprobante(archivo.contenido);
      let resultado: ResultadoRegistro;
      try {
        resultado = await repositorio.registrar({
          pedidoId,
          tipo: 'ABONO',
          metodo: 'TRANSFERENCIA',
          monto,
          estado: 'PENDIENTE_REVISION',
          referencia: datos.referencia,
          hashComprobante: hash,
          claveComprobante: clave,
          fechaPago: aDate(datos.fechaPago),
          comentario: null,
          registradoPorId: clienteId,
          revisadoEn: null,
          fijarAnticipo: fijarAnticipo(montos),
        });
      } catch (error) {
        await borrarArchivo(clave);
        throw error;
      }
      if (!resultado.ok) {
        await borrarArchivo(clave);
        throw resultado.motivo === 'excede'
          ? await errorTopeEnCarrera(pedidoId)
          : await errorDeCarrera(datos.referencia, hash);
      }
      return vistaCliente(await pedidoOFallar(pedidoId, clienteId));
    },

    registrarAdmin: async (adminId, pedidoId, metodo, datos) => {
      const pedido = await pedidoOFallar(pedidoId, null);
      if (pedido.estado === 'CANCELADO') {
        throw AppError.conflicto(MENSAJE_PEDIDO_CANCELADO);
      }
      const { montos, resumen } = calcular(pedido, await repositorio.obtenerConfiguracion());
      const monto = montoDelAbono(resumen, datos.monto);
      validarFecha(datos.fechaPago);
      const referencia = 'referencia' in datos ? datos.referencia : null;
      await comprobarDuplicados(referencia, null);
      // RF-18: si este abono confirmado completa el mínimo, el pedido entra en la agenda.
      const avisoAgenda = completaMinimo(pedido, resumen, monto)
        ? await avisoAlConfirmarAnticipo(pedido)
        : null;
      const resultado = await repositorio.registrar({
        pedidoId,
        tipo: 'ABONO',
        metodo,
        monto,
        estado: 'CONFIRMADO',
        referencia,
        hashComprobante: null,
        claveComprobante: null,
        fechaPago: aDate(datos.fechaPago),
        comentario: datos.comentario,
        registradoPorId: adminId,
        revisadoEn: ahora(),
        fijarAnticipo: fijarAnticipo(montos),
      });
      if (!resultado.ok) {
        throw resultado.motivo === 'excede'
          ? await errorTopeEnCarrera(pedidoId)
          : await errorDeCarrera(referencia, null);
      }
      // RF-20: el abono que registra la administradora queda confirmado: se avisa al cliente.
      await avisos.notificar(
        avisoAbonoConfirmado({
          clienteId: pedido.clienteId,
          pedidoId,
          monto,
          registradoPorAdmin: metodo,
        }),
      );
      return { ...(await vistaAdmin(await pedidoOFallar(pedidoId, null))), avisoAgenda };
    },

    confirmar: async (adminId, pagoId) => {
      const pago = await pagoOFallar(pagoId);
      let avisoAgenda: AvisoAgenda | null = null;
      if (pago.estado === 'PENDIENTE_REVISION') {
        // RF-18: aviso de cruces solo si al confirmarlo se alcanza el mínimo (RN-06 ajustada).
        const pedido = await pedidoOFallar(pago.pedidoId, null);
        const { resumen } = calcular(pedido, await repositorio.obtenerConfiguracion());
        if (completaMinimo(pedido, resumen, pago.monto)) {
          avisoAgenda = await avisoAlConfirmarAnticipo(pedido);
        }
      }
      if (
        pago.estado !== 'PENDIENTE_REVISION' ||
        !(await repositorio.confirmar(pagoId, adminId, ahora()))
      ) {
        const actual = await pagoOFallar(pagoId);
        throw AppError.conflicto(
          `Solo se puede confirmar un pago pendiente de revisión. Este pago está ${NOMBRE_ESTADO_PAGO[actual.estado]}.`,
        );
      }
      await avisos.notificar(
        avisoAbonoConfirmado({
          clienteId: pago.pedido.clienteId,
          pedidoId: pago.pedidoId,
          monto: pago.monto,
          registradoPorAdmin: null,
        }),
      );
      return { ...aPagoBandeja(await pagoOFallar(pagoId)), avisoAgenda };
    },

    rechazar: async (adminId, pagoId, motivo) => {
      const pago = await pagoOFallar(pagoId);
      if (
        pago.estado !== 'PENDIENTE_REVISION' ||
        !(await repositorio.rechazar(pagoId, adminId, motivo, ahora()))
      ) {
        const actual = await pagoOFallar(pagoId);
        throw AppError.conflicto(
          `Solo se puede rechazar un pago pendiente de revisión. Este pago está ${NOMBRE_ESTADO_PAGO[actual.estado]}.`,
        );
      }
      await avisos.notificar(
        avisoAbonoRechazado({
          clienteId: pago.pedido.clienteId,
          pedidoId: pago.pedidoId,
          monto: pago.monto,
          motivo,
        }),
      );
      return aPagoBandeja(await pagoOFallar(pagoId));
    },

    listar: async (filtro) => {
      const { filas, total } = await repositorio.listar(filtro);
      return {
        datos: filas.map(aPagoBandeja),
        paginacion: calcularPaginacion(filtro.pagina, filtro.porPagina, total),
      };
    },

    enlaceComprobanteCliente: async (clienteId, pedidoId, pagoId) => {
      // RN-05: el pedido se busca con el cliente del token; un pago ajeno da 404.
      const pedido = await pedidoOFallar(pedidoId, clienteId);
      const pago = pedido.pagos.find((p) => p.id === pagoId);
      if (!pago) {
        throw AppError.noEncontrado(MENSAJE_PAGO_NO_EXISTE);
      }
      return enlace(pago);
    },

    enlaceComprobanteAdmin: async (pagoId) => enlace(await pagoOFallar(pagoId)),

    leerComprobante: async (pagoId, caduca, firma) => {
      if (!firmador.verificar(pagoId, caduca, firma)) {
        throw AppError.prohibido(MENSAJE_ENLACE_COMPROBANTE);
      }
      const pago = await repositorio.obtenerPago(pagoId);
      const referencia = pago?.claveComprobante ?? null;
      // Los de Cloudinary se sirven con su propia URL firmada, nunca por esta ruta.
      if (
        referencia === null ||
        esReferenciaCloudinary(referencia) ||
        !almacenamiento.accesoPrivado
      ) {
        throw AppError.noEncontrado(MENSAJE_COMPROBANTE_NO_EXISTE);
      }
      let acceso;
      try {
        acceso = await almacenamiento.accesoPrivado(referencia);
      } catch (error) {
        avisar(`No se pudo leer el comprobante privado del pago ${pagoId}.`, error);
        throw AppError.noEncontrado(MENSAJE_COMPROBANTE_NO_EXISTE);
      }
      if (acceso.tipo !== 'contenido') {
        throw AppError.noEncontrado(MENSAJE_COMPROBANTE_NO_EXISTE);
      }
      return {
        contenido: acceso.contenido,
        tipoMime: tipoMimeDeReferencia(referencia),
        segundosRestantes: Math.max(0, caduca - Math.floor(ahora().getTime() / 1000)),
      };
    },
  };
}
