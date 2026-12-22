/**
 * Solicitudes (4.1): partes puras, recepción multipart, enlaces firmados y reglas del servicio con
 * dobles de prueba (sin base de datos). El flujo HTTP completo está en
 * `tests/integracion/solicitudes.integracion.test.ts`.
 */
import multer from 'multer';
import { describe, expect, it, vi } from 'vitest';

import { cargarEnv } from '../src/config/env.js';
import type { CotizacionGuardada } from '../src/modules/cotizaciones/cotizaciones.repository.js';
import {
  crearFirmadorEnlaces,
  mensajeMaximoImagenes,
  tipoMimeDeReferencia,
  traducirErrorRecepcion,
} from '../src/modules/solicitudes/imagenes-solicitud.js';
import type {
  SolicitudesRepository,
  SolicitudGuardada,
} from '../src/modules/solicitudes/solicitudes.repository.js';
import {
  esFechaDeCalendario,
  esquemasCrear,
  esquemasImagenPrivada,
  esquemasResponder,
} from '../src/modules/solicitudes/solicitudes.schemas.js';
import {
  crearSolicitudesService,
  type DependenciasSolicitudes,
  hoyEnZona,
  MENSAJE_IMAGEN_NO_EXISTE,
  MENSAJE_SIN_CONFIGURACION,
  MENSAJE_SIN_SERVICIO,
  MENSAJE_YA_TIENE_COTIZACION,
  sumarDias,
  validarFechaDeseada,
} from '../src/modules/solicitudes/solicitudes.service.js';
import type { AlmacenamientoArchivos } from '../src/shared/almacenamiento/almacenamiento.js';
import { AppError } from '../src/shared/errors/index.js';
import { ErrorImagen, type ImagenProcesada } from '../src/shared/imagenes/procesar-imagen.js';

const AHORA = new Date('2026-12-10T15:00:00.000Z');
const ID = '11111111-1111-4111-8111-111111111111';
const IMAGEN = '22222222-2222-4222-8222-222222222222';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

describe('fechas (función pura)', () => {
  it('hoy en Ecuador y suma de días', () => {
    // 10/12 a las 03:00 UTC sigue siendo el 9/12 en Guayaquil (UTC-5).
    expect(hoyEnZona(new Date('2026-12-10T03:00:00.000Z'))).toBe('2026-12-09');
    expect(sumarDias('2026-12-31', 1)).toBe('2027-01-01');
  });

  it('fecha de calendario real', () => {
    expect(esFechaDeCalendario('2027-02-28')).toBe(true);
    expect(esFechaDeCalendario('2027-02-30')).toBe(false);
    expect(esFechaDeCalendario('mañana')).toBe(false);
  });

  it('mínimo configurable y máximo de dos años', () => {
    expect(() => {
      validarFechaDeseada('2026-12-11', AHORA, 1);
    }).not.toThrow();
    expect(() => {
      validarFechaDeseada('2026-12-11', AHORA, 3);
    }).toThrow('La fecha deseada debe ser a partir del 13/12/2026.');
    expect(() => {
      validarFechaDeseada('2029-01-01', AHORA, 1);
    }).toThrow(/no puede ser posterior al 09\/12\/2028/);
  });
});

