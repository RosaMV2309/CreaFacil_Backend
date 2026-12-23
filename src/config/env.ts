import 'dotenv/config';
import { z } from 'zod';

import { resolve, sep } from 'node:path';

import { FOTO_MAX_MB_POR_DEFECTO } from '../shared/almacenamiento/almacenamiento.js';
import {
  COMPROBANTE_LADO_MAXIMO,
  COMPROBANTE_PESO_OBJETIVO_KB,
} from '../shared/imagenes/procesar-imagen.js';
import {
  CADUCIDAD_URL_FIRMADA_POR_DEFECTO,
  CARPETA_CLOUDINARY_POR_DEFECTO,
  type CredencialesCloudinary,
  FORMATO_CARPETA_CLOUDINARY,
  leerCloudinaryUrl,
} from '../shared/almacenamiento/cloudinary.js';

const urlBaseDatos = z
  .string({ error: 'DATABASE_URL es obligatoria' })
  .startsWith('postgresql://', 'DATABASE_URL debe ser una cadena de conexión de PostgreSQL');

/** Límite de intentos fallidos de inicio de sesión por defecto (decisión de la Fase 1). */
export const LOGIN_MAX_INTENTOS_POR_DEFECTO = 5;
/**
 * Con `NODE_ENV=test` y sin `LOGIN_MAX_INTENTOS` explícito, el límite sube para que las
 * pruebas automáticas (Vitest, newman) puedan repetirse sin quedar bloqueadas.
 */
export const LOGIN_MAX_INTENTOS_EN_PRUEBAS = 1000;

/** Cálculos públicos de cotización por IP y ventana (3.2). En pruebas, muy alto. */
export const COTIZACION_CALCULO_MAX_POR_DEFECTO = 30;
export const COTIZACION_CALCULO_MAX_EN_PRUEBAS = 100_000;

/** Solicitudes (4.1): antelación mínima de la fecha deseada y máximo de imágenes. */
export const SOLICITUD_MIN_DIAS_POR_DEFECTO = 1;
export const SOLICITUD_MAX_IMAGENES_POR_DEFECTO = 5;

/** Agenda (5.1): rango máximo de una consulta, en días (un trimestre largo). */
export const AGENDA_RANGO_MAX_DIAS_POR_DEFECTO = 93;

/** Avisos (6.1, RF-20): días de antelación del aviso de entrega próxima. */
export const AVISO_ENTREGA_DIAS_POR_DEFECTO = 2;

/**
 * AVISO_ENTREGA_DIAS: se avisa de los pedidos activos con la entrega entre hoy y hoy + N días
 * (0 = solo el mismo día). Entre 0 y 30.
 */
const campoAvisoEntregaDias = z.coerce
  .number({ error: 'AVISO_ENTREGA_DIAS debe ser un número entero de días' })
  .int('AVISO_ENTREGA_DIAS debe ser un número entero de días')
  .min(0, 'AVISO_ENTREGA_DIAS no puede ser negativo')
  .max(30, 'AVISO_ENTREGA_DIAS no puede superar 30')
  .default(AVISO_ENTREGA_DIAS_POR_DEFECTO);

/** Carpeta local (relativa a la de arranque o absoluta). */
const carpetaLocal = (nombre: string) =>
  z
    .string()
    .trim()
    .min(1, `${nombre} no puede estar vacía`)
    .refine((valor) => !valor.includes('\0'), `${nombre} no es una ruta válida`);

export const MENSAJE_FALTA_CLOUDINARY_URL =
  'falta CLOUDINARY_URL: es obligatoria con ALMACENAMIENTO_FOTOS=cloudinary. Cópiala del panel de Cloudinary (API Keys) en el .env, o usa ALMACENAMIENTO_FOTOS=local.';
export const MENSAJE_FORMATO_CLOUDINARY_URL =
  'CLOUDINARY_URL no tiene el formato cloudinary://<api_key>:<api_secret>@<cloud_name>. Cópiala tal cual del panel de Cloudinary.';

/**
 * Variables del almacenamiento de archivos (RF-04; 2.9). También las usa la limpieza de datos de
 * prueba (`cargarConfigAlmacenamiento`) para borrar las fotos de prueba del proveedor correcto.
 * Los mensajes de error NUNCA incluyen el valor de CLOUDINARY_URL.
 */
