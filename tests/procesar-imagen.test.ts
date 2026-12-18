/**
 * Procesamiento automático de las fotos con sharp (RF-04, RNF-02; Fase 2 · 2.8b).
 * Imágenes generadas en memoria (tests/imagenes-prueba.ts).
 */
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import {
  BYTES_OBJETIVO,
  COMPROBANTE_LADO_MAXIMO,
  COMPROBANTE_PESO_OBJETIVO_KB,
  crearProcesadorImagen,
  ErrorImagen,
  LADO_MAXIMO,
  procesarImagen,
} from '../src/shared/imagenes/procesar-imagen.js';
import {
  capturaTelefono,
  jpegConExif,
  jpegOrientacion6,
  lisa,
  pngConDimensiones,
  pngFalso,
  pngTransparente,
} from './imagenes-prueba.js';

async function errorDe(promesa: Promise<unknown>): Promise<ErrorImagen> {
  try {
    await promesa;
  } catch (error) {
    if (error instanceof ErrorImagen) {
      return error;
    }
    throw error;
  }
  throw new Error('Se esperaba un ErrorImagen');
}

describe('procesarImagen (sharp)', { timeout: 60_000 }, () => {
  it('JPEG 4000×3000 con EXIF y GPS → 1280 px de lado mayor, ≤ 500 KB y SIN EXIF ni GPS', async () => {
    const original = await jpegConExif();
    const antes = await sharp(original).metadata();
    expect([antes.width, antes.height, Boolean(antes.exif)]).toEqual([4000, 3000, true]);
    expect(original.length).toBeGreaterThan(BYTES_OBJETIVO);

    const resultado = await procesarImagen(original);
    const despues = await sharp(resultado.contenido).metadata();
    expect([resultado.tipoMime, resultado.extension, despues.format]).toEqual([
      'image/jpeg',
      'jpg',
      'jpeg',
    ]);
    expect(Math.max(despues.width, despues.height)).toBe(LADO_MAXIMO);
    expect([resultado.ancho, resultado.alto]).toEqual([despues.width, despues.height]);
    expect(resultado.contenido.length).toBeLessThanOrEqual(BYTES_OBJETIVO);
    // Privacidad: ni EXIF (cámara, GPS) ni XMP, IPTC ni perfil ICC.
    expect(despues.exif).toBeUndefined();
    expect(despues.xmp).toBeUndefined();
    expect(despues.iptc).toBeUndefined();
    expect(despues.icc).toBeUndefined();
    expect(resultado.contenido.includes('CreaFacil Telefono')).toBe(false);
  });

  it('PNG con transparencia → WebP que CONSERVA la transparencia', async () => {
    const resultado = await procesarImagen(await pngTransparente());
    const meta = await sharp(resultado.contenido).metadata();
    expect([resultado.tipoMime, resultado.extension, meta.format]).toEqual([
      'image/webp',
      'webp',
      'webp',
    ]);
    expect(meta.hasAlpha).toBe(true);
    expect((await sharp(resultado.contenido).stats()).isOpaque).toBe(false);
  });

  it('PNG con canal alfa pero totalmente opaco → JPEG (sin canal alfa)', async () => {
    const opaco = await sharp({
      create: { width: 50, height: 50, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const resultado = await procesarImagen(opaco);
    expect(resultado.tipoMime).toBe('image/jpeg');
    expect((await sharp(resultado.contenido).metadata()).channels).toBe(3);
  });

  it('una foto pequeña (600×400) NO se agranda', async () => {
    const resultado = await procesarImagen(await lisa(600, 400).jpeg().toBuffer());
    const meta = await sharp(resultado.contenido).metadata();
    expect([meta.width, meta.height]).toEqual([600, 400]);
  });

  it('orientación EXIF 6 → se gira (400×600, la parte roja arriba) y la orientación desaparece', async () => {
    const resultado = await procesarImagen(await jpegOrientacion6());
    const meta = await sharp(resultado.contenido).metadata();
    expect([meta.width, meta.height, meta.orientation]).toEqual([400, 600, undefined]);
    // Girada 90° a la derecha, la mitad izquierda (coral) del original queda ARRIBA.
    const { data } = await sharp(resultado.contenido)
      .extract({ left: 200, top: 100, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(200); // rojo del coral #E95778
  });

  it('imagen en escala de grises → JPEG', async () => {
    const gris = await lisa(40, 30).grayscale().png().toBuffer();
    const resultado = await procesarImagen(gris);
    expect(resultado.tipoMime).toBe('image/jpeg');
  });

  it('si con la calidad mínima no cabe, reduce las dimensiones hasta caber', async () => {
    const procesar = crearProcesadorImagen({ bytesObjetivo: 30 * 1024 });
    const resultado = await procesar(await jpegConExif(1600, 1200));
    expect(resultado.contenido.length).toBeLessThanOrEqual(30 * 1024);
    expect(resultado.ancho).toBeLessThan(LADO_MAXIMO);
  });

  describe('comprobantes de pago (más resolución que las fotos)', () => {
    const procesarComprobante = crearProcesadorImagen({
      ladoMaximo: COMPROBANTE_LADO_MAXIMO,
      bytesObjetivo: COMPROBANTE_PESO_OBJETIVO_KB * 1024,
    });

    it('una captura de teléfono 1080×2400 se guarda ENTERA (1080×2400), ≤ ~1 MB y sin EXIF', async () => {
      const resultado = await procesarComprobante(await capturaTelefono(1080, 2400));
      const meta = await sharp(resultado.contenido).metadata();
      expect([meta.width, meta.height]).toEqual([1080, 2400]);
      expect(resultado.contenido.length).toBeLessThanOrEqual(COMPROBANTE_PESO_OBJETIVO_KB * 1024);
      expect(meta.exif).toBeUndefined();
    });

    it('una captura 1440×3200 se reduce a 2400 px de lado mayor sin deformarse', async () => {
      const resultado = await procesarComprobante(await capturaTelefono(1440, 3200));
      const meta = await sharp(resultado.contenido).metadata();
      expect([meta.width, meta.height]).toEqual([1080, 2400]);
    });

    it('la misma captura como foto normal sigue reduciéndose a 1280 px', async () => {
      const resultado = await procesarImagen(await capturaTelefono(1080, 2400));
      const meta = await sharp(resultado.contenido).metadata();
      expect(Math.max(meta.width, meta.height)).toBe(LADO_MAXIMO);
    });
  });

  it('con un objetivo imposible no entra en un bucle: se detiene tras varias reducciones', async () => {
    const procesar = crearProcesadorImagen({ bytesObjetivo: 1, ladoMaximo: 200 });
    const resultado = await procesar(await jpegConExif(400, 300));
    expect(resultado.ancho).toBeLessThan(200);
    expect(resultado.contenido.length).toBeGreaterThan(1);
  });

  it('firma válida pero contenido ilegible → no-decodificable', async () => {
    expect((await errorDe(procesarImagen(pngFalso()))).motivo).toBe('no-decodificable');
  });

  it('JPEG truncado (cabecera legible, datos incompletos) → no-decodificable', async () => {
    const jpeg = await jpegConExif(800, 600);
    const truncado = jpeg.subarray(0, Math.floor(jpeg.length / 2));
    expect((await errorDe(procesarImagen(truncado))).motivo).toBe('no-decodificable');
  });

  it('cabecera sin dimensiones (0×0) → no-decodificable', async () => {
    expect((await errorDe(procesarImagen(await pngConDimensiones(0, 0)))).motivo).toBe(
      'no-decodificable',
    );
  });

  it('más píxeles que el límite (60 MP; «bomba» de descompresión) → demasiados-pixeles', async () => {
    const bomba = await pngConDimensiones(10_000, 6_000);
    expect(bomba.length).toBeLessThan(200);
    expect((await errorDe(procesarImagen(bomba))).motivo).toBe('demasiados-pixeles');
    const procesar = crearProcesadorImagen({ limitePixeles: 100 });
    expect((await errorDe(procesar(await lisa(20, 20).png().toBuffer()))).motivo).toBe(
      'demasiados-pixeles',
    );
  });
});