describe('esquemas', () => {
  it('convierte los textos del multipart', () => {
    const datos = esquemasCrear.body.parse(
      Object.assign(Object.create(null) as object, {
        servicioId: ID,
        descripcion: 'Piñata grande de estrella',
        fechaDeseada: '2027-01-15',
        complejidad: 'BAJA',
        cantidad: '3',
        anchoCm: '',
        materialIds: IMAGEN,
      }),
    );
    expect(datos.cotizacion).toEqual({
      complejidad: 'BAJA',
      cantidad: 3,
      anchoCm: null,
      altoCm: null,
      materialIds: [IMAGEN],
    });
    expect(esquemasCrear.body.safeParse({ ...datos, cantidad: '2,5' }).success).toBe(false);
    expect(
      esquemasCrear.body.parse({
        servicioId: ID,
        descripcion: 'Sin cotización',
        fechaDeseada: '2027-01-15',
      }).cotizacion,
    ).toBeNull();
    expect(esquemasCrear.body.safeParse([]).success).toBe(false);
  });

  it('responder: complejidad MEDIA por defecto y observaciones vacías → null', () => {
    expect(esquemasResponder.body.parse({ precioFinal: 10, observacionesAdmin: '' })).toEqual({
      precioFinal: '10.00',
      observacionesAdmin: null,
      complejidad: 'MEDIA',
    });
  });

  it('enlace privado: caducidad numérica y firma de 43 caracteres', () => {
    expect(
      esquemasImagenPrivada.query.parse({ caduca: '1800000000', firma: 'a'.repeat(43) }).caduca,
    ).toBe(1_800_000_000);
    expect(esquemasImagenPrivada.query.safeParse({ caduca: '-1', firma: 'x' }).success).toBe(false);
  });

  it('variables de entorno de solicitudes', () => {
    const base = { DATABASE_URL: 'postgresql://u:c@localhost/x', JWT_SECRET: 'x'.repeat(32) };
    expect(cargarEnv(base)).toMatchObject({ SOLICITUD_MIN_DIAS: 1, SOLICITUD_MAX_IMAGENES: 5 });
    expect(
      cargarEnv({ ...base, SOLICITUD_MIN_DIAS: '3', SOLICITUD_MAX_IMAGENES: '2' }),
    ).toMatchObject({ SOLICITUD_MIN_DIAS: 3, SOLICITUD_MAX_IMAGENES: 2 });
    expect(() => cargarEnv({ ...base, SOLICITUD_MIN_DIAS: '0' })).toThrow(/SOLICITUD_MIN_DIAS/);
    expect(() => cargarEnv({ ...base, SOLICITUD_MAX_IMAGENES: '11' })).toThrow(
      /SOLICITUD_MAX_IMAGENES/,
    );
  });
});

describe('enlaces firmados y recepción', () => {
  it('firma, verifica y caduca', () => {
    let ahora = AHORA;
    const firmador = crearFirmadorEnlaces({ secreto: 's', segundos: 60, ahora: () => ahora });
    const { caduca, firma, caducaEn } = firmador.firmar(IMAGEN);
    expect(caducaEn.getTime()).toBe(AHORA.getTime() + 60_000);
    expect(firmador.verificar(IMAGEN, caduca, firma)).toBe(true);
    expect(firmador.verificar(ID, caduca, firma)).toBe(false);
    expect(firmador.verificar(IMAGEN, caduca, 'corta')).toBe(false);
    ahora = new Date(AHORA.getTime() + 61_000);
    expect(firmador.verificar(IMAGEN, caduca, firma)).toBe(false);
    // Sin `ahora` usa el reloj real.
    const real = crearFirmadorEnlaces({ secreto: 's', segundos: 60 });
    const enlace = real.firmar(IMAGEN);
    expect(real.verificar(IMAGEN, enlace.caduca, enlace.firma)).toBe(true);
  });

  it('tipo de contenido por la extensión', () => {
    expect(tipoMimeDeReferencia('privado:a.png')).toBe('image/png');
    expect(tipoMimeDeReferencia('privado:a.webp')).toBe('image/webp');
    expect(tipoMimeDeReferencia('privado:a.jpg')).toBe('image/jpeg');
  });

  it('traduce los errores de multer', () => {
    const tamano = 1024 * 1024;
    expect(
      traducirErrorRecepcion(new multer.MulterError('LIMIT_FILE_SIZE'), 5, tamano).estado,
    ).toBe(413);
    for (const codigo of ['LIMIT_FILE_COUNT', 'LIMIT_UNEXPECTED_FILE'] as const) {
      expect(traducirErrorRecepcion(new multer.MulterError(codigo), 5, tamano).message).toBe(
        mensajeMaximoImagenes(5),
      );
    }
    const campos = traducirErrorRecepcion(new multer.MulterError('LIMIT_FIELD_COUNT'), 5, tamano);
    expect([campos.estado, campos.codigo]).toEqual([400, 'VALIDACION']);
    const otro = traducirErrorRecepcion(new Error('Unexpected end of form'), 5, tamano);
    expect([otro.estado, otro.codigo]).toEqual([400, 'SOLICITUD_INVALIDA']);
  });
});

// ---------------------------------------------------------------------------------------------
// Servicio con dobles de prueba
// ---------------------------------------------------------------------------------------------