const camposAlmacenamiento = {
  /**
   * Carpeta donde el almacenamiento en disco guarda las fotos del catálogo (RF-04). Relativa a la
   * carpeta desde la que se arranca la API o absoluta. Está en .gitignore.
   */
  UPLOADS_DIR: carpetaLocal('UPLOADS_DIR').default('uploads'),
  /** Carpeta de los archivos PRIVADOS en disco (nunca servida). Fuera de UPLOADS_DIR. */
  PRIVADOS_DIR: carpetaLocal('PRIVADOS_DIR').default('privados'),
  /** Dónde se guardan las fotos NUEVAS: `local` (disco, por defecto) o `cloudinary`. */
  ALMACENAMIENTO_FOTOS: z
    .enum(['local', 'cloudinary'], {
      error: 'ALMACENAMIENTO_FOTOS debe ser «local» o «cloudinary»',
    })
    .default('local'),
  /** Credenciales de Cloudinary (secreto: solo en el .env). Vacía = ausente. */
  CLOUDINARY_URL: z.preprocess(
    (valor) => (typeof valor === 'string' && valor.trim() === '' ? undefined : valor),
    z
      .string({ error: MENSAJE_FORMATO_CLOUDINARY_URL })
      .refine((valor) => leerCloudinaryUrl(valor) !== null, MENSAJE_FORMATO_CLOUDINARY_URL)
      .optional(),
  ),
  /** Carpeta de Cloudinary para las fotos del catálogo. */
  CLOUDINARY_CARPETA: z
    .string()
    .trim()
    .max(100, 'CLOUDINARY_CARPETA no puede superar 100 caracteres')
    .regex(
      FORMATO_CARPETA_CLOUDINARY,
      'CLOUDINARY_CARPETA solo admite letras, números, «_» y «-» separados por «/» (p. ej. creafacil/servicios)',
    )
    .default(CARPETA_CLOUDINARY_POR_DEFECTO),
  /** Caducidad de las URL firmadas de los archivos privados, en segundos (30 a 3600). */
  CLOUDINARY_URL_FIRMADA_SEGUNDOS: z.coerce
    .number({ error: 'CLOUDINARY_URL_FIRMADA_SEGUNDOS debe ser un número entero de segundos' })
    .int('CLOUDINARY_URL_FIRMADA_SEGUNDOS debe ser un número entero de segundos')
    .min(30, 'CLOUDINARY_URL_FIRMADA_SEGUNDOS debe ser al menos 30')
    .max(3600, 'CLOUDINARY_URL_FIRMADA_SEGUNDOS no puede superar 3600 (una hora)')
    .default(CADUCIDAD_URL_FIRMADA_POR_DEFECTO),
};

interface DatosAlmacenamiento {
  ALMACENAMIENTO_FOTOS: 'local' | 'cloudinary';
  CLOUDINARY_URL?: string | undefined;
  UPLOADS_DIR: string;
  PRIVADOS_DIR: string;
}

/** Reglas entre variables: Cloudinary exige CLOUDINARY_URL; los privados, fuera de la carpeta pública. */
function comprobarAlmacenamiento(env: DatosAlmacenamiento, ctx: z.RefinementCtx): void {
  if (env.ALMACENAMIENTO_FOTOS === 'cloudinary' && env.CLOUDINARY_URL === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['CLOUDINARY_URL'],
      message: MENSAJE_FALTA_CLOUDINARY_URL,
    });
  }
  const publica = resolve(env.UPLOADS_DIR);
  const privada = resolve(env.PRIVADOS_DIR);
  const dentro = (a: string, b: string) => a === b || a.startsWith(b + sep);
  if (dentro(privada, publica) || dentro(publica, privada)) {
    ctx.addIssue({
      code: 'custom',
      path: ['PRIVADOS_DIR'],
      message:
        'PRIVADOS_DIR debe ser una carpeta distinta de UPLOADS_DIR y no estar dentro de ella',
    });
  }
}

/** Sustituye CLOUDINARY_URL por sus credenciales ya separadas (`undefined` si no hay). */
function credencialesCloudinary(url: string | undefined): {
  CLOUDINARY: CredencialesCloudinary | undefined;
} {
  return { CLOUDINARY: url === undefined ? undefined : (leerCloudinaryUrl(url) ?? undefined) };
}

