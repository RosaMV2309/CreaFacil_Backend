import sharp from 'sharp';

/**
 * Procesamiento automático de las fotos del catálogo (RF-04, RNF-02; Fase 2 · 2.8b).
 *
 * Se ejecuta DESPUÉS de validar la firma del archivo y ANTES de `AlmacenamientoArchivos.guardar()`:
 * el almacenamiento (intercambiable) recibe ya el resultado.
 *
 * Pasos:
 * 1. Se leen las dimensiones de la cabecera. Si sharp no puede leerla → «no se puede leer»;
 *    si la imagen supera {@link LIMITE_PIXELES} → «demasiados píxeles» (antes de decodificarla:
 *    protección ante «bombas» de descompresión). sharp aplica además `limitInputPixels`.
 * 2. Se decodifica UNA vez: `.rotate()` aplica la orientación EXIF (las fotos de los teléfonos no
 *    salen giradas) y se reduce para que el lado más largo sea como mucho {@link LADO_MAXIMO} px
 *    (`fit: 'inside'`, `withoutEnlargement`: las pequeñas no se agrandan). El resultado son píxeles
 *    «raw», así que NINGÚN metadato (EXIF, GPS, XMP, IPTC, ICC) llega al archivo final.
 * 3. Formato: JPEG si la imagen no tiene transparencia real y WebP si la tiene (JPEG no admite
 *    transparencia). Ambos se ven en Flutter (Android y web) y en cualquier navegador.
 * 4. Compresión hasta ~{@link BYTES_OBJETIVO} bytes: calidad 82 y bajando de 8 en 8 hasta 50; si aún
 *    no cabe, se reducen las dimensiones un 15 % y se repite.
 *
 * sharp es asíncrono (usa hilos de libuv): no bloquea el servidor.
 */

/** Lado más largo de la foto guardada, en píxeles. */
export const LADO_MAXIMO = 1280;
/** Tamaño objetivo del archivo final: unos 500 KB. */
export const BYTES_OBJETIVO = 500 * 1024;
/**
 * Máximo de píxeles de entrada: 50 MP (cubre las cámaras de 48 y 50 MP de los teléfonos actuales,
 * 8192×6144) y corta las imágenes desproporcionadas que agotarían la memoria al decodificarlas.
 */
export const LIMITE_PIXELES = 50_000_000;
/**
 * Comprobantes de pago: suelen ser capturas largas de teléfono (p. ej. 1080×2400) con letra
 * pequeña. Se guardan con más resolución que las fotos para que la administradora pueda leerlos
 * (COMPROBANTE_LADO_MAXIMO y COMPROBANTE_PESO_OBJETIVO_KB en el .env).
 */
export const COMPROBANTE_LADO_MAXIMO = 2400;
export const COMPROBANTE_PESO_OBJETIVO_KB = 1000;
export const CALIDAD_INICIAL = 82;
export const CALIDAD_MINIMA = 50;
const PASO_CALIDAD = 8;
const FACTOR_REDUCCION = 0.85;
const MAX_REDUCCIONES = 8;

export type FormatoSalida = 'jpeg' | 'webp';

export interface ImagenProcesada {
  readonly contenido: Buffer;
  readonly tipoMime: 'image/jpeg' | 'image/webp';
  readonly extension: 'jpg' | 'webp';
  readonly ancho: number;
  readonly alto: number;
}

export type ProcesadorImagen = (contenido: Buffer) => Promise<ImagenProcesada>;

export type MotivoErrorImagen = 'no-decodificable' | 'demasiados-pixeles';

/** Error de contenido de la imagen (el servicio lo traduce a 400 VALIDACION). */
export class ErrorImagen extends Error {
  constructor(readonly motivo: MotivoErrorImagen) {
    super(motivo);
    this.name = 'ErrorImagen';
  }
}

export interface OpcionesProcesador {
  readonly ladoMaximo?: number;
  readonly bytesObjetivo?: number;
  readonly limitePixeles?: number;
}

interface Pixeles {
  readonly datos: Buffer;
  readonly ancho: number;
  readonly alto: number;
  readonly canales: 1 | 2 | 3 | 4;
}

function codificar(pixeles: Pixeles, formato: FormatoSalida, calidad: number): Promise<Buffer> {
  const { datos, ancho, alto, canales } = pixeles;
  const imagen = sharp(datos, { raw: { width: ancho, height: alto, channels: canales } });
  return formato === 'jpeg'
    ? imagen.jpeg({ quality: calidad, mozjpeg: true }).toBuffer()
    : imagen.webp({ quality: calidad, alphaQuality: 90 }).toBuffer();
}