function cotizacion(horas = '2.00'): CotizacionGuardada {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    clienteId: ID,
    cliente: { id: ID, nombre: 'Ana', email: 'ana@x.test' },
    servicio: { id: ID, nombre: 'Piñata' },
    configuracionPrecios: { id: ID, vigenteDesde: AHORA },
    anchoCm: null,
    altoCm: null,
    cantidad: 1,
    detallesDiseno: 'Piñata de prueba',
    complejidad: 'MEDIA',
    horasManoObra: horas,
    costoManoObraHora: '5.00',
    factorComplejidad: '1.25',
    subtotalMateriales: '1.00',
    costoManoObra: '10.00',
    valorEstimado: '13.75',
    precioFinal: null,
    esEstimada: true,
    estado: 'PENDIENTE',
    observacionesAdmin: null,
    enviadaEn: null,
    respondidaEn: null,
    createdAt: AHORA,
    pedido: null,
    materiales: [],
  };
}

function solicitud(extra: Partial<SolicitudGuardada> = {}): SolicitudGuardada {
  return {
    id: ID,
    clienteId: ID,
    cliente: { id: ID, nombre: 'Ana', email: 'ana@x.test', telefono: null },
    servicio: { id: ID, nombre: 'Piñata' },
    descripcion: 'Piñata de prueba',
    fechaDeseada: new Date('2026-12-20T00:00:00.000Z'),
    estado: 'PENDIENTE',
    createdAt: AHORA,
    updatedAt: AHORA,
    imagenes: [],
    cotizacion: null,
    pedido: null,
    ...extra,
  };
}

const procesada: ImagenProcesada = {
  contenido: Buffer.from('procesada'),
  tipoMime: 'image/jpeg',
  extension: 'jpg',
  ancho: 10,
  alto: 10,
};

function crearDobles(extra: Partial<DependenciasSolicitudes> = {}) {
  const repositorio = {
    crear: vi.fn<SolicitudesRepository['crear']>(() => Promise.resolve(ID)),
    listar: vi.fn<SolicitudesRepository['listar']>(() =>
      Promise.resolve({ filas: [solicitud()], total: 1 }),
    ),
    obtener: vi.fn<SolicitudesRepository['obtener']>(() => Promise.resolve(solicitud())),
    responderConPrecio: vi.fn<SolicitudesRepository['responderConPrecio']>(() =>
      Promise.resolve(true),
    ),
    obtenerImagen: vi.fn<SolicitudesRepository['obtenerImagen']>(() =>
      Promise.resolve({ referencia: 'privado:a.png' }),
    ),
  } satisfies SolicitudesRepository;
  const almacenamiento = {
    guardar: vi.fn<AlmacenamientoArchivos['guardar']>(({ clave }) =>
      Promise.resolve({ clave: `privado:${clave}`, url: null }),
    ),
    eliminar: vi.fn<AlmacenamientoArchivos['eliminar']>(() => Promise.resolve()),
    urlPublica: vi.fn<AlmacenamientoArchivos['urlPublica']>(() => null),
    accesoPrivado: vi.fn<NonNullable<AlmacenamientoArchivos['accesoPrivado']>>(() =>
      Promise.resolve({ tipo: 'contenido' as const, contenido: Buffer.from('img') }),
    ),
  } satisfies AlmacenamientoArchivos;
  const avisar = vi.fn();
  let n = 0;
  const deps: DependenciasSolicitudes = {
    repositorio,
    cotizaciones: { preparar: vi.fn() },
    cotizacionesRepositorio: {
      obtenerServicioParaCotizar: vi.fn(() =>
        Promise.resolve({
          id: ID,
          nombre: 'x',
          disponible: true,
          horasManoObra: null,
          materiales: [],
        }),
      ),
      obtenerConfiguracionVigente: vi.fn(() =>
        Promise.resolve({
          id: ID,
          costoManoObraHora: '5.00',
          factores: { BAJA: '1', MEDIA: '1', ALTA: '1' },
        }),
      ),
    },
    almacenamiento,
    firmador: crearFirmadorEnlaces({ secreto: 's', segundos: 300, ahora: () => AHORA }),
    urlBase: 'http://api.test',
    uuid: () => `44444444-4444-4444-8444-44444444444${String(n++)}`,
    minDias: 1,
    tamanoMaximo: 100,
    procesar: vi.fn(() => Promise.resolve(procesada)),
    ahora: () => AHORA,
    avisar,
    ...extra,
  };
  return { deps, repositorio, almacenamiento, avisar, servicio: crearSolicitudesService(deps) };
}