const esquemaAlmacenamiento = z
  .object(camposAlmacenamiento)
  .superRefine(comprobarAlmacenamiento)
  .transform(({ CLOUDINARY_URL, ...config }) => ({
    ...config,
    ...credencialesCloudinary(CLOUDINARY_URL),
  }));

const esquemaEnv = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    DATABASE_URL: urlBaseDatos,
    JWT_SECRET: z
      .string({ error: 'JWT_SECRET es obligatoria' })
      .min(32, 'JWT_SECRET debe tener al menos 32 caracteres'),
    /** Duración del token: número + unidad (s, m, h, d), p. ej. `8h`. Sin unidad = segundos. */
    JWT_EXPIRES_IN: z
      .string()
      .trim()
      .regex(
        /^[1-9]\d*[smhd]?$/,
        'JWT_EXPIRES_IN debe ser un número con unidad s, m, h o d (p. ej. 8h)',
      )
      .default('8h'),
    CORS_ORIGIN: z
      .string()
      .default('http://localhost:5000')
      .transform((valor) => valor.split(',').map((origen) => origen.trim())),
    /** Intentos FALLIDOS de inicio de sesión permitidos por IP en cada ventana (RNF-01). */
    LOGIN_MAX_INTENTOS: z.coerce
      .number({ error: 'LOGIN_MAX_INTENTOS debe ser un número entero' })
      .int('LOGIN_MAX_INTENTOS debe ser un número entero')
      .min(1, 'LOGIN_MAX_INTENTOS debe ser al menos 1')
      .max(100_000, 'LOGIN_MAX_INTENTOS no puede superar 100000')
      .optional(),
    /** Duración de la ventana del límite de intentos, en minutos. */
    LOGIN_VENTANA_MINUTOS: z.coerce
      .number({ error: 'LOGIN_VENTANA_MINUTOS debe ser un número entero' })
      .int('LOGIN_VENTANA_MINUTOS debe ser un número entero')
      .min(1, 'LOGIN_VENTANA_MINUTOS debe ser al menos 1')
      .max(1440, 'LOGIN_VENTANA_MINUTOS no puede superar 1440 (un día)')
      .default(15),
    /**
     * Cálculos PÚBLICOS de cotización permitidos por IP en cada ventana (3.2). `0` = sin límite.
     * Por defecto 30 (o 100000 con NODE_ENV=test, para no estorbar a Vitest ni a newman).
     */
    COTIZACION_CALCULO_MAX: z.coerce
      .number({ error: 'COTIZACION_CALCULO_MAX debe ser un número entero' })
      .int('COTIZACION_CALCULO_MAX debe ser un número entero')
      .min(0, 'COTIZACION_CALCULO_MAX no puede ser negativo (0 desactiva el límite)')
      .max(100_000, 'COTIZACION_CALCULO_MAX no puede superar 100000')
      .optional(),
    /** Duración de la ventana del límite del cálculo, en minutos. */
    COTIZACION_CALCULO_VENTANA_MINUTOS: z.coerce
      .number({ error: 'COTIZACION_CALCULO_VENTANA_MINUTOS debe ser un número entero' })
      .int('COTIZACION_CALCULO_VENTANA_MINUTOS debe ser un número entero')
      .min(1, 'COTIZACION_CALCULO_VENTANA_MINUTOS debe ser al menos 1')
      .max(1440, 'COTIZACION_CALCULO_VENTANA_MINUTOS no puede superar 1440 (un día)')
      .default(1),
    /**
     * Origen público de la API (sin barra final ni ruta), con el que se construyen las URL ABSOLUTAS
     * de las fotos: `${PUBLIC_BASE_URL}/uploads/<archivo>`. Por defecto `http://localhost:${PORT}`.
     */
    PUBLIC_BASE_URL: z
      .url({
        protocol: /^https?$/,
        error: 'PUBLIC_BASE_URL debe ser una URL http(s), por ejemplo http://localhost:3000',
      })
      .transform((valor) => valor.replace(/\/+$/, ''))
      .refine((valor) => {
        const url = new URL(valor);
        return url.pathname === '/' && !url.search && !url.hash;
      }, 'PUBLIC_BASE_URL solo debe tener el origen (protocolo, servidor y puerto), sin ruta')
      .optional(),
    /**
     * Tamaño máximo de una foto subida, en MB (2.8b). Lo que llega se procesa y se guarda reducido
     * (≤ 1280 px y ~500 KB); este límite solo protege la recepción. Más grande → 413.
     */
    FOTO_MAX_MB: z.coerce
      .number({ error: 'FOTO_MAX_MB debe ser un número entero de MB' })
      .int('FOTO_MAX_MB debe ser un número entero de MB')
      .min(1, 'FOTO_MAX_MB debe ser al menos 1')
      .max(50, 'FOTO_MAX_MB no puede superar 50')
      .default(FOTO_MAX_MB_POR_DEFECTO),
    /**
     * Comprobantes de pago: lado más largo (px) y peso objetivo (KB) con que se guardan. Más que las
     * fotos (1280 px, ~500 KB) para que una captura larga de teléfono siga siendo legible.
     */
    COMPROBANTE_LADO_MAXIMO: z.coerce
      .number({ error: 'COMPROBANTE_LADO_MAXIMO debe ser un número entero de píxeles' })
      .int('COMPROBANTE_LADO_MAXIMO debe ser un número entero de píxeles')
      .min(1280, 'COMPROBANTE_LADO_MAXIMO debe ser al menos 1280')
      .max(4096, 'COMPROBANTE_LADO_MAXIMO no puede superar 4096')
      .default(COMPROBANTE_LADO_MAXIMO),
    COMPROBANTE_PESO_OBJETIVO_KB: z.coerce
      .number({ error: 'COMPROBANTE_PESO_OBJETIVO_KB debe ser un número entero de KB' })
      .int('COMPROBANTE_PESO_OBJETIVO_KB debe ser un número entero de KB')
      .min(300, 'COMPROBANTE_PESO_OBJETIVO_KB debe ser al menos 300')
      .max(3000, 'COMPROBANTE_PESO_OBJETIVO_KB no puede superar 3000')
      .default(COMPROBANTE_PESO_OBJETIVO_KB),
    /**
     * Solicitudes (4.1, RF-10): días mínimos de antelación de la fecha deseada (1 = desde mañana)
     * y máximo de imágenes de referencia por solicitud (cada una hasta FOTO_MAX_MB).
     */
    SOLICITUD_MIN_DIAS: z.coerce
      .number({ error: 'SOLICITUD_MIN_DIAS debe ser un número entero de días' })
      .int('SOLICITUD_MIN_DIAS debe ser un número entero de días')
      .min(1, 'SOLICITUD_MIN_DIAS debe ser al menos 1 (la fecha deseada no puede ser hoy)')
      .max(365, 'SOLICITUD_MIN_DIAS no puede superar 365')
      .default(SOLICITUD_MIN_DIAS_POR_DEFECTO),
    SOLICITUD_MAX_IMAGENES: z.coerce
      .number({ error: 'SOLICITUD_MAX_IMAGENES debe ser un número entero' })
      .int('SOLICITUD_MAX_IMAGENES debe ser un número entero')
      .min(1, 'SOLICITUD_MAX_IMAGENES debe ser al menos 1')
      .max(10, 'SOLICITUD_MAX_IMAGENES no puede superar 10')
      .default(SOLICITUD_MAX_IMAGENES_POR_DEFECTO),
    /**
     * Agenda (5.1). RN-06 es PROPUESTA del borrador DERCAS v1.1: con `true` (por defecto) un pedido
     * solo ocupa la agenda con el anticipo confirmado y, si no, es tentativo («Pendiente de
     * anticipo»). Con `false` se aplica solo RN-03: todo pedido activo ocupa la agenda.
     */
    AGENDA_EXIGIR_ANTICIPO: z
      .enum(['true', 'false'], { error: 'AGENDA_EXIGIR_ANTICIPO debe ser true o false' })
      .default('true')
      .transform((valor) => valor === 'true'),
    /** Días máximos del rango que se puede consultar en GET /admin/agenda (7 a 366). */
    AGENDA_RANGO_MAX_DIAS: z.coerce
      .number({ error: 'AGENDA_RANGO_MAX_DIAS debe ser un número entero de días' })
      .int('AGENDA_RANGO_MAX_DIAS debe ser un número entero de días')
      .min(7, 'AGENDA_RANGO_MAX_DIAS debe ser al menos 7')
      .max(366, 'AGENDA_RANGO_MAX_DIAS no puede superar 366')
      .default(AGENDA_RANGO_MAX_DIAS_POR_DEFECTO),
    AVISO_ENTREGA_DIAS: campoAvisoEntregaDias,
    ...camposAlmacenamiento,
  })
  .superRefine(comprobarAlmacenamiento)
  .transform(({ CLOUDINARY_URL, ...env }) => ({
    ...env,
    ...credencialesCloudinary(CLOUDINARY_URL),
    PUBLIC_BASE_URL: env.PUBLIC_BASE_URL ?? `http://localhost:${env.PORT}`,
    LOGIN_MAX_INTENTOS:
      env.LOGIN_MAX_INTENTOS ??
      (env.NODE_ENV === 'test' ? LOGIN_MAX_INTENTOS_EN_PRUEBAS : LOGIN_MAX_INTENTOS_POR_DEFECTO),
    COTIZACION_CALCULO_MAX:
      env.COTIZACION_CALCULO_MAX ??
      (env.NODE_ENV === 'test'
        ? COTIZACION_CALCULO_MAX_EN_PRUEBAS
        : COTIZACION_CALCULO_MAX_POR_DEFECTO),
  }));