async function decodificar(
  contenido: Buffer,
  ladoMaximo: number,
  limitePixeles: number,
): Promise<Pixeles> {
  const { data, info } = await sharp(contenido, { limitInputPixels: limitePixeles })
    .rotate()
    .resize({ width: ladoMaximo, height: ladoMaximo, fit: 'inside', withoutEnlargement: true })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    datos: data,
    ancho: info.width,
    alto: info.height,
    canales: info.channels,
  };
}

/** ¿Tiene transparencia REAL? (un PNG con canal alfa totalmente opaco se guarda como JPEG). */
async function tieneTransparencia(pixeles: Pixeles): Promise<boolean> {
  if (pixeles.canales !== 2 && pixeles.canales !== 4) {
    return false;
  }
  const { datos, ancho, alto, canales } = pixeles;
  const { isOpaque } = await sharp(datos, {
    raw: { width: ancho, height: alto, channels: canales },
  }).stats();
  return !isOpaque;
}

/** Quita el canal alfa (opaco) para codificar en JPEG. */
async function sinAlfa(pixeles: Pixeles): Promise<Pixeles> {
  if (pixeles.canales !== 2 && pixeles.canales !== 4) {
    return pixeles;
  }
  const { datos, ancho, alto, canales } = pixeles;
  const { data, info } = await sharp(datos, {
    raw: { width: ancho, height: alto, channels: canales },
  })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { datos: data, ancho: info.width, alto: info.height, canales: info.channels };
}

async function reducir(pixeles: Pixeles): Promise<Pixeles> {
  const { datos, ancho, alto, canales } = pixeles;
  const { data, info } = await sharp(datos, {
    raw: { width: ancho, height: alto, channels: canales },
  })
    .resize({
      width: Math.max(1, Math.round(ancho * FACTOR_REDUCCION)),
      height: Math.max(1, Math.round(alto * FACTOR_REDUCCION)),
      fit: 'fill',
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { datos: data, ancho: info.width, alto: info.height, canales: info.channels };
}

export function crearProcesadorImagen(opciones: OpcionesProcesador = {}): ProcesadorImagen {
  const ladoMaximo = opciones.ladoMaximo ?? LADO_MAXIMO;
  const bytesObjetivo = opciones.bytesObjetivo ?? BYTES_OBJETIVO;
  const limitePixeles = opciones.limitePixeles ?? LIMITE_PIXELES;

  return async (contenido) => {
    let ancho: number | undefined;
    let alto: number | undefined;
    try {
      ({ width: ancho, height: alto } = await sharp(contenido).metadata());
    } catch {
      throw new ErrorImagen('no-decodificable');
    }
    if (!ancho || !alto) {
      throw new ErrorImagen('no-decodificable');
    }
    if (ancho * alto > limitePixeles) {
      throw new ErrorImagen('demasiados-pixeles');
    }

    let pixeles: Pixeles;
    try {
      pixeles = await decodificar(contenido, ladoMaximo, limitePixeles);
    } catch {
      // Imagen truncada o corrupta (la cabecera se leía, pero los datos no).
      throw new ErrorImagen('no-decodificable');
    }

    const formato: FormatoSalida = (await tieneTransparencia(pixeles)) ? 'webp' : 'jpeg';
    if (formato === 'jpeg') {
      pixeles = await sinAlfa(pixeles);
    }

    let resultado = await codificar(pixeles, formato, CALIDAD_INICIAL);
    for (let reducciones = 0; ; reducciones++) {
      for (
        let calidad = CALIDAD_INICIAL - PASO_CALIDAD;
        resultado.length > bytesObjetivo && calidad >= CALIDAD_MINIMA;
        calidad -= PASO_CALIDAD
      ) {
        resultado = await codificar(pixeles, formato, calidad);
      }
      if (resultado.length <= bytesObjetivo || reducciones >= MAX_REDUCCIONES) {
        break;
      }
      pixeles = await reducir(pixeles);
      resultado = await codificar(pixeles, formato, CALIDAD_INICIAL);
    }

    return {
      contenido: resultado,
      tipoMime: formato === 'jpeg' ? 'image/jpeg' : 'image/webp',
      extension: formato === 'jpeg' ? 'jpg' : 'webp',
      ancho: pixeles.ancho,
      alto: pixeles.alto,
    };
  };
}

/** Procesador con los valores por defecto (1280 px, ~500 KB, 50 MP). */
export const procesarImagen: ProcesadorImagen = crearProcesadorImagen();
