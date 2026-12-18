/**
 * Imágenes de prueba generadas EN MEMORIA con sharp (2.8b): no hace falta guardar fotos pesadas
 * en el repositorio.
 */
import { randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';

import sharp from 'sharp';

/** EXIF con datos de la cámara y GPS, como el de una foto de teléfono. */
export const EXIF_CON_GPS = {
  IFD0: { Make: 'CreaFacil Telefono', Model: 'Prueba 2.8b', Software: 'camara' },
  IFD3: {
    GPSLatitudeRef: 'S',
    GPSLatitude: '2/1 10/1 0/1',
    GPSLongitudeRef: 'W',
    GPSLongitude: '79/1 54/1 0/1',
  },
};

/** Ruido de baja resolución ampliado: una «foto» con detalle que no se comprime casi nada. */
async function ruido(ancho: number, alto: number, canales: 3 | 4 = 3) {
  const base = Math.max(1, Math.round(ancho / 2.5));
  const baseAlto = Math.max(1, Math.round(alto / 2.5));
  const png = await sharp(randomBytes(base * baseAlto * canales), {
    raw: { width: base, height: baseAlto, channels: canales },
  })
    .png()
    .toBuffer();
  return sharp(png).resize(ancho, alto, { fit: 'fill' });
}

/** JPEG con detalle, EXIF y GPS (por defecto 4000×3000, unos 6 MB). */
export async function jpegConExif(ancho = 4000, alto = 3000, calidad = 85): Promise<Buffer> {
  return (await ruido(ancho, alto)).withExif(EXIF_CON_GPS).jpeg({ quality: calidad }).toBuffer();
}

/** Imagen lisa de un color. */
export function lisa(ancho: number, alto: number, canales: 3 | 4 = 3) {
  return sharp({
    create: {
      width: ancho,
      height: alto,
      channels: canales,
      background: canales === 4 ? { r: 233, g: 87, b: 120, alpha: 0.4 } : '#E95778',
    },
  });
}

/**
 * Captura de pantalla de un teléfono (p. ej. un comprobante bancario de 1080×2400): fondo blanco con
 * muchas líneas de texto, que se comprime bien como una captura real, y con EXIF y GPS.
 */
export async function capturaTelefono(ancho = 1080, alto = 2400): Promise<Buffer> {
  const lineas = Array.from({ length: Math.floor(alto / 60) }, (_, i) => {
    const y = 60 + i * 60;
    return `<text x="40" y="${y}" font-size="34" fill="#51434A">Transferencia ${i} · Ref. AB${1000 + i} · $ ${i}.50</text>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ancho}" height="${alto}"><rect width="100%" height="100%" fill="#FFFFFF"/>${lineas}</svg>`;
  return sharp(Buffer.from(svg)).withExif(EXIF_CON_GPS).jpeg({ quality: 92 }).toBuffer();
}

/** PNG con transparencia real. */
export const pngTransparente = (ancho = 300, alto = 200) => lisa(ancho, alto, 4).png().toBuffer();

/**
 * JPEG 600×400 «apaisado» guardado con orientación EXIF 6 (el teléfono estaba en vertical): bien
 * girada debe verse 400×600, con la mitad superior roja.
 */
export async function jpegOrientacion6(): Promise<Buffer> {
  const izquierda = await lisa(300, 400).png().toBuffer();
  return sharp({ create: { width: 600, height: 400, channels: 3, background: '#244A68' } })
    .composite([{ input: izquierda, left: 0, top: 0 }])
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
}

/**
 * «Bomba» de descompresión: un PNG diminuto cuya cabecera dice `ancho×alto` píxeles. Se crea un
 * PNG de 1×1 y se reescribe el IHDR (con su CRC). sharp lee las dimensiones sin decodificar nada.
 */
export async function pngConDimensiones(ancho: number, alto: number): Promise<Buffer> {
  const png = Buffer.from(await lisa(1, 1).png().toBuffer());
  png.writeUInt32BE(ancho, 16);
  png.writeUInt32BE(alto, 20);
  png.writeUInt32BE(crc32(png.subarray(12, 29)), 29);
  return png;
}

/** Firma PNG válida seguida de basura: pasa la comprobación de firma, pero no se puede leer. */
export const pngFalso = () =>
  Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(500)]);