const datos = {
  servicioId: ID,
  descripcion: 'Piñata de prueba',
  fechaDeseada: '2026-12-20',
  cotizacion: null,
};

async function capturar(promesa: Promise<unknown>): Promise<AppError> {
  try {
    await promesa;
  } catch (error) {
    if (error instanceof AppError) {
      return error;
    }
    throw error;
  }
  throw new Error('No se lanzó ningún AppError');
}

describe('crear: imágenes y atomicidad', () => {
  it('valida el contenido de cada imagen antes de guardar nada', async () => {
    const { servicio, almacenamiento } = crearDobles();
    const vacia = await capturar(servicio.crear(ID, datos, [{ contenido: Buffer.alloc(0) }]));
    expect(vacia.detalles?.[0]?.campo).toBe('imagenes.0');
    const grande = await capturar(
      servicio.crear(ID, datos, [{ contenido: Buffer.concat([JPEG, Buffer.alloc(200)]) }]),
    );
    expect([grande.estado, grande.codigo]).toEqual([413, 'ARCHIVO_DEMASIADO_GRANDE']);
    expect(almacenamiento.guardar).not.toHaveBeenCalled();
  });

  it.each([
    ['demasiados-pixeles', /megapíxeles/],
    ['no-decodificable', /dañado o incompleto/],
  ] as const)('ErrorImagen «%s» → 400 en imagenes.1', async (motivo, mensaje) => {
    const procesar = vi
      .fn()
      .mockResolvedValueOnce(procesada)
      .mockRejectedValueOnce(new ErrorImagen(motivo));
    const { servicio } = crearDobles({ procesar });
    const error = await capturar(
      servicio.crear(ID, datos, [{ contenido: JPEG }, { contenido: JPEG }]),
    );
    expect(error.detalles?.[0]).toMatchObject({
      campo: 'imagenes.1',
      mensaje: expect.stringMatching(mensaje) as string,
    });
  });

  it('un fallo inesperado del procesado se propaga', async () => {
    const { servicio } = crearDobles({ procesar: vi.fn().mockRejectedValue(new Error('sharp')) });
    await expect(servicio.crear(ID, datos, [{ contenido: JPEG }])).rejects.toThrow('sharp');
  });

  it('si la BD falla se borran los archivos; un borrado fallido solo se avisa', async () => {
    const { servicio, repositorio, almacenamiento, avisar } = crearDobles();
    repositorio.crear.mockRejectedValueOnce(new Error('bd'));
    almacenamiento.eliminar.mockRejectedValueOnce(new Error('EPERM'));
    await expect(
      servicio.crear(ID, datos, [{ contenido: JPEG }, { contenido: JPEG }]),
    ).rejects.toThrow('bd');
    expect(almacenamiento.eliminar).toHaveBeenCalledTimes(2);
    expect(avisar).toHaveBeenCalledWith(
      expect.stringMatching(/No se pudo borrar el archivo privado/),
      expect.any(Error),
    );
  });

  it('crea y devuelve enlaces firmados de las imágenes en disco', async () => {
    const { servicio, repositorio } = crearDobles();
    repositorio.obtener.mockResolvedValueOnce(
      solicitud({ imagenes: [{ id: IMAGEN, orden: 0, referencia: 'privado:a.jpg' }] }),
    );
    const vista = await servicio.crear(ID, datos, [{ contenido: JPEG }]);
    expect(vista.imagenes[0]?.url).toMatch(
      new RegExp(`^http://api\\.test/api/v1/archivos/solicitudes/${IMAGEN}\\?caduca=\\d+&firma=`),
    );
    expect(repositorio.crear).toHaveBeenCalledWith(
      expect.objectContaining({ imagenes: ['privado:44444444-4444-4444-8444-444444444440.jpg'] }),
    );
  });

  it('servicio no disponible → 404; el repositorio devolviendo null tras crear → 404', async () => {
    const { servicio, deps, repositorio } = crearDobles();
    vi.mocked(deps.cotizacionesRepositorio.obtenerServicioParaCotizar).mockResolvedValueOnce(null);
    expect((await capturar(servicio.crear(ID, datos, []))).estado).toBe(404);
    repositorio.obtener.mockResolvedValueOnce(null);
    expect((await capturar(servicio.crear(ID, datos, []))).estado).toBe(404);
  });
});