/**
 * Variables que solo usa el seed (`npm run db:seed`) para crear la cuenta de la administradora.
 * El servidor de la API no las necesita, así que no se exigen al arrancarlo.
 */
const esquemaEnvSeed = z.object({
  DATABASE_URL: urlBaseDatos,
  ADMIN_EMAIL: z
    .string({ error: 'ADMIN_EMAIL es obligatoria' })
    .trim()
    .toLowerCase()
    .pipe(z.email('ADMIN_EMAIL debe ser un correo electrónico válido')),
  ADMIN_PASSWORD: z
    .string({ error: 'ADMIN_PASSWORD es obligatoria' })
    .min(8, 'ADMIN_PASSWORD debe tener al menos 8 caracteres')
    // bcrypt solo tiene en cuenta los primeros 72 bytes.
    .max(72, 'ADMIN_PASSWORD no puede superar 72 caracteres'),
  ADMIN_NOMBRE: z
    .string()
    .trim()
    .min(2, 'ADMIN_NOMBRE es demasiado corto')
    .max(120)
    .default('Administradora'),
});

/** Variables del script `npm run avisos:entrega-proxima` (no necesita las del servidor). */
const esquemaEnvAvisos = z.object({
  DATABASE_URL: urlBaseDatos,
  AVISO_ENTREGA_DIAS: campoAvisoEntregaDias,
});