describe('enlaces de imágenes en Cloudinary', () => {
  const conCloudinary = solicitud({
    imagenes: [{ id: IMAGEN, orden: 0, referencia: 'cloudinary-privado:creafacil/x/a.jpg' }],
    cotizacion: cotizacion('0.00'),
  });

  it('URL firmada de Cloudinary con su caducidad y cotización MANUAL', async () => {
    const { servicio, repositorio, almacenamiento } = crearDobles();
    repositorio.obtener.mockResolvedValue(conCloudinary);
    almacenamiento.accesoPrivado.mockResolvedValueOnce({
      tipo: 'url',
      url: 'https://res.cloudinary.com/firmada',
      caducaEn: AHORA,
    });
    const vista = await servicio.obtenerAdmin(ID);
    expect(vista.imagenes[0]).toEqual({
      id: IMAGEN,
      orden: 0,
      url: 'https://res.cloudinary.com/firmada',
      caducaEn: AHORA.toISOString(),
    });
    expect(vista.origenCotizacion).toBe('MANUAL');
    // Respuesta inesperada (contenido) o error del proveedor → url null, la solicitud se ve.
    almacenamiento.accesoPrivado.mockResolvedValueOnce({ tipo: 'contenido', contenido: JPEG });
    expect((await servicio.obtenerDelCliente(ID, ID)).imagenes[0]?.url).toBeNull();
    almacenamiento.accesoPrivado.mockRejectedValueOnce(new Error('caído'));
    expect((await servicio.obtenerDelCliente(ID, ID)).imagenes[0]?.url).toBeNull();
  });

  it('almacenamiento sin archivos privados → url null', async () => {
    const { deps, repositorio, almacenamiento } = crearDobles();
    repositorio.obtener.mockResolvedValue(conCloudinary);
    const sinPrivados = {
      guardar: almacenamiento.guardar,
      eliminar: almacenamiento.eliminar,
      urlPublica: almacenamiento.urlPublica,
    };
    const servicio = crearSolicitudesService({ ...deps, almacenamiento: sinPrivados });
    expect((await servicio.obtenerDelCliente(ID, ID)).imagenes[0]?.url).toBeNull();
  });
});

describe('responder una solicitud sin cotización (RF-11)', () => {
  it.each([
    [{ cotizacion: cotizacion() }, 409, MENSAJE_YA_TIENE_COTIZACION],
    [{ estado: 'RECHAZADA' as const }, 409, /Esta solicitud está rechazada/],
    [{ servicio: null }, 409, MENSAJE_SIN_SERVICIO],
  ])('%o → %i', async (extra, estado, mensaje) => {
    const { servicio, repositorio } = crearDobles();
    repositorio.obtener.mockResolvedValueOnce(solicitud(extra));
    const error = await capturar(
      servicio.responder(ID, {
        precioFinal: '10.00',
        observacionesAdmin: null,
        complejidad: 'MEDIA',
      }),
    );
    expect(error.estado).toBe(estado);
    expect(error.message).toMatch(mensaje);
  });

  it('sin configuración vigente → 422; carrera perdida → 409', async () => {
    const { servicio, deps, repositorio } = crearDobles();
    vi.mocked(deps.cotizacionesRepositorio.obtenerConfiguracionVigente).mockResolvedValueOnce(null);
    const entrada = {
      precioFinal: '10.00',
      observacionesAdmin: null,
      complejidad: 'ALTA' as const,
    };
    const sinConfig = await capturar(servicio.responder(ID, entrada));
    expect([sinConfig.estado, sinConfig.message]).toEqual([422, MENSAJE_SIN_CONFIGURACION]);
    repositorio.responderConPrecio.mockResolvedValueOnce(false);
    expect((await capturar(servicio.responder(ID, entrada))).estado).toBe(409);
  });

  it('listados del cliente y de la administradora paginados', async () => {
    const { servicio, repositorio } = crearDobles();
    repositorio.listar.mockResolvedValueOnce({
      filas: [solicitud({ cotizacion: cotizacion() })],
      total: 1,
    });
    const admin = await servicio.listarAdmin({ pagina: 1, porPagina: 20 });
    expect(admin.datos[0]?.cotizacion).toEqual({
      id: '33333333-3333-4333-8333-333333333333',
      estado: 'PENDIENTE',
      esEstimada: true,
      valorEstimado: '13.75',
      precioFinal: null,
    });
    expect(admin.datos[0]?.origenCotizacion).toBe('CALCULADA');
    const cliente = await servicio.listarDelCliente(ID, { pagina: 1, porPagina: 20 });
    expect(cliente.paginacion).toEqual({ pagina: 1, porPagina: 20, total: 1, totalPaginas: 1 });
  });
});