export type Env = z.infer<typeof esquemaEnv>;
export type EnvAvisos = z.infer<typeof esquemaEnvAvisos>;
export type EnvSeed = z.infer<typeof esquemaEnvSeed>;

function validar<T extends z.ZodType>(esquema: T, fuente: NodeJS.ProcessEnv): z.infer<T> {
  const resultado = esquema.safeParse(fuente);
  if (!resultado.success) {
    const detalles = resultado.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Configuración inválida en las variables de entorno:\n${detalles}`);
  }
  return resultado.data;
}

export function cargarEnv(fuente: NodeJS.ProcessEnv = process.env): Env {
  return validar(esquemaEnv, fuente);
}

export type ConfigAlmacenamientoEnv = z.infer<typeof esquemaAlmacenamiento>;

/** Solo las variables del almacenamiento (la usa la limpieza de datos de prueba). */
export function cargarConfigAlmacenamiento(
  fuente: NodeJS.ProcessEnv = process.env,
): ConfigAlmacenamientoEnv {
  return validar(esquemaAlmacenamiento, fuente);
}

export function cargarEnvAvisos(fuente: NodeJS.ProcessEnv = process.env): EnvAvisos {
  return validar(esquemaEnvAvisos, fuente);
}

export function cargarEnvSeed(fuente: NodeJS.ProcessEnv = process.env): EnvSeed {
  return validar(esquemaEnvSeed, fuente);
}