describe('leerImagenPrivada', () => {
  function firmado() {
    const firmador = crearFirmadorEnlaces({ secreto: 's', segundos: 300, ahora: () => AHORA });
    return firmador.firmar(IMAGEN);
  }

  it('firma inválida → 403; válida → contenido con su tipo y segundos restantes', async () => {
    const { servicio } = crearDobles();
    const { caduca, firma } = firmado();
    expect(
      (await capturar(servicio.leerImagenPrivada(IMAGEN, caduca, 'x'.repeat(43)))).estado,
    ).toBe(403);
    await expect(servicio.leerImagenPrivada(IMAGEN, caduca, firma)).resolves.toEqual({
      contenido: Buffer.from('img'),
      tipoMime: 'image/png',
      segundosRestantes: 300,
    });
  });

  it('inexistente, de Cloudinary, sin privados, ilegible o con URL → 404', async () => {
    const { caduca, firma } = firmado();
    const casos: ((d: ReturnType<typeof crearDobles>) => DependenciasSolicitudes | undefined)[] = [
      (d) => {
        d.repositorio.obtenerImagen.mockResolvedValueOnce(null);
        return undefined;
      },
      (d) => {
        d.repositorio.obtenerImagen.mockResolvedValueOnce({
          referencia: 'cloudinary-privado:c/a.jpg',
        });
        return undefined;
      },
      (d) => {
        const sinPrivados = {
          guardar: d.almacenamiento.guardar,
          eliminar: d.almacenamiento.eliminar,
          urlPublica: d.almacenamiento.urlPublica,
        };
        return { ...d.deps, almacenamiento: sinPrivados };
      },
      (d) => {
        d.almacenamiento.accesoPrivado.mockRejectedValueOnce(new Error('ENOENT'));
        return undefined;
      },
      (d) => {
        d.almacenamiento.accesoPrivado.mockResolvedValueOnce({
          tipo: 'url',
          url: 'u',
          caducaEn: AHORA,
        });
        return undefined;
      },
    ];
    for (const preparar of casos) {
      const dobles = crearDobles();
      const otras = preparar(dobles);
      const servicio = otras ? crearSolicitudesService(otras) : dobles.servicio;
      const error = await capturar(servicio.leerImagenPrivada(IMAGEN, caduca, firma));
      expect([error.estado, error.message]).toEqual([404, MENSAJE_IMAGEN_NO_EXISTE]);
    }
  });

  it('dependencias por defecto (reloj, aviso y procesado reales)', async () => {
    const { deps, repositorio, almacenamiento } = crearDobles();
    const advertencia = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // Solo las dependencias obligatorias: reloj, aviso, procesado y tamaño por defecto.
    const servicio = crearSolicitudesService({
      repositorio: deps.repositorio,
      cotizaciones: deps.cotizaciones,
      cotizacionesRepositorio: deps.cotizacionesRepositorio,
      almacenamiento: deps.almacenamiento,
      firmador: deps.firmador,
      urlBase: deps.urlBase,
      uuid: deps.uuid,
      minDias: 1,
    });
    repositorio.obtener.mockResolvedValueOnce(
      solicitud({ imagenes: [{ id: IMAGEN, orden: 0, referencia: 'cloudinary-privado:c/a.jpg' }] }),
    );
    almacenamiento.accesoPrivado.mockRejectedValueOnce(new Error('caído'));
    expect((await servicio.obtenerDelCliente(ID, ID)).imagenes[0]?.url).toBeNull();
    expect(advertencia).toHaveBeenCalled();
    advertencia.mockRestore();
    // sharp real rechaza bytes que solo tienen la firma JPEG. Con el reloj REAL la fecha deseada
    // debe ser futura respecto a hoy (una fecha fija caducaría y fallaría antes por la fecha).
    const futura = { ...datos, fechaDeseada: sumarDias(hoyEnZona(new Date()), 30) };
    const error = await capturar(servicio.crear(ID, futura, [{ contenido: JPEG }]));
    expect(error.detalles?.[0]?.campo).toBe('imagenes.0');
  });
});
