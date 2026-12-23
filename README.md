# CreaFacil_Backend

[![CI](https://github.com/RosaMV2309/CreaFacil_Backend/actions/workflows/ci.yml/badge.svg?branch=develop)](https://github.com/RosaMV2309/CreaFacil_Backend/actions/workflows/ci.yml)

Servidor y API REST de **CreaFácil**: aplicación multiplataforma para la gestión de pedidos,
cotizaciones y planificación de trabajos personalizados (manualidades, decoraciones y murales).

- Tecnología: Node.js + Express 5 + TypeScript (estricto) + PostgreSQL + Prisma
- Especificación: DERCAS v1.0 (Rosa Virginia Moreira Vidal, Sexto B)

## Requisitos

- Node.js 22 o superior (desarrollado con Node 26) y npm 11
- PostgreSQL 17 (servicio encendido) con las bases de datos `creafacil` y `creafacil_test`

## Instalación

```sh
npm install                 # también genera el cliente de Prisma (postinstall)
cp .env.example .env        # en Windows: copy .env.example .env
cp .env.test.example .env.test
# edita .env (DATABASE_URL, JWT_SECRET, ADMIN_*) y .env.test (DATABASE_URL_TEST)
npm run db:migrate          # aplica las migraciones en la BD de desarrollo
npm run db:seed             # crea la administradora y los datos base
npm run dev
```

La API queda en `http://localhost:3000/api/v1`.

## Base de datos (PostgreSQL + Prisma 7)

Se usa **Prisma 7.10.1** (fijado: `prisma`, `@prisma/client` y `@prisma/adapter-pg`; no actualizar a 8.x,
que es preliminar) con el _driver adapter_ `PrismaPg`.

| Archivo                         | Para qué sirve                                                          |
| ------------------------------- | ----------------------------------------------------------------------- |
| `prisma.config.ts`              | Configuración de Prisma 7: schema, migraciones, URL y comando del seed  |
| `prisma/schema.prisma`          | Modelo de datos (el datasource solo lleva `provider`)                   |
| `prisma/migrations/`            | Migraciones versionadas en Git                                          |
| `prisma/seed.ts`                | Punto de entrada del seed (`npm run db:seed`)                           |
| `prisma/seed-datos.ts`          | Datos base y función idempotente del seed (también la usan las pruebas) |
| `src/shared/database/prisma.ts` | Cliente Prisma único de la aplicación                                   |
| `src/generated/prisma/`         | Cliente generado. **No se versiona**: se genera con `prisma generate`   |

### 1. Crear las bases de datos

```sh
# Windows (PowerShell): $env:PGPASSWORD="tu-clave"
psql -U postgres -h localhost -c "CREATE DATABASE creafacil;"
psql -U postgres -h localhost -c "CREATE DATABASE creafacil_test;"
```

### 2. Migrar

```sh
npm run db:migrate                              # desarrollo: prisma migrate dev
npm run db:migrate -- --name descripcion-cambio # tras modificar schema.prisma
npm run db:deploy                               # producción/CI: prisma migrate deploy
npx prisma migrate status                       # debe decir "Database schema is up to date"
```

La migración inicial añade en SQL restricciones `CHECK` que Prisma no modela (importes no negativos,
entrega posterior al inicio y pedido con origen). Prisma no las borra en migraciones posteriores.

### 3. Generar el cliente

Decisión: el script `postinstall` ejecuta `prisma generate`, así que `npm install` y `npm ci`
(también en la CI) generan siempre el cliente; no necesita conexión a la base de datos.
Prisma 7 **no** lo regenera solo tras `migrate dev`: después de cambiar el schema ejecuta
`npm run prisma:generate`.

### 4. Seed

```sh
npm run db:seed   # = npx prisma db seed → tsx prisma/seed.ts
```

Es **idempotente** (upsert): puede ejecutarse varias veces sin duplicar nada. Crea:

- la administradora con `ADMIN_EMAIL`, `ADMIN_NOMBRE` y `ADMIN_PASSWORD` guardada como hash bcrypt
  (coste 12). Si ya existe, actualiza nombre, rol y estado, pero **no** cambia su contraseña;
- las categorías del DERCAS: _Manualidades con fomix_, _Decoraciones_ y _Murales_;
- materiales de ejemplo en dólares (fomix, pintura acrílica, silicona y cartulina); si ya existen no se tocan;
- una configuración de precios vigente (mano de obra 5,00 USD/h; factores 1,00 / 1,25 / 1,50), solo si no hay ninguna.

Para explorar los datos: `npm run db:studio` (Prisma Studio en el navegador) o
`psql -U postgres -h localhost -d creafacil -c "\dt"`.

## Modelo de datos (RNF-08)

Tablas en `snake_case` (`@@map`/`@map`); ids UUID; importes en `Decimal(12,2)` (nunca `Float`);
`createdAt`/`updatedAt` en todas las entidades principales.

| Modelo (tabla)                                                 | Contenido                                                                           | Requisitos               |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------ |
| `Usuario` (`usuarios`)                                         | nombre, email único, `passwordHash`, teléfono, `rol`, `activo`                      | RF-01, RF-02, RNF-01     |
| `Categoria` (`categorias`)                                     | nombre único, descripción, `activa`, `orden`                                        | RF-03, RF-22             |
| `Servicio` (`servicios`)                                       | categoría, descripción, dimensiones orientativas, observaciones, `activo`           | RF-03, RF-04, RF-05      |
| `ImagenServicio` (`imagenes_servicio`)                         | fotografías de referencia con su orden                                              | RF-04                    |
| `ServicioMaterial` (`servicios_materiales`)                    | materiales habituales del servicio                                                  | RF-04                    |
| `Material` (`materiales`)                                      | nombre único, unidad, `precioUnitario` (Decimal), `activo`                          | RF-08, RF-22             |
| `ConfiguracionPrecios` (`configuraciones_precios`)             | mano de obra por hora, factor BAJA/MEDIA/ALTA, vigencia                             | RF-08                    |
| `Cotizacion` (`cotizaciones`)                                  | dimensiones, cantidad, detalles, complejidad, valores copiados, `esEstimada`        | RF-06, 07, 09, 11, RN-01 |
| `DetalleCotizacionMaterial` (`detalles_cotizacion_materiales`) | cantidad y precio unitario **copiado** al calcular                                  | RF-06, RF-07             |
| `Solicitud` (`solicitudes`)                                    | descripción, fecha deseada, cotización opcional, estado                             | RF-10, RF-21, RF-19      |
| `ImagenSolicitud` (`imagenes_solicitud`)                       | imágenes de referencia del cliente                                                  | RF-10                    |
| `Pedido` (`pedidos`)                                           | origen único, `precioAcordado` copiado, fechas previstas, duración, estado          | RF-12, 13, 15-17, RN-02  |
| `HistorialEstadoPedido` (`historial_estados_pedido`)           | estado anterior y nuevo, usuario, comentario, fecha                                 | RF-13                    |
| `Notificacion` (`notificaciones`)                              | tipo, título, mensaje, `leida`, referencia                                          | RF-20                    |
| `DispositivoFcm` (`dispositivos_fcm`)                          | token FCM único y plataforma                                                        | RF-20, RNF-09            |
| `ConfiguracionPagos` (`configuracion_pagos`)                   | una sola fila: cuenta, porcentaje del anticipo, plazo, política, quién              | v1.1, RNF-01             |
| `Pago` (`pagos`)                                               | abono (o anticipo/saldo anteriores), método, monto, estado, referencia, comprobante | v1.1, RF-13, RF-23       |

Enums: `Rol` (CLIENTE, ADMIN), `NivelComplejidad` (BAJA, MEDIA, ALTA), `EstadoCotizacion` y
`EstadoSolicitud` (PENDIENTE, ENVIADA, ACEPTADA, RECHAZADA), `EstadoPedido` (PENDIENTE, EN_PROCESO,
LISTO, ENTREGADO, CANCELADO), `TipoNotificacion` (COTIZACION_DISPONIBLE, PEDIDO_ACEPTADO,
CAMBIO_ESTADO_PEDIDO, ENTREGA_PROXIMA) y `PlataformaDispositivo` (ANDROID, WEB, IOS). Pagos (v1.1):
`TipoCuentaBancaria` (AHORROS, CORRIENTE), `TipoPago` (ANTICIPO, SALDO), `MetodoPago` (TRANSFERENCIA, EFECTIVO) y
`EstadoPago` (PENDIENTE_REVISION, CONFIRMADO, RECHAZADO).

Decisiones clave:

- **RF-07 reproducible:** la cotización guarda qué configuración usó y copia la tarifa, el factor
  y el precio de cada material; recalcularla con esos datos da siempre el mismo valor.
- **RF-08 versionado:** un cambio de tarifa crea una `ConfiguracionPrecios` nueva y cierra la anterior
  (`vigenteHasta`); la vigente es la que tiene `vigenteHasta = null`. Solo afecta a cotizaciones nuevas.
- **RN-02:** `Pedido.precioAcordado` es una copia, no una relación con los precios de los materiales.
- **RF-05:** servicios, materiales, categorías y usuarios se desactivan; las relaciones usan
  `onDelete: Restrict` para no perder historial (las imágenes y detalles se borran en cascada).

## Variables de entorno

| Variable                             | Obligatoria      | Descripción                                                                                                         |
| ------------------------------------ | ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                           | No               | `development`, `test` o `production` (por defecto `development`)                                                    |
| `PORT`                               | No               | Puerto HTTP (por defecto `3000`)                                                                                    |
| `DATABASE_URL`                       | Sí               | Cadena de conexión de PostgreSQL                                                                                    |
| `JWT_SECRET`                         | Sí               | Secreto para firmar los tokens (32 caracteres o más)                                                                |
| `JWT_EXPIRES_IN`                     | No               | Duración del token: número + `s`/`m`/`h`/`d` (por defecto `8h`)                                                     |
| `CORS_ORIGIN`                        | No               | Orígenes permitidos, separados por comas                                                                            |
| `LOGIN_MAX_INTENTOS`                 | No               | Intentos fallidos de inicio de sesión por IP (por defecto `5`; `1000` con `NODE_ENV=test`)                          |
| `LOGIN_VENTANA_MINUTOS`              | No               | Ventana del límite de intentos en minutos, de 1 a 1440 (por defecto `15`)                                           |
| `COTIZACION_CALCULO_MAX`             | No               | Cálculos públicos de cotización por IP y ventana (por defecto `30`; `100000` con `NODE_ENV=test`; `0` = sin límite) |
| `COTIZACION_CALCULO_VENTANA_MINUTOS` | No               | Ventana del límite del cálculo en minutos, de 1 a 1440 (por defecto `1`)                                            |
| `UPLOADS_DIR`                        | No               | Carpeta de las fotos del catálogo (por defecto `uploads`, ignorada por Git)                                         |
| `PUBLIC_BASE_URL`                    | No               | Origen público de la API para las URL de las fotos (por defecto `http://localhost:<PORT>`)                          |
| `FOTO_MAX_MB`                        | No               | Tamaño máximo de una foto subida en MB, entero de 1 a 50 (por defecto `10`); más → 413                              |
| `ALMACENAMIENTO_FOTOS`               | No               | Dónde se guardan las fotos NUEVAS: `local` (por defecto) o `cloudinary`                                             |
| `CLOUDINARY_URL`                     | Con `cloudinary` | Credenciales de Cloudinary (**secreto**, solo en el `.env`)                                                         |
| `CLOUDINARY_CARPETA`                 | No               | Carpeta de Cloudinary (por defecto `creafacil/servicios`)                                                           |
| `CLOUDINARY_URL_FIRMADA_SEGUNDOS`    | No               | Caducidad de las URL firmadas de archivos privados, 30 a 3600 (por defecto `300`)                                   |
| `PRIVADOS_DIR`                       | No               | Carpeta local de archivos privados, nunca servida (por defecto `privados`, ignorada por Git)                        |
| `COMPROBANTE_LADO_MAXIMO`            | No               | Lado mayor de los comprobantes de pago guardados, 1280 a 4096 px (por defecto `2400`)                               |
| `COMPROBANTE_PESO_OBJETIVO_KB`       | No               | Peso objetivo de los comprobantes guardados, 300 a 3000 KB (por defecto `1000`)                                     |
| `SOLICITUD_MIN_DIAS`                 | No               | Días mínimos de antelación de la fecha deseada, 1 a 365 (por defecto `1` = desde mañana)                            |
| `SOLICITUD_MAX_IMAGENES`             | No               | Imágenes de referencia por solicitud, 1 a 10 (por defecto `5`)                                                      |
| `AGENDA_EXIGIR_ANTICIPO`             | No               | RN-06 (propuesta v1.1): `true` (por defecto) = sin anticipo confirmado el pedido es tentativo; `false` = solo RN-03 |
| `AGENDA_RANGO_MAX_DIAS`              | No               | Días máximos del rango de `GET /admin/agenda`, 7 a 366 (por defecto `93`)                                           |
| `AVISO_ENTREGA_DIAS`                 | No               | Avisos (RF-20): días de antelación del aviso de entrega próxima, 0 a 30 (por defecto `2`)                           |
| `ADMIN_EMAIL`                        | Seed             | Correo de la administradora inicial                                                                                 |
| `ADMIN_PASSWORD`                     | Seed             | Contraseña inicial (8 a 72 caracteres; se guarda como hash)                                                         |
| `ADMIN_NOMBRE`                       | No               | Nombre de la administradora (por defecto `Administradora`)                                                          |

Si falta una variable obligatoria o tiene un formato incorrecto, el servidor no arranca y muestra qué corregir.
Las variables `ADMIN_*` solo las exige el seed (`cargarEnvSeed`): el servidor no necesita la contraseña inicial.

Las pruebas de integración leen `DATABASE_URL_TEST` de `.env.test` (ignorado por Git; plantilla en
`.env.test.example`) o del entorno. Por seguridad, el nombre de esa base de datos debe terminar en `_test`.

## Comandos

| Comando                                             | Qué hace                                                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `npm run dev`                                       | Servidor en modo desarrollo con recarga automática                                            |
| `npm run build`                                     | Compila TypeScript en `dist/`                                                                 |
| `npm start`                                         | Ejecuta la versión compilada                                                                  |
| `npm run lint`                                      | Revisa el código con ESLint                                                                   |
| `npm run format`                                    | Formatea el código con Prettier                                                               |
| `npm run typecheck`                                 | Comprueba los tipos sin compilar                                                              |
| `npm test`                                          | Ejecuta todas las pruebas (Vitest + Supertest)                                                |
| `npm run test:unit`                                 | Solo las pruebas unitarias (sin base de datos)                                                |
| `npm run test:integracion`                          | Solo las de integración (contra `creafacil_test`)                                             |
| `npm run test:coverage`                             | Todas las pruebas con informe de cobertura                                                    |
| `npm run test:postman`                              | Colección de Postman con newman (servidor en 3000)                                            |
| `npm run prisma:generate`                           | Genera el cliente de Prisma                                                                   |
| `npm run db:migrate`                                | Crea/aplica migraciones en desarrollo                                                         |
| `npm run db:deploy`                                 | Aplica las migraciones pendientes (CI/producción)                                             |
| `npm run db:seed`                                   | Carga los datos base (idempotente)                                                            |
| `npm run db:limpiar-pruebas`                        | Borra los clientes de prueba de newman (ver «Pruebas»)                                        |
| `npm run db:studio`                                 | Abre Prisma Studio para ver los datos                                                         |
| `npm run avisos:entrega-proxima`                    | Crea los avisos de entrega próxima de todos los clientes (idempotente; ver «Avisos»)          |
| `npm run db:depurar-versiones-precios -- --simular` | Muestra las versiones de precios duplicadas que se borrarían (ver «Configuración de precios») |

## Endpoints

| Método | Ruta                                      | Autenticación      | Descripción                                                 |
| ------ | ----------------------------------------- | ------------------ | ----------------------------------------------------------- |
| GET    | `/api/v1`                                 | No                 | Nombre y versión de la API                                  |
| GET    | `/api/v1/health`                          | No                 | Estado de la API y de PostgreSQL                            |
| POST   | `/api/v1/auth/registro`                   | No                 | Registro de clientes (RF-01)                                |
| POST   | `/api/v1/auth/login`                      | No                 | Inicio de sesión (clientes y ADMIN)                         |
| GET    | `/api/v1/auth/perfil`                     | Bearer             | Datos de la persona autenticada (RF-01)                     |
| PATCH  | `/api/v1/auth/perfil`                     | Bearer             | Editar el propio nombre y teléfono (RF-01)                  |
| GET    | `/api/v1/admin/clientes`                  | Bearer + ADMIN     | Listado paginado de clientes (RF-02)                        |
| GET    | `/api/v1/admin/categorias`                | Bearer + ADMIN     | Categorías con recuento de servicios (RF-22)                |
| POST   | `/api/v1/admin/categorias`                | Bearer + ADMIN     | Crear una categoría (RF-22)                                 |
| GET    | `/api/v1/admin/categorias/:id`            | Bearer + ADMIN     | Una categoría (RF-22)                                       |
| PATCH  | `/api/v1/admin/categorias/:id`            | Bearer + ADMIN     | Editar, activar o desactivar (RF-22, RF-05)                 |
| GET    | `/api/v1/admin/materiales`                | Bearer + ADMIN     | Materiales paginados (RF-22, RF-08)                         |
| POST   | `/api/v1/admin/materiales`                | Bearer + ADMIN     | Crear un material con su precio (RF-08)                     |
| GET    | `/api/v1/admin/materiales/:id`            | Bearer + ADMIN     | Un material (RF-22)                                         |
| PATCH  | `/api/v1/admin/materiales/:id`            | Bearer + ADMIN     | Editar precio, unidad, activar o desactivar                 |
| GET    | `/api/v1/admin/servicios`                 | Bearer + ADMIN     | Servicios paginados con `cotizable` (RF-22)                 |
| POST   | `/api/v1/admin/servicios`                 | Bearer + ADMIN     | Crear un servicio con su receta (RF-08)                     |
| GET    | `/api/v1/admin/servicios/:id`             | Bearer + ADMIN     | Ficha con horas y cantidades (RF-04, RF-08)                 |
| PATCH  | `/api/v1/admin/servicios/:id`             | Bearer + ADMIN     | Editar, receta, activar o desactivar                        |
| GET    | `/api/v1/admin/configuracion-precios`     | Bearer + ADMIN     | Tarifa y factores vigentes e historial (RF-08)              |
| POST   | `/api/v1/admin/configuracion-precios`     | Bearer + ADMIN     | Nueva versión de la configuración (RF-08)                   |
| GET    | `/api/v1/catalogo`                        | No                 | Catálogo público por categorías (RF-03)                     |
| POST   | `/api/v1/cotizaciones/calcular`           | No (límite por IP) | Valor estimado sin guardar (RF-07)                          |
| POST   | `/api/v1/cotizaciones`                    | Bearer + CLIENTE   | Guardar una cotización PENDIENTE (RF-06, RF-09)             |
| GET    | `/api/v1/cotizaciones`                    | Bearer + CLIENTE   | Mis cotizaciones, paginadas (RN-05)                         |
| GET    | `/api/v1/cotizaciones/:id`                | Bearer + CLIENTE   | Una cotización mía (ajena → 404)                            |
| PATCH  | `/api/v1/cotizaciones/:id/aceptar`        | Bearer + CLIENTE   | Aceptar una ENVIADA (RF-11)                                 |
| PATCH  | `/api/v1/cotizaciones/:id/rechazar`       | Bearer + CLIENTE   | Rechazar una ENVIADA (RF-11)                                |
| GET    | `/api/v1/admin/cotizaciones`              | Bearer + ADMIN     | Cotizaciones con su estado, filtro `estado` (RF-09)         |
| GET    | `/api/v1/admin/cotizaciones/:id`          | Bearer + ADMIN     | Detalle con desglose completo (RF-07, RN-02)                |
| PATCH  | `/api/v1/admin/cotizaciones/:id/enviar`   | Bearer + ADMIN     | Enviar al cliente, con precio final opcional (RF-11, RN-01) |
| GET    | `/api/v1/catalogo/servicios/:id`          | No                 | Ficha pública de un servicio (RF-04)                        |
| POST   | `/api/v1/solicitudes`                     | Bearer + CLIENTE   | Enviar una solicitud con fecha deseada e imágenes (RF-10)   |
| GET    | `/api/v1/solicitudes`                     | Bearer + CLIENTE   | Mis solicitudes, paginadas (RF-14, RN-05)                   |
| GET    | `/api/v1/solicitudes/:id`                 | Bearer + CLIENTE   | Una solicitud mía con enlaces temporales (ajena → 404)      |
| GET    | `/api/v1/admin/solicitudes`               | Bearer + ADMIN     | Todas las solicitudes con su estado (RF-21)                 |
| GET    | `/api/v1/admin/solicitudes/:id`           | Bearer + ADMIN     | Detalle con cotización, desglose e imágenes (RF-21)         |
| PATCH  | `/api/v1/admin/solicitudes/:id/responder` | Bearer + ADMIN     | Responder con precio una solicitud sin cotización (RF-11)   |
| GET    | `/api/v1/archivos/solicitudes/:imagenId`  | Firma temporal     | Imagen privada en disco (enlace firmado que caduca)         |
| GET    | `/api/v1/pedidos/:id/pago`                | Bearer + CLIENTE   | Montos, estado de pagos y cuenta del negocio (v1.1, RN-05)  |
| POST   | `/api/v1/pedidos/:id/pagos`               | Bearer + CLIENTE   | Comprobante del anticipo por transferencia (v1.1)           |
| GET    | `/api/v1/admin/configuracion-pagos`       | Bearer + ADMIN     | Cuenta y parámetros del anticipo (v1.1); también PUT        |
| GET    | `/api/v1/admin/pagos`                     | Bearer + ADMIN     | Bandeja de pagos; confirmar / rechazar (v1.1)               |
| GET    | `/api/v1/archivos/comprobantes/:pagoId`   | Firma temporal     | Comprobante privado en disco (enlace firmado que caduca)    |
| GET    | `/api/v1/admin/agenda?desde&hasta`        | Bearer + ADMIN     | Trabajos confirmados y tentativos del rango (RF-15, RF-19)  |
| POST   | `/api/v1/admin/agenda/comprobar`          | Bearer + ADMIN     | Cruces de un rango de fechas, sin guardar (RF-17)           |
| GET    | `/api/v1/notificaciones`                  | Bearer + CLIENTE   | Mis avisos, paginados, con `noLeidas` (RF-20, RN-05)        |
| GET    | `/api/v1/notificaciones/contador`         | Bearer + CLIENTE   | Número de avisos sin leer (campana)                         |
| PATCH  | `/api/v1/notificaciones/:id/leida`        | Bearer + CLIENTE   | Marcar un aviso mío como leído (ajeno → 404)                |
| PATCH  | `/api/v1/notificaciones/leidas`           | Bearer + CLIENTE   | Marcar todos mis avisos como leídos                         |
| GET    | `/api/v1/admin/notificaciones`            | Bearer + ADMIN     | Pendientes: comprobantes por revisar y solicitudes          |

Lista completa de las rutas de pagos en la sección [Pagos](#pagos-borrador-dercas-v11-rf-12-rf-13-rf-23-rn-02-rn-05-rnf-01-rnf-04).

`GET /api/v1/health` comprueba la base de datos con `SELECT 1` (rutas → controlador → servicio →
repositorio). Si responde, devuelve **200**:

```json
{
  "estado": "ok",
  "servicio": "CreaFácil API",
  "version": "0.1.0",
  "entorno": "development",
  "baseDatos": "ok",
  "marcaTiempo": "2026-11-10T22:45:00.000Z",
  "tiempoActividadSegundos": 12
}
```

Si PostgreSQL no responde (o tarda más de 3 s), devuelve **503** con `"estado": "degradado"` y
`"baseDatos": "error"`. El motivo solo se registra en la consola del servidor; nunca se envía al cliente.

## Autenticación (RF-01, RF-02, RNF-01)

Sesiones con **JWT** firmados con HS256 (`JWT_SECRET`), emisor `creafacil-api` y audiencia
`creafacil-app`. El token dura **8 horas** (`JWT_EXPIRES_IN`) y **no hay refresh token**: al expirar,
la persona vuelve a iniciar sesión. El payload solo lleva `sub` (UUID del usuario) y `rol`.
Las contraseñas se guardan con bcrypt (coste 12) y nunca se devuelven ni se registran en los logs.

- El **registro público solo crea clientes** (`rol: "CLIENTE"`). Si el cuerpo incluye `rol`, se
  responde 400 (no se ignora en silencio). La **administradora** solo se crea con el seed
  (`ADMIN_EMAIL` / `ADMIN_PASSWORD` del `.env`) e inicia sesión con esas credenciales.
- No hay recuperación de contraseña en la v1.

### Cómo usar el token

Envía el token en la cabecera de cada petición protegida:

```
Authorization: Bearer <token>
```

### `POST /api/v1/auth/registro`

```json
{
  "nombre": "María Pérez",
  "email": "maria@example.com",
  "password": "Clave-Segura-2026",
  "telefono": "+593 99 123 4567"
}
```

| Campo      | Reglas                                                                                                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nombre`   | Obligatorio, de 2 a 120 caracteres (se quitan los espacios de los extremos)                                                                                                     |
| `email`    | Obligatorio, correo válido; se guarda sin espacios y en minúsculas                                                                                                              |
| `password` | Obligatoria, de 8 a 72 caracteres (y como máximo 72 bytes: es el límite de bcrypt)                                                                                              |
| `telefono` | Opcional: `+` opcional y de 7 a 15 dígitos; se admiten espacios, guiones y paréntesis, que se eliminan (`"+593 99 123 4567"` → `"+593991234567"`). `""` o `null` = sin teléfono |
| `rol`      | **No se admite**: cualquier valor devuelve 400                                                                                                                                  |

Respuesta **201** (la misma forma que el inicio de sesión):

```json
{
  "token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9…",
  "tipo": "Bearer",
  "expiraEn": "2026-11-14T11:28:09.000Z",
  "usuario": {
    "id": "8d7fdcbc-0e64-49df-895b-b89c21dca0f5",
    "nombre": "María Pérez",
    "email": "maria@example.com",
    "telefono": "+593991234567",
    "rol": "CLIENTE"
  }
}
```

`expiraEn` es la fecha y hora ISO 8601 (UTC) en que caduca el token. `usuario.id` es un UUID (texto).

### `POST /api/v1/auth/login`

```json
{ "email": "maria@example.com", "password": "Clave-Segura-2026" }
```

Respuesta **200** con `{ token, tipo, expiraEn, usuario }` (igual que el registro; para la
administradora, `usuario.rol` es `"ADMIN"`).

### `GET /api/v1/auth/perfil`

Requiere `Authorization: Bearer <token>`. Lee los datos de la base de datos con el id del token
(nunca con un id enviado por el cliente, RN-05). Respuesta **200**:

```json
{
  "usuario": {
    "id": "8d7fdcbc-0e64-49df-895b-b89c21dca0f5",
    "nombre": "María Pérez",
    "email": "maria@example.com",
    "telefono": "+593991234567",
    "rol": "CLIENTE"
  }
}
```

### Errores de autenticación

| Estado | `codigo`                 | Cuándo                                                                                            |
| ------ | ------------------------ | ------------------------------------------------------------------------------------------------- |
| 400    | `VALIDACION`             | Datos inválidos (con `detalles` por campo), incluido enviar `rol` en el registro                  |
| 401    | `CREDENCIALES_INVALIDAS` | «Correo o contraseña incorrectos.»: el MISMO mensaje si el correo no existe o la contraseña falla |
| 401    | `NO_AUTENTICADO`         | Falta el token (o la cuenta del token ya no existe o fue desactivada)                             |
| 401    | `TOKEN_INVALIDO`         | Token con firma incorrecta, alterado, de otro emisor/audiencia o mal formado                      |
| 401    | `TOKEN_EXPIRADO`         | El token caducó (pasaron las 8 h): hay que iniciar sesión de nuevo                                |
| 403    | `CUENTA_DESACTIVADA`     | La cuenta está desactivada (solo se indica si la contraseña es correcta)                          |
| 409    | `CONFLICTO`              | «Ya existe una cuenta con ese correo.» (registro)                                                 |
| 429    | `DEMASIADOS_INTENTOS`    | Se superó el límite de intentos de inicio de sesión (con cabecera `Retry-After`)                  |

Decisiones de seguridad:

- **No se revela qué cuentas existen** al iniciar sesión: correo inexistente y contraseña incorrecta
  devuelven el mismo cuerpo, y con un correo inexistente se compara igualmente contra un hash bcrypt
  ficticio para que la respuesta tarde lo mismo. En el registro sí se indica el correo duplicado
  (409): es inevitable para que la persona sepa que debe iniciar sesión.
- Una cuenta desactivada solo recibe 403 si la contraseña es correcta; con una contraseña incorrecta
  recibe el 401 genérico.

### Límite de intentos de inicio de sesión

`POST /auth/login` admite **5 intentos fallidos cada 15 minutos por IP** (configurable con
`LOGIN_MAX_INTENTOS` y `LOGIN_VENTANA_MINUTOS`). Solo cuentan los intentos fallidos: un inicio de
sesión correcto no consume intentos. Al superarlo, la API responde **429** con el código
`DEMASIADOS_INTENTOS`, el mensaje «Demasiados intentos de inicio de sesión. Inténtalo de nuevo en
N minutos.» y las cabeceras `Retry-After` (segundos) y `RateLimit`/`RateLimit-Policy`. Mientras dura
el bloqueo se rechazan todos los intentos de esa IP, también los correctos. El registro no está sujeto
a este límite.

- Los contadores se guardan **en memoria**: se reinician al reiniciar el servidor.
- Con `NODE_ENV=test` y sin `LOGIN_MAX_INTENTOS` explícito, el límite por defecto es 1000, para que las
  pruebas no se bloqueen; la CI fija `LOGIN_MAX_INTENTOS=1000`.
- **newman en local**: cada ejecución de la colección hace 1 inicio de sesión fallido a propósito. Con
  el límite por defecto puedes ejecutarla 5 veces seguidas en 15 minutos; para más, reinicia
  `npm run dev` o pon `LOGIN_MAX_INTENTOS=50` en tu `.env`.
- Si en producción la API queda detrás de un proxy inverso, habrá que configurar `trust proxy` para
  que se use la IP real del cliente.

## Permisos por rol (RF-02, RNF-03, RN-05)

Hay dos roles: `CLIENTE` y `ADMIN`. Los permisos se comprueban **siempre en el servidor** con el rol
del token firmado (no se puede falsificar: un token alterado da 401 `TOKEN_INVALIDO`).

| Situación                                           | Respuesta                                                          |
| --------------------------------------------------- | ------------------------------------------------------------------ |
| Ruta protegida sin token                            | **401** `NO_AUTENTICADO` «Debes iniciar sesión para continuar.»    |
| Cliente en una ruta de la administradora            | **403** `PROHIBIDO` «No tienes permiso para realizar esta acción.» |
| Cliente que pide un recurso de otra persona (RN-05) | **404** `NO_ENCONTRADO` (no se revela que el recurso existe)       |

### Patrón RN-05: «el cliente solo ve lo suyo»

El id de la persona sale **siempre del token**, nunca de la URL, del cuerpo ni de la query.
`src/shared/middlewares/usuario-actual.ts` ofrece dos piezas para las fases siguientes
(solicitudes, cotizaciones, pedidos, notificaciones):

```ts
// Controlador: el id del token (401 si la ruta no pasó por auth)
const usuarioId = idUsuarioActual(res);

// Repositorio: filtrar SIEMPRE por ese id
prisma.pedido.findMany({ where: { usuarioId } });

// Detalle por id: 404 si no existe o es de otra persona (mismo mensaje en ambos casos)
const pedido = exigirPropietario(await repositorio.buscar(id), usuarioId, 'El pedido no existe.');
```

`PATCH /auth/perfil` ya lo aplica: actualiza la persona del token y rechaza cualquier `id` en el cuerpo.

## Editar el perfil (RF-01, RN-05)

### `PATCH /api/v1/auth/perfil`

Requiere `Authorization: Bearer <token>` (clientes y administradora). Solo cambia **tu** perfil.

```json
{ "nombre": "María Pérez Vidal", "telefono": "+593 98 765 4321" }
```

| Campo      | Reglas                                                                                       |
| ---------- | -------------------------------------------------------------------------------------------- |
| `nombre`   | Opcional, de 2 a 120 caracteres (se quitan los espacios de los extremos)                     |
| `telefono` | Opcional, mismo formato que el registro. **`null` o `""` borran el teléfono**                |
| otro campo | **No se admite** (`email`, `rol`, `password`, `id`, `activo`…): 400 con un detalle por campo |

Debe llegar al menos uno de los dos campos. Respuesta **200** con la misma forma que `GET /auth/perfil`:

```json
{
  "usuario": {
    "id": "8d7fdcbc-0e64-49df-895b-b89c21dca0f5",
    "nombre": "María Pérez Vidal",
    "email": "maria@example.com",
    "telefono": "+593987654321",
    "rol": "CLIENTE"
  }
}
```

Ejemplo de **400** al intentar cambiar el rol (`{ "nombre": "María", "rol": "ADMIN" }`):

```json
{
  "error": {
    "codigo": "VALIDACION",
    "mensaje": "Los datos enviados no son válidos.",
    "detalles": [
      {
        "campo": "rol",
        "ubicacion": "body",
        "mensaje": "Este campo no se puede modificar: solo se pueden cambiar nombre y telefono"
      }
    ]
  }
}
```

| Estado | `codigo`                                               | Cuándo                                                                      |
| ------ | ------------------------------------------------------ | --------------------------------------------------------------------------- |
| 400    | `VALIDACION`                                           | Sin campos, nombre o teléfono inválidos, o un campo que no se puede cambiar |
| 401    | `NO_AUTENTICADO` / `TOKEN_INVALIDO` / `TOKEN_EXPIRADO` | Sin token, token no válido o caducado, o cuenta borrada o desactivada       |

El correo y la contraseña no se cambian en esta versión (sin recuperación de contraseña en la v1).

## Rutas de la administradora (RF-02, RNF-03)

Todas las rutas administrativas cuelgan de **`/api/v1/admin`**. El grupo, definido en
`src/modules/admin/admin.routes.ts`, aplica `auth` + `requireRole('ADMIN')` **una sola vez** a todo
`/admin`, antes de cualquier ruta. Por eso:

- Ninguna ruta administrativa puede quedar sin proteger por olvido.
- Incluso una ruta inexistente bajo `/admin` responde 401/403 a quien no es administradora.

**Cómo añadir una sección en las fases siguientes** (categorías, materiales, precios, pedidos…):
crea su router (sin repetir `auth` ni `requireRole`) y regístralo en `MODULOS_ADMIN`:

```ts
export const MODULOS_ADMIN: readonly ModuloAdmin[] = [
  { prefijo: '/clientes', crearRouter: ({ prisma }) => crearClientesAdminRouter(prisma) },
  { prefijo: '/categorias', crearRouter: ({ prisma }) => crearCategoriasAdminRouter(prisma) },
];
```

Nunca montes rutas administrativas fuera de este grupo. La prueba `tests/admin-rutas.test.ts`
recorre todas las rutas de `MODULOS_ADMIN` y comprueba que dan **401 sin token y 403 con un token de
cliente**; si un módulo anida otro router, la prueba falla y pide registrarlo como módulo propio.

### `GET /api/v1/admin/clientes`

Listado de las cuentas con rol `CLIENTE`, de la más reciente a la más antigua.

| Parámetro   | Reglas                                                                                   |
| ----------- | ---------------------------------------------------------------------------------------- |
| `pagina`    | Entero desde 1 (por defecto 1). Una página sin resultados devuelve `datos: []`           |
| `porPagina` | Entero de 1 a 100 (por defecto 20)                                                       |
| `q`         | Opcional: busca en el nombre o el correo sin distinguir mayúsculas (máx. 100 caracteres) |

Ejemplo: `GET /api/v1/admin/clientes?q=maria&pagina=1&porPagina=20` → **200**:

```json
{
  "datos": [
    {
      "id": "8d7fdcbc-0e64-49df-895b-b89c21dca0f5",
      "nombre": "María Pérez Vidal",
      "email": "maria@example.com",
      "telefono": "+593987654321",
      "activo": true,
      "creadoEn": "2026-11-13T15:20:00.000Z"
    }
  ],
  "paginacion": { "pagina": 1, "porPagina": 20, "total": 1, "totalPaginas": 1 }
}
```

Nunca devuelve contraseñas ni hashes. `{ datos, paginacion }` será la forma común de los listados
paginados de la API.

| Estado | `codigo`         | Cuándo                                                            |
| ------ | ---------------- | ----------------------------------------------------------------- |
| 400    | `VALIDACION`     | `pagina` o `porPagina` no válidos, `q` repetido o demasiado largo |
| 401    | `NO_AUTENTICADO` | Sin token (o token no válido o caducado)                          |
| 403    | `PROHIBIDO`      | El token es de un cliente                                         |

## Catálogo · Administración (RF-22, RF-08, RF-05, RF-03)

Gestión de **categorías** y **materiales** por la administradora (Fase 2 · 2.1). Todas las rutas van en el
grupo `/api/v1/admin` (registradas en `MODULOS_ADMIN`): exigen `Authorization: Bearer <token de la ADMIN>`;
sin token → 401 `NO_AUTENTICADO`; con token de cliente → 403 `PROHIBIDO`. Capas: rutas → controlador →
servicio → repositorio (`src/modules/categorias` y `src/modules/materiales`).

Decisiones:

- **Solo se desactiva, nunca se borra.** No hay `DELETE` (ni `PUT`): un `DELETE /admin/categorias/:id` o
  `/admin/materiales/:id` responde **404 `RUTA_NO_ENCONTRADA`**, como cualquier ruta inexistente. Así se
  conserva el historial de cotizaciones y pedidos. Se desactiva con `PATCH { "activa": false }` (categoría) o
  `PATCH { "activo": false }` (material).
- Una categoría desactivada **no desactiva sus servicios**: el catálogo público (subfase 2.3) los ocultará.
  Para que el panel pueda avisar, cada categoría trae `serviciosActivos` y `serviciosTotales`.
- **Nombre único** sin distinguir mayúsculas y tras recortar y reducir los espacios
  (`"  [x]  Murales "` → `"[x] Murales"`). Duplicado → **409 `CONFLICTO`** con un detalle en `nombre`.
- Cuerpos **estrictos**: un campo desconocido (`id`, `creadoEn`, `stock`…) → 400 con un detalle por campo.
  En `PATCH` se envía cualquier subconjunto de campos, pero al menos uno.
- Id que no es UUID → **400** (detalle `{ campo: "id", ubicacion: "params" }`); id inexistente → **404
  `NO_ENCONTRADO`** («La categoría no existe.» / «El material no existe.»).
- Fechas en ISO 8601 (UTC): `creadoEn`, `actualizadoEn`. Nunca se devuelven campos internos.

### Categorías: `/api/v1/admin/categorias`

| Método | Ruta   | Cuerpo / query                                                                                                       | Respuesta              |
| ------ | ------ | -------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| GET    | `/`    | `?activa=true\|false` y `?q=` (busca en el nombre) opcionales; sin paginación                                        | 200 `{ datos: [...] }` |
| GET    | `/:id` | —                                                                                                                    | 200 `{ categoria }`    |
| POST   | `/`    | `{ nombre (2–80), descripcion? (≤ 500, null o "" = sin descripción), orden? (0–9999, def. 0), activa? (def. true) }` | 201 `{ categoria }`    |
| PATCH  | `/:id` | Cualquier subconjunto de los campos de POST (al menos uno)                                                           | 200 `{ categoria }`    |

El listado se ordena por `orden` y después por `nombre`.

```http
POST /api/v1/admin/categorias
Authorization: Bearer <token de la ADMIN>
Content-Type: application/json

{ "nombre": "Cuadros decorativos", "descripcion": "Cuadros pintados a mano", "orden": 4 }
```

```json
{
  "categoria": {
    "id": "4bd892cb-f2a6-4c9b-84e6-3c3188a89208",
    "nombre": "Cuadros decorativos",
    "descripcion": "Cuadros pintados a mano",
    "activa": true,
    "orden": 4,
    "serviciosActivos": 0,
    "serviciosTotales": 0,
    "creadoEn": "2026-11-19T03:31:37.126Z",
    "actualizadoEn": "2026-11-19T03:31:37.126Z"
  }
}
```

### Materiales: `/api/v1/admin/materiales`

| Método | Ruta   | Cuerpo / query                                                                                | Respuesta                   |
| ------ | ------ | --------------------------------------------------------------------------------------------- | --------------------------- |
| GET    | `/`    | `?pagina` (def. 1), `?porPagina` (1–100, def. 20), `?q=` (nombre), `?activo=true\|false`      | 200 `{ datos, paginacion }` |
| GET    | `/:id` | —                                                                                             | 200 `{ material }`          |
| POST   | `/`    | `{ nombre (2–80), unidad (1–30), precioUnitario, descripcion? (≤ 500), activo? (def. true) }` | 201 `{ material }`          |
| PATCH  | `/:id` | Cualquier subconjunto de los campos de POST (al menos uno)                                    | 200 `{ material }`          |

El listado se ordena por nombre. `unidad` es la unidad de medida o de compra: «plancha», «litro»,
«unidad», «m²»…

```http
POST /api/v1/admin/materiales
Authorization: Bearer <token de la ADMIN>
Content-Type: application/json

{ "nombre": "Fomix escarchado", "unidad": "plancha", "precioUnitario": 1.25 }
```

```json
{
  "material": {
    "id": "36210a4b-0b4b-4da6-938a-dbc7c878d031",
    "nombre": "Fomix escarchado",
    "descripcion": null,
    "unidad": "plancha",
    "precioUnitario": "1.25",
    "activo": true,
    "creadoEn": "2026-11-19T03:31:37.160Z",
    "actualizadoEn": "2026-11-19T03:31:37.160Z"
  }
}
```

### Formato del precio (`precioUnitario`) — importante para las apps

- **Se devuelve SIEMPRE como texto con 2 decimales**: `"0.75"`, `"12.50"`. Las apps deben tratarlo como
  importe exacto (en Dart, guardarlo como `String` o en céntimos; no hacer cuentas con `double`).
- **Se acepta** como número JSON (`0.75`) o como texto (`"0.75"`): mayor que 0, como máximo **2
  decimales**, con **punto** decimal y hasta **99999.99**. Se normaliza: `2.5` → `"2.50"`, `"7"` → `"7.00"`.
- **Nunca se redondea en silencio**: `1.234`, `"0,75"`, `0`, `-1`, `100000` o `0.1 + 0.2` calculado en
  JavaScript (que vale `0.30000000000000004`) → 400 `VALIDACION` en `precioUnitario`.
- Por qué: en la BD es `Decimal(12, 2)` (RF-07 exige cotizaciones exactas y reproducibles). Un número JSON
  se lee como `double` en JavaScript y en Dart; como texto no se pierde precisión. El servidor valida y
  normaliza el precio **como texto** y Prisma lo guarda en `Decimal` sin pasar por `float`.
- **RF-08 / RN-02:** cambiar el precio de un material solo afecta a las cotizaciones **nuevas**. Las
  cotizaciones ya guardadas tienen su propia copia del precio (`DetalleCotizacionMaterial.precioUnitario`) y
  los pedidos su `precioAcordado`; editar un material no los toca (hay una prueba de integración que lo
  comprueba).

### Errores del catálogo

| Estado | `codigo`             | Cuándo                                                                              |
| ------ | -------------------- | ----------------------------------------------------------------------------------- |
| 400    | `VALIDACION`         | Campos inválidos o desconocidos, PATCH vacío, id no UUID, query no válida           |
| 401    | `NO_AUTENTICADO`     | Sin token (o token no válido o caducado)                                            |
| 403    | `PROHIBIDO`          | El token es de un cliente                                                           |
| 404    | `NO_ENCONTRADO`      | «La categoría no existe.» / «El material no existe.»                                |
| 404    | `RUTA_NO_ENCONTRADA` | `DELETE` o `PUT` (no existen: solo se desactiva)                                    |
| 409    | `CONFLICTO`          | «Ya existe una categoría con ese nombre.» / «Ya existe un material con ese nombre.» |

## Catálogo · Servicios y fotos (RF-22, RF-04, RF-05)

Todo bajo `/api/v1/admin/servicios`, protegido por el grupo `/admin` (Bearer de ADMIN; 401
`NO_AUTENTICADO` sin token y 403 `PROHIBIDO` a un cliente, ANTES de leer ningún archivo).
**No hay DELETE de servicios** (RF-05: solo se desactivan con `PATCH { "activo": false }`); el único
DELETE es el de una foto.

| Método y ruta                                 | Cuerpo                                                            | Respuesta                              |
| --------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------- |
| `GET /admin/servicios`                        | query `pagina`, `porPagina` (1–100), `q`, `categoriaId`, `activo` | 200 `{ datos: [resumen], paginacion }` |
| `GET /admin/servicios/:id`                    | —                                                                 | 200 `{ servicio }` (ficha) · 404       |
| `POST /admin/servicios`                       | ver abajo                                                         | 201 `{ servicio }` · 400 · 409         |
| `PATCH /admin/servicios/:id`                  | cualquier subconjunto (≥ 1 campo)                                 | 200 `{ servicio }` · 400 · 404 · 409   |
| `POST /admin/servicios/:id/fotos`             | `multipart/form-data`, campo **`foto`**                           | 201 `{ foto }` · 400 · 404 · 409 · 413 |
| `PATCH /admin/servicios/:id/fotos/orden`      | `{ "fotoIds": [uuid, …] }` (todas)                                | 200 `{ fotos }` · 400 · 404            |
| `DELETE /admin/servicios/:id/fotos/:fotoId`   | —                                                                 | 200 `{ fotos }` (las que quedan) · 404 |
| `GET /uploads/<archivo>` (fuera de `/api/v1`) | — (**sin token**: el catálogo es público)                         | 200 imagen · 404                       |

Cuerpo de `POST` (los mismos campos, opcionales, en `PATCH`; cuerpos estrictos):

```json
{
  "categoriaId": "uuid de una categoría existente (puede estar desactivada)",
  "nombre": "Mural infantil (2–120, único DENTRO de su categoría)",
  "descripcion": "≤ 2000, opcional; null o \"\" la borran",
  "dimensionesOrientativas": "≤ 200, opcional",
  "observaciones": "≤ 1000, opcional",
  "precioBaseReferencial": 120.5,
  "horasManoObraReferencia": 2.5,
  "materiales": [{ "materialId": "uuid", "cantidadReferencial": 3 }],
  "activo": true
}
```

(`materialIds: ["uuid", …]` sigue funcionando en lugar de `materiales`; ver «Receta del servicio».)

- **Resumen** (listado): `id`, `nombre`, `categoria { id, nombre, activa }`, `activo`,
  `precioBaseReferencial`, `portadaUrl` (foto con orden 0 o `null`), `numeroFotos`, **`cotizable`**,
  `creadoEn`, `actualizadoEn`.
- **Ficha**: el resumen + `descripcion`, `dimensionesOrientativas`, `observaciones`,
  **`horasManoObraReferencia`**, `materiales [{ id, nombre, unidad, activo, cantidadReferencial }]` (por nombre)
  y `fotos [{ id, url, orden }]` (por orden).
- `precioBaseReferencial`: opcional, **mismo formato que `precioUnitario`** (texto con 2 decimales,
  `"120.50"`; `null` lo quita). Es solo orientativo («Desde $X», RN-01).
- `materialIds` **reemplaza** la lista de materiales habituales (`[]` la vacía). Deben existir (400 en
  `materialIds`); los que se **añaden** deben estar activos, pero los que el servicio ya tenía se pueden
  conservar aunque se hayan desactivado después.
- Nombre duplicado en la misma categoría (sin distinguir mayúsculas) → 409 «Ya existe un servicio con ese
  nombre en esta categoría.». El mismo nombre en otra categoría sí se permite. Categoría inexistente → 400
  en `categoriaId` «La categoría no existe.».
- Desactivar una **categoría** no desactiva sus servicios: el catálogo público (2.3) los ocultará.

### Receta del servicio (RF-08, base de RF-07)

La receta es lo que la cotización (Fase 3 · 3.2) usará para calcular el valor estimado:

```text
materiales = Σ (cantidadReferencial × cantidad) × precioUnitario
manoObra   = horasManoObraReferencia × cantidad × tarifa por hora
valor      = (materiales + manoObra) × factor de complejidad   (redondeo a 2 decimales)
```

| Campo (POST y PATCH)                                | Validación                                                                      | `null`             |
| --------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------ |
| `horasManoObraReferencia`                           | número o texto, > 0, ≤ **999.99**, 2 decimales como máximo, punto decimal       | borra las horas    |
| `materiales: [{ materialId, cantidadReferencial }]` | `materialId` UUID sin repetir (≤ 50); cantidad > 0, ≤ **99999.99**, 2 decimales | cantidad sin fijar |

Se validan como **texto**, nunca con float (`0.1 + 0.2` de JavaScript es un 400), y se devuelven como texto con
2 decimales (`"2.50"`, `"3.00"`). Los errores señalan el campo exacto: `horasManoObraReferencia`,
`materiales.0.cantidadReferencial`, `materiales.1.materialId`…

**Convivencia de `materialIds` y `materiales`:**

- `materiales` **reemplaza** la lista de materiales **y sus cantidades** (`[]` la vacía).
- `materialIds` (contrato de la 2.2) sigue funcionando: reemplaza la lista, pero los materiales que siguen
  **conservan su cantidad** y los nuevos entran sin cantidad. Sirve a quien no conoce la receta.
- Los dos a la vez → **400 `VALIDACION`** con el detalle en `materiales`.
- En los dos casos los materiales deben existir y los que se **añaden** deben estar activos (400 en el campo
  que llegó, `materialIds` o `materiales`).

Ejemplo (`PATCH /api/v1/admin/servicios/:id` para poner la receta a la piñata):

```json
{
  "horasManoObraReferencia": "2.5",
  "materiales": [
    { "materialId": "uuid-del-fomix", "cantidadReferencial": "3" },
    { "materialId": "uuid-del-papel-seda", "cantidadReferencial": "10" },
    { "materialId": "uuid-de-la-silicona", "cantidadReferencial": "0.5" }
  ]
}
```

**Regla de `cotizable`** (campo calculado, no se guarda; `src/modules/servicios/receta.ts`):

> `cotizable = true` si el servicio tiene `horasManoObraReferencia` **> 0** y **al menos un material ACTIVO con
> `cantidadReferencial` > 0**. Si no, `false`.

Aparece en el resumen y en la ficha de administración, y en el catálogo público (solo el booleano). Todo
servicio sin receta (sin horas, sin cantidades o con sus materiales desactivados) tiene `cotizable: false` y la
app muestra **«Se cotiza por WhatsApp»**. No depende de `activo`: un servicio desactivado puede tener la receta
completa.

### Fotos: cómo se guardan

- **Interfaz intercambiable** `AlmacenamientoArchivos` (`src/shared/almacenamiento/almacenamiento.ts`):
  `guardar({ clave, contenido, tipoMime, visibilidad? })` → `{ clave, url }` (la `clave` devuelta es la que se
  guarda en la BD), `eliminar(clave)` (idempotente), `urlPublica(clave)` (`null` si es privado),
  `accesoPrivado(clave)` y, opcional, `manejadorPublico` (solo si la propia API sirve los archivos). Se inyecta
  en `crearApp(env, { prisma, almacenamiento })`; por defecto se elige con `ALMACENAMIENTO_FOTOS` (ver
  «Almacenamiento de fotos (local o Cloudinary)»).
- **URL absolutas**: cada foto se devuelve como `url` ABSOLUTA, `${PUBLIC_BASE_URL}/uploads/<archivo>`, que
  las apps usan tal cual en `Image.network`. Se calcula al responder a partir de la clave guardada (columna
  `clave`), así que cambiar `PUBLIC_BASE_URL` o de proveedor no deja URL antiguas. En el emulador de Android,
  `localhost` es el propio emulador: la app debe sustituirlo por `10.0.2.2` o arrancar la API con
  `PUBLIC_BASE_URL=http://10.0.2.2:3000`.
- En la BD (`imagenes_servicio`) se guarda `clave`, `tipo_mime`, `tamano_bytes` y `orden`
  (migración `20261119120000_fotos_servicio_almacenamiento`, que además hace opcional `descripcion`).

### Límites y seguridad de las fotos

- **Máximo 10 MB** por foto (`FOTO_MAX_MB`; multer en memoria con límite → 413 `ARCHIVO_DEMASIADO_GRANDE`,
  «La foto supera el máximo de 10 MB.») y **8 fotos por
  servicio** (409). La comprobación definitiva se hace en una transacción que bloquea la fila del servicio
  (`SELECT … FOR UPDATE`): dos subidas simultáneas no pueden superar el máximo.
- **Tipo por el contenido real** (firma o «magic bytes»): JPEG `FF D8 FF`, PNG `89 50 4E 47 0D 0A 1A 0A`,
  WebP `RIFF….WEBP`. La extensión y el Content-Type del cliente se ignoran. Si no coincide → **400
  `VALIDACION`** en el campo `foto` (se usa 400 y no 415 para que las apps lo traten como un error del
  formulario, igual que el resto de validaciones).
- **Nombre aleatorio** `<uuid v4>.<extensión del formato final>`; el nombre original nunca se usa. Toda clave
  se valida con una expresión estricta y la ruta se comprueba dentro de la carpeta: sin path traversal.
- Solo se admite un archivo en el campo `foto` y ningún otro campo (400). Un formulario mal formado → 400
  `SOLICITUD_INVALIDA`.
- `GET /uploads/<archivo>`: sin listado de directorios (solo nombres con el formato de las claves; lo demás
  es 404 JSON), `Content-Type` correcto, `X-Content-Type-Options: nosniff`,
  `Cache-Control: public, max-age=86400` y `Cross-Origin-Resource-Policy: cross-origin` **solo** en esta
  ruta (helmet pone `same-origin` en toda la API, lo que impediría a las apps Flutter web en
  `localhost:5000/5001` mostrar las fotos). CORS ya lo da el middleware `cors` con `CORS_ORIGIN`.
- Al borrar una foto, dentro de **una transacción** se borra el registro, se renumeran las demás 0..n-1 (la 0 es
  la portada) y, **antes de confirmar**, se borra el archivo. Si Cloudinary falla → **502**
  `ALMACENAMIENTO_NO_DISPONIBLE`, la transacción se revierte y la foto queda intacta (se puede reintentar). Si
  falla el borrado de un archivo del disco, se registra un aviso y la petición termina bien.
- `uploads/` está en `.gitignore`: ningún archivo subido entra en Git.

### Procesamiento de fotos (Fase 2 · 2.8b; RF-04, RNF-02)

Cada foto se procesa con [sharp](https://sharp.pixelplumbing.com/) en `src/shared/imagenes/procesar-imagen.ts`,
**después** de validar la firma y **antes** de `AlmacenamientoArchivos.guardar()` (la interfaz intercambiable no
cambia: recibe el resultado ya procesado).

| Paso              | Detalle                                                                                             |
| ----------------- | --------------------------------------------------------------------------------------------------- |
| Recepción         | Hasta `FOTO_MAX_MB` (10 MB) → si no, **413** `ARCHIVO_DEMASIADO_GRANDE`                             |
| Firma             | JPEG, PNG o WebP por su contenido → si no, **400** `VALIDACION`                                     |
| Lectura           | sharp debe poder leerla; dañada o incompleta → **400** «No se pudo leer la imagen…»                 |
| Límite de píxeles | Máximo **50 MP** (8192×6144; cubre las cámaras de 48/50 MP) → si no, **400** «…demasiados píxeles…» |
| Orientación       | `.rotate()` aplica la orientación EXIF: las fotos del teléfono no salen giradas                     |
| Tamaño            | Lado más largo **≤ 1280 px** (`fit: 'inside'`, `withoutEnlargement`: las pequeñas no se agrandan)   |
| Compresión        | **≤ ~500 KB**: calidad 82 y bajando de 8 en 8 hasta 50; si no basta, −15 % de dimensiones           |
| Formato           | **JPEG** si no tiene transparencia real; **WebP** si la tiene (JPEG no admite transparencia)        |

- **Privacidad:** el archivo final **no tiene EXIF, GPS, XMP, IPTC ni perfil ICC** (se decodifica a píxeles y se
  vuelve a codificar; no se usa `withMetadata()` ni `keepExif()`). Las pruebas lo comprueban
  (`sharp(...).metadata().exif === undefined`).
- En `imagenes_servicio` se guardan el `tipo_mime` y el `tamano_bytes` **reales del resultado**, y la clave lleva su
  extensión (`.jpg` o `.webp`). **Sin cambios en la base de datos.**
- Ejemplo real: JPEG de teléfono 4000×3000 con EXIF y GPS de 5,9 MB → JPEG 1280×960 de ~430 KB sin EXIF.
- sharp es asíncrono (hilos de libuv): no bloquea el servidor. Una foto de 12 MP tarda ~1 s.
- **Las fotos subidas antes de este cambio NO se reprocesan**: siguen igual en `uploads/`.
- Compatibilidad: sharp 0.35 trae binarios precompilados (`@img/sharp-win32-x64`, `@img/sharp-linux-x64`…), sin
  `postinstall`: npm 11 no pide aprobar scripts y la CI (ubuntu, `npm ci`) los instala desde `package-lock.json`.
- Para las apps: «Hasta 10 MB; la foto se ajustará automáticamente».

### Almacenamiento de fotos (local o Cloudinary) (Fase 2 · 2.9; RNF-02, RNF-04, RF-04)

Las fotos **nuevas** se guardan donde diga `ALMACENAMIENTO_FOTOS`:

| Valor             | Dónde                                    | URL que reciben las apps                             |
| ----------------- | ---------------------------------------- | ---------------------------------------------------- |
| `local` (defecto) | Disco del servidor (`UPLOADS_DIR`)       | `${PUBLIC_BASE_URL}/uploads/<uuid>.jpg`              |
| `cloudinary`      | Cloudinary, carpeta `CLOUDINARY_CARPETA` | `https://res.cloudinary.com/<cuenta>/image/upload/…` |

Variables (en `.env`; los **nombres** están en `.env.example`, nunca los valores reales):

```dotenv
ALMACENAMIENTO_FOTOS=cloudinary
CLOUDINARY_URL=            # cloudinary://<api_key>:<api_secret>@<cloud_name>  (SECRETO)
CLOUDINARY_CARPETA=creafacil/servicios
CLOUDINARY_URL_FIRMADA_SEGUNDOS=300
PRIVADOS_DIR=privados
```

**Cómo obtener `CLOUDINARY_URL`:** crea una cuenta gratuita en <https://cloudinary.com/>, entra al panel
(**Dashboard** o **Settings → API Keys**) y copia el valor **API environment variable**, que empieza por
`cloudinary://`. Pégalo en tu `.env` como `CLOUDINARY_URL=cloudinary://…`. El `.env` **nunca** se sube
(está en `.gitignore`); no pegues la clave en issues, PR ni capturas.

- Con `ALMACENAMIENTO_FOTOS=cloudinary` y sin `CLOUDINARY_URL`, el servidor **no arranca** y explica qué falta
  (los mensajes nunca muestran el valor de la clave). Si el formato no es `cloudinary://…@…`, tampoco.
- A Cloudinary se sube la foto **ya procesada** (≤ 1280 px, ~500 KB, sin EXIF/GPS), con `public_id`
  `<CLOUDINARY_CARPETA>/<uuid>`, `type: 'upload'` y **sin transformaciones** (no se reintroducen metadatos).
- **Convivencia sin migración de la base de datos:** la columna `clave` de las fotos de Cloudinary lleva el
  prefijo `cloudinary:` (`cloudinary:creafacil/servicios/<uuid>.jpg`); las fotos locales conservan su clave
  (`<uuid>.jpg`). La URL y el borrado de cada foto se resuelven según su prefijo, así que **las fotos antiguas
  siguen en `uploads/` y se siguen viendo** aunque se active Cloudinary, y `/uploads` se sigue sirviendo.
  Si se vuelve a `local` con `CLOUDINARY_URL` en el `.env`, las fotos de Cloudinary siguen funcionando; sin
  ella se muestran con la URL guardada al subirlas, pero no se pueden borrar (503).
- **Errores:** si Cloudinary falla al subir → **502** `ALMACENAMIENTO_NO_DISPONIBLE` «No se pudo guardar la foto
  en Cloudinary…» y no se crea ningún registro. Al borrar, ver «Límites y seguridad de las fotos» (502 y la
  foto queda intacta). Los avisos del servidor tachan la clave secreta y la de API.
- **Migración de las fotos antiguas:** NO se hace en esta subfase. Será un paso aparte (2.9b), con un script que
  primero se ejecutará con `--simular`, después de probar Cloudinary con fotos nuevas.
- **Archivos privados** (preparación para los comprobantes de la Fase 4; aún sin endpoints):
  `guardar({ …, visibilidad: 'privada' })`. En Cloudinary se suben con `type: 'authenticated'` (sin URL pública)
  y `accesoPrivado(clave)` devuelve una **URL firmada que caduca** a los `CLOUDINARY_URL_FIRMADA_SEGUNDOS`
  (5 minutos por defecto; la URL incluye la `api_key`, que es un identificador, nunca el `api_secret`). En local
  se guardan en `PRIVADOS_DIR` (fuera de `UPLOADS_DIR`, nunca servida por `/uploads`) con la clave
  `privado:<uuid>.<ext>`, y `accesoPrivado` devuelve el contenido para que el futuro endpoint lo envíe tras
  comprobar los permisos (RN-05).
- La limpieza de newman (`npm run db:limpiar-pruebas`) borra las fotos de prueba del proveedor que corresponda.
- Las pruebas y la CI **nunca** llaman a Cloudinary: el SDK está simulado y no hacen falta credenciales.
- SDK oficial `cloudinary` 2.11.0 (fijado; sin `postinstall`, funciona en Windows y en la CI).

## Catálogo público (RF-03, RF-04, RF-05, RN-01)

Lo que ve cualquier persona en la app al pulsar «Explorar el catálogo». **No exige sesión** y no está
bajo `/admin`. Si llega un token, se ignora: la respuesta es la misma para todos. Módulo
`src/modules/catalogo/` (rutas → controlador → servicio → repositorio).

### Regla de visibilidad

- Un servicio se muestra solo si **está activo y su categoría está activa**. Una categoría desactivada
  oculta sus servicios **sin desactivarlos** (al reactivarla vuelven a aparecer).
- Una categoría aparece solo si está activa y tiene al menos un servicio visible (que además cumpla `?q=`).
- Orden: categorías por `orden` y nombre; servicios por nombre; fotos por su orden (la primera es la portada).

### `GET /api/v1/catalogo?q=&categoriaId=`

- `q` (opcional, ≤ 100 caracteres): busca en el **nombre del servicio**, sin distinguir mayúsculas.
  `%` y `_` se buscan como texto literal.
- `categoriaId` (opcional, UUID): solo esa categoría. Si está desactivada, no existe o no tiene servicios
  visibles, la respuesta es `{ "categorias": [] }` (no es un error).
- 400 `VALIDACION` (ubicación `query`) si `categoriaId` no es un UUID o `q` es demasiado largo.

```json
{
  "categorias": [
    {
      "id": "09ec41c6-8d03-4175-80c5-18da7848e28e",
      "nombre": "Murales",
      "descripcion": "Murales decorativos para interiores.",
      "servicios": [
        {
          "id": "43942354-d6d5-4e98-9f19-62a6a38cfa4e",
          "nombre": "Mural infantil",
          "portadaUrl": "http://localhost:3000/uploads/3495016b-064a-423e-b454-5bbfa1f776b5.png",
          "precioReferencial": { "desde": "120.50", "esReferencial": true },
          "cotizable": true
        },
        {
          "id": "…",
          "nombre": "Mural abstracto",
          "portadaUrl": null,
          "precioReferencial": null,
          "cotizable": false
        }
      ]
    }
  ]
}
```

### `GET /api/v1/catalogo/servicios/:id`

```json
{
  "servicio": {
    "id": "43942354-d6d5-4e98-9f19-62a6a38cfa4e",
    "nombre": "Mural infantil",
    "categoria": { "id": "09ec41c6-8d03-4175-80c5-18da7848e28e", "nombre": "Murales" },
    "descripcion": "Mural para habitaciones infantiles",
    "dimensionesOrientativas": "Pared de hasta 3 m",
    "observaciones": "Incluye boceto previo",
    "materialesHabituales": ["Pintura acrílica"],
    "materialesCotizables": [
      { "id": "5067fd61-cf8c-4e42-a1e7-64bf7d964680", "nombre": "Pintura acrílica" }
    ],
    "fotos": [{ "url": "http://localhost:3000/uploads/3495016b-064a-423e-b454-5bbfa1f776b5.png" }],
    "precioReferencial": { "desde": "120.50", "esReferencial": true },
    "cotizable": true
  }
}
```

- **`cotizable`** (Fase 3): `true` → la app ofrece «Pedir cotización»; `false` → la app muestra **«Se cotiza
  por WhatsApp»**. Regla en «Receta del servicio». Las horas y las cantidades de la receta no se publican.
- **`materialesCotizables`** (Fase 3 · 3.4a, RF-06): `[{ id, nombre }]` con **solo** los materiales de la
  receta (activos y con cantidad referencial > 0), ordenados por nombre. Son los que el cliente puede elegir
  al cotizar: sus `id` son exactamente los que aceptan `POST /cotizaciones/calcular` y `POST /cotizaciones` en
  `materialIds`. Sin cantidades, unidades ni precios (el cliente no ve el desglose, RN-01/RF-07). Si
  `cotizable` es `false`, es `[]`. `materialesHabituales` (nombres de todos los materiales activos, tengan o
  no cantidad) **no cambia**.

- 400 `VALIDACION` si el id no es un UUID (detalle `{ campo: "id", ubicacion: "params" }`).
- 404 `NO_ENCONTRADO` **«El servicio no existe o no está disponible.»** si el servicio no existe, está
  desactivado o su categoría está desactivada. Es el **mismo cuerpo** en los tres casos, para no revelar
  si el servicio existe (RF-05).
- `descripcion`, `dimensionesOrientativas` y `observaciones` pueden ser `null`; `fotos`,
  `materialesHabituales` y `materialesCotizables` pueden ser `[]`.

### Precio referencial (RN-01), para las apps

`precioReferencial` es `null` si la administradora no ha puesto precio base, o
`{ "desde": "120.50", "esReferencial": true }`. `desde` es **texto con 2 decimales** (no un número
decimal: trátalo como texto o en céntimos). La app lo muestra como **«Desde $120.50 (referencial)»**.
Nunca es un precio final: el precio lo confirma la administradora en la cotización.

### Lista blanca de campos

Las respuestas se construyen campo a campo con DTO públicos (`catalogo.service.ts`), nunca copiando el
objeto de la base de datos. Solo se exponen estos campos:

| Campo                                                               | Por qué se expone                                                               |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `categorias[].id`                                                   | Para filtrar con `?categoriaId=` y agrupar en la app                            |
| `categorias[].nombre`, `descripcion`                                | Encabezado de cada grupo del catálogo (RF-03)                                   |
| `servicios[].id` / `servicio.id`                                    | Para abrir la ficha (`/catalogo/servicios/:id`) y, después, pedir la cotización |
| `nombre`, `descripcion`, `dimensionesOrientativas`, `observaciones` | Datos registrados del servicio (RF-04)                                          |
| `servicio.categoria { id, nombre }`                                 | Mostrar la categoría y volver a ella desde la ficha                             |
| `portadaUrl` / `fotos[].url`                                        | Mostrar las imágenes (URL absoluta; la portada es la primera foto)              |
| `materialesHabituales` (solo nombres de materiales **activos**)     | Informar de los materiales (RF-04) sin su configuración de costes               |
| `precioReferencial { desde, esReferencial }`                        | «Desde $X (referencial)» (RN-01)                                                |
| `cotizable` (booleano)                                              | «Pedir cotización» o «Se cotiza por WhatsApp» (Fase 3)                          |
| `materialesCotizables[] { id, nombre }` (solo de la receta)         | Elegir materiales al cotizar (`materialIds`, RF-06)                             |

**No se exponen nunca:** `activo`/`activa`, `orden`, recuentos de servicios o fotos, fechas, `horasManoObraReferencia`,
cantidades de referencia, unidades y **precios de los materiales** (el único id de material publicado es el de
`materialesCotizables`) (son configuración interna de la cotización,
RF-08), ni de las fotos su `id`, `clave`, `tipoMime`, `tamanoBytes` u `orden`. Las pruebas de lista blanca recorren
el JSON entero y fallan si aparece cualquier otra clave.

### Caché y CORS

Las respuestas 200 llevan `Cache-Control: public, max-age=60` (son iguales para todos); los errores no se
cachean. CORS es el general de la API (`CORS_ORIGIN`), y las fotos se sirven sin token desde `/uploads`.

## Configuración de precios (RF-08)

La administradora configura la **tarifa de mano de obra por hora** y el **factor de complejidad** de cada nivel
(BAJA, MEDIA y ALTA). Los precios de los materiales se configuran en `/admin/materiales`. Módulo
`src/modules/configuracion-precios/` (rutas → controlador → servicio → repositorio), dentro de `MODULOS_ADMIN`
(Bearer de ADMIN; 401 sin token y 403 a un cliente).

**Por versiones.** RF-08 dice «Un cambio en los parámetros se refleja en las cotizaciones nuevas». Por eso
**ninguna versión se edita ni se borra**: cada cambio crea una versión nueva y cierra la anterior
(`vigenteHasta`). La vigente es la única con `vigenteHasta = null`. Las cotizaciones guardadas apuntan a su versión
y copian sus valores, así que un cambio nunca las altera (RN-02). No hay `PATCH`, `PUT` ni `DELETE` (404
`RUTA_NO_ENCONTRADA`). **Para volver a los valores anteriores**, se crea otra versión con esos valores.

### `GET /api/v1/admin/configuracion-precios`

```json
{
  "vigente": {
    "id": "86f6af1a-6678-4129-827e-6b7b855dab74",
    "costoManoObraHora": "5.00",
    "factores": { "BAJA": "1.00", "MEDIA": "1.25", "ALTA": "1.50" },
    "vigenteDesde": "2026-12-02T02:41:21.836Z",
    "creadaPor": { "nombre": "Administradora CreaFácil" }
  },
  "historial": [
    {
      "id": "d7e2994b-395e-46fe-9f19-82e033d1c6af",
      "costoManoObraHora": "5.00",
      "factores": { "BAJA": "1.00", "MEDIA": "1.25", "ALTA": "1.50" },
      "vigenteDesde": "2026-11-11T02:16:17.507Z",
      "vigenteHasta": "2026-12-02T02:41:21.836Z",
      "creadaPor": null
    }
  ]
}
```

- `historial`: todas las versiones anteriores, **de la más reciente a la más antigua**, con `vigenteHasta`.
- `creadaPor` es `null` en la versión del seed. Solo se expone el nombre de la administradora.
- Sin ninguna versión vigente → **404 `NO_ENCONTRADO`** «No hay una configuración de precios vigente. Crea una con
  la tarifa de mano de obra y los factores de complejidad.» (el seed ya crea una).

### `POST /api/v1/admin/configuracion-precios`

```json
{ "costoManoObraHora": "6.50", "factores": { "BAJA": "1.00", "MEDIA": "1.30", "ALTA": "1.60" } }
```

→ **201** con la misma forma que el GET más `"creada": true` (la nueva vigente y el historial). En **una
transacción** cierra la vigente (`vigenteHasta = ahora`) y crea la nueva (`vigenteDesde = ahora`, `creadaPorId` =
la administradora del **token**, nunca del cuerpo).

**Idempotente (RF-08).** Si la tarifa y los tres factores son **iguales** a los de la vigente (comparación decimal
exacta: `5` = `5.0` = `5.00`), **no se crea ninguna versión**: responde **200** con `"creada": false` y la
configuración tal como estaba (misma vigente, mismo historial). La comparación se hace dentro de la misma
transacción y con el mismo bloqueo, así que varios envíos iguales a la vez tampoco crean versiones.

| Respuesta | Cuándo                            | Cuerpo                                  |
| --------- | --------------------------------- | --------------------------------------- |
| 201       | algún valor cambia                | `{ creada: true, vigente, historial }`  |
| 200       | los valores son los de la vigente | `{ creada: false, vigente, historial }` |

| Campo               | Validación (en el servidor, como TEXTO, sin float)                             |
| ------------------- | ------------------------------------------------------------------------------ |
| `costoManoObraHora` | número o texto, **> 0 y ≤ 9999.99**, 2 decimales como máximo, punto decimal    |
| `factores.BAJA`     | número o texto, **entre 0.50 y 5.00** (incluidos), 2 decimales como máximo     |
| `factores.MEDIA`    | igual, y **≥ BAJA** («El factor MEDIA no puede ser menor que el factor BAJA»)  |
| `factores.ALTA`     | igual, y **≥ MEDIA** («El factor ALTA no puede ser menor que el factor MEDIA») |

- Se devuelven como texto con 2 decimales (`7.5` → `"7.50"`); nunca se redondea (`1.255` es un 400).
- **Orden BAJA ≤ MEDIA ≤ ALTA**: un diseño más complejo nunca puede costar menos. Se permiten factores iguales
  (por ejemplo, todos a 1.00 si la encargada no quiere recargo).
- Cuerpo estricto: un campo de más (`id`, `creadaPorId`, `vigenteDesde`…) es un 400 con un detalle por campo.
  Errores de los factores en `factores.BAJA`, `factores.MEDIA` y `factores.ALTA`.

**Dos cambios a la vez.** La transacción toma primero un **bloqueo consultivo de PostgreSQL**
(`pg_advisory_xact_lock`): si dos peticiones llegan a la vez, la segunda espera a la primera y cierra la versión
que esta acaba de crear. Nunca quedan dos versiones vigentes (hay una prueba con 5 POST simultáneos) y cada
versión cerrada termina exactamente cuando empieza la siguiente. No hizo falta ninguna migración.

### Depurar versiones duplicadas (`npm run db:depurar-versiones-precios`)

Antes de que el POST fuera idempotente, las ejecuciones de newman dejaban versiones cerradas con los mismos
valores que la siguiente (y un «volver atrás» aún puede dejar valores repetidos no consecutivos). El script (opción A) ordena las versiones por `vigenteDesde` y **borra** una versión solo si:
está **cerrada** (la vigente nunca se borra), su tarifa y sus tres factores son **idénticos a los de la
siguiente** y **no tiene cotizaciones** (las versiones con cotizaciones nunca se tocan, RN-02).

```sh
npm run db:depurar-versiones-precios -- --simular   # SIEMPRE primero: tabla de lo que haría, sin escribir nada
npm run db:depurar-versiones-precios -- --aplicar   # borra en una transacción, volviendo a comprobar todo
```

Exige exactamente uno de los dos argumentos (sin ninguno o con ambos falla sin tocar nada). Usa la
`DATABASE_URL` del `.env` (no la imprime) y muestra una fila por versión con la acción (`BORRAR` /
`CONSERVAR`), el motivo y, al final, «Se borrarían N versiones; se conservarían M.». No se ejecuta
automáticamente tras Postman. La lógica está en `src/modules/configuracion-precios/depuracion-versiones.ts`.

## Cotizaciones (RF-06, RF-07, RF-09, RF-11, RN-01, RN-02, RN-05)

Módulo `src/modules/cotizaciones` (rutas → controlador → servicio → repositorio; fórmula pura en
`calculo.ts`). **Sin migración**: usa las tablas `cotizaciones` y `detalles_cotizacion_materiales` del modelo 0.4.

### Fórmula del valor estimado (RF-07)

Usa la **receta** del servicio (horas de mano de obra y cantidad referencial de cada material ACTIVO con cantidad > 0)
y la **versión VIGENTE** de la configuración de precios (tarifa por hora y factor de la complejidad elegida):

```text
por cada material:   cantidad = cantidadReferencial × cantidad del encargo
                     subtotal = redondeo(cantidad × precioUnitario)
subtotalMateriales = Σ subtotal
costoManoObra      = redondeo(horasManoObraReferencia × cantidad del encargo × costoManoObraHora)
valorEstimado      = redondeo((subtotalMateriales + costoManoObra) × factorComplejidad)
```

- Cálculo con **enteros** (centésimas en `BigInt`), nunca con `float`; `redondeo` = a centavos _half-up_ (0.005 → 0.01).
  Se redondea cada línea para que el desglose sume exactamente el total. Mismos parámetros → mismo valor.
- Las medidas (`anchoCm`, `altoCm`) se **guardan** pero **no** cambian el cálculo. `cantidad`: entero de 1 a 100.
- `materialIds` (opcional): el cliente elige entre los materiales habituales; sin él se usan todos los de la receta.
  Las cantidades siempre salen de la receta. Un material ajeno a la receta → 400 en `materialIds.<n>`.
  **De dónde salen los ids:** de `materialesCotizables[].id` de la ficha pública
  (`GET /api/v1/catalogo/servicios/:id`). Son exactamente los que se aceptan aquí (todos o un subconjunto);
  cualquier otro id (un habitual sin cantidad, uno inactivo o ajeno) da 400.
- Ejemplo: receta 4 h y 2.50 pliegos a 0.75; tarifa 5.00, MEDIA 1.25, cantidad 2 →
  materiales 5.00 × 0.75 = 3.75; mano de obra 4 × 2 × 5.00 = 40.00; (3.75 + 40.00) × 1.25 = **54.69**.

### Reglas

| Caso                                                                                   | Respuesta                                                                                         |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Servicio inexistente, inactivo o de una categoría inactiva                             | 404 `NO_ENCONTRADO`                                                                               |
| Servicio sin receta completa (regla «cotizable» de la 3.1) o sin configuración vigente | 422 `NO_COTIZABLE` «Este servicio se cotiza por WhatsApp.»                                        |
| Encargo cuyos importes no caben en `Decimal(12, 2)`                                    | 422 `NO_COTIZABLE` (pide escribir por WhatsApp)                                                   |
| Transición de estado no permitida                                                      | 409 `CONFLICTO` («Solo se puede aceptar una cotización enviada. Esta cotización está pendiente.») |
| Cotización de otro cliente                                                             | 404 `NO_ENCONTRADO` (RN-05: no revela que existe)                                                 |
| Cliente en `/admin/cotizaciones` / administradora en `/cotizaciones`                   | 403 `PROHIBIDO`                                                                                   |
| Más de `COTIZACION_CALCULO_MAX` cálculos por IP en la ventana                          | 429 `DEMASIADOS_INTENTOS`                                                                         |

- **RN-01**: toda cotización nace con `esEstimada: true`. Solo deja de serlo cuando la administradora la envía con `precioFinal`.
- **RN-02**: se guardan la `configuracionPreciosId` usada y COPIAS de horas, tarifa, factor, subtotales y del precio unitario de
  cada material (`detalles_cotizacion_materiales`). Cambiar después precios, receta o configuración no la altera.
- Crear la cotización y sus detalles es una sola sentencia anidada de Prisma (transacción: todo o nada).
- Los cambios de estado son atómicos (`updateMany` con el estado de origen en el `WHERE`): si llegan dos a la vez, solo uno gana.

### Estados (DERCAS)

```text
PENDIENTE --(admin: PATCH /admin/cotizaciones/:id/enviar)--> ENVIADA --(cliente: /aceptar)--> ACEPTADA
                                                                 \--(cliente: /rechazar)--> RECHAZADA
```

`enviar` acepta `{ precioFinal?, observacionesAdmin? }` (cuerpo estricto) y guarda `enviadaEn`; aceptar/rechazar guardan `respondidaEn`.

### Qué ve cada rol

- **Público** (`POST /cotizaciones/calcular`, cuerpo `{ servicioId, complejidad: BAJA|MEDIA|ALTA, cantidad, anchoCm?, altoCm?,
materialIds?, detallesDiseno? }`): solo `{ "valorEstimado": "54.69", "esEstimada": true }`. No guarda nada.
- **Cliente** (`POST /cotizaciones` con `detallesDiseno` obligatorio de 10 a 2000 caracteres; listados y detalle):
  `{ id, servicio: { id, nombre }, complejidad, cantidad, anchoCm, altoCm, detallesDiseno, estado, esEstimada, valorEstimado,
precioFinal, observacionesAdmin, creadaEn, enviadaEn, respondidaEn }` — **sin desglose**.
- **Administradora**: el listado añade `cliente: { id, nombre, email }`; el detalle añade
  `desglose: { materiales: [{ materialId, nombre, unidad, cantidad, precioUnitario, subtotal }], subtotalMateriales, horasManoObra,
costoManoObraHora, costoManoObra, factorComplejidad, valorEstimado, configuracionPrecios: { id, vigenteDesde } }`.

Listados: `?pagina=&porPagina=&estado=PENDIENTE|ENVIADA|ACEPTADA|RECHAZADA` → `{ datos, paginacion }`, de la más reciente a la más antigua.

### Pendiente (fuera del alcance de la 3.2)

PDF de la cotización, notificaciones FCM (RF-20), conversión a pedido (RF-12, Fase 4), pagos y las pantallas Flutter (3.3b panel, 3.4a/3.4b app).

## Solicitudes (RF-10, RF-11, RF-14, RF-21, RN-01, RN-05)

Fase 4 · 4.1. El cliente envía una **solicitud** con la descripción del trabajo, la **fecha deseada** y, si quiere,
**imágenes de referencia** privadas. Queda PENDIENTE y visible para la administradora en su panel (RF-21).

**Base de datos: sin migración.** Se usan las tablas `solicitudes` e `imagenes_solicitud` de la migración inicial.
La columna `imagenes_solicitud.url` guarda la **referencia privada** del almacenamiento
(`privado:<uuid>.jpg` en disco o `cloudinary-privado:<carpeta>/<uuid>.jpg`), nunca una URL pública.

### `POST /api/v1/solicitudes` (CLIENTE)

`multipart/form-data` (con imágenes) o JSON (sin imágenes). En multipart todos los campos van como texto.

| Campo                                                         | Regla                                                                                                                                            |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `servicioId`                                                  | UUID de un servicio activo de una categoría activa (si no, 404)                                                                                  |
| `descripcion`                                                 | Texto de 10 a 2000 caracteres                                                                                                                    |
| `fechaDeseada`                                                | `AAAA-MM-DD`, como mínimo hoy + `SOLICITUD_MIN_DIAS` (mañana por defecto, hora de Ecuador) y como máximo 2 años                                  |
| `complejidad`, `cantidad`, `anchoCm`, `altoCm`, `materialIds` | Opcionales: datos de la cotización (mismas reglas que `POST /cotizaciones`); `cantidad` por defecto 1; sin `complejidad` no se admiten los demás |
| `imagenes` (archivos)                                         | Hasta `SOLICITUD_MAX_IMAGENES` (5), cada una hasta `FOTO_MAX_MB`; JPG, PNG o WebP por su contenido                                               |

- **Servicio cotizable + `complejidad`** → en UNA transacción se crean la cotización estimada (PENDIENTE, `esEstimada: true`,
  desglose y versión de precios copiados, RN-02) y la solicitud enlazada. `detallesDiseno` de la cotización = `descripcion`.
- **Servicio no cotizable** («se cotiza por WhatsApp») → solo la solicitud; si se envía `complejidad` → 422 `NO_COTIZABLE`.
- **Imágenes**: mismo procesado que las fotos del catálogo (≤ 1280 px, ~500 KB, sin EXIF ni GPS) y se guardan como
  archivos **PRIVADOS** (disco en `PRIVADOS_DIR` o Cloudinary `authenticated`).
- **Atomicidad**: 1.º se validan y procesan todas las imágenes, 2.º se guardan (si una falla se borran las ya guardadas) y
  3.º la BD (si falla se borran los archivos). Nunca queda nada a medias.
- `POST /api/v1/cotizaciones` sigue igual (compatibilidad con la app actual).

Respuesta **201** (vista del cliente):

```json
{
  "id": "…",
  "servicio": { "id": "…", "nombre": "Piñata de números" },
  "descripcion": "Piñata de unicornio con arcoíris",
  "fechaDeseada": "2027-01-15",
  "estado": "PENDIENTE",
  "totalImagenes": 1,
  "origenCotizacion": "CALCULADA",
  "creadaEn": "2026-12-10T17:00:00.000Z",
  "actualizadaEn": "2026-12-10T17:00:00.000Z",
  "cotizacion": {
    "id": "…",
    "estado": "PENDIENTE",
    "esEstimada": true,
    "valorEstimado": "38.63",
    "…": "vista cliente de /cotizaciones, sin desglose"
  },
  "imagenes": [
    {
      "id": "…",
      "orden": 0,
      "url": "http://localhost:3000/api/v1/archivos/solicitudes/<id>?caduca=…&firma=…",
      "caducaEn": "…"
    }
  ]
}
```

`origenCotizacion`: `CALCULADA` (estimada por la app), `MANUAL` (precio puesto por la administradora) o `null` (sin cotización).

### Consultas

| Método | Ruta                                                | Quién   | Respuesta                                                                                                        |
| ------ | --------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/solicitudes?pagina&porPagina&estado`       | CLIENTE | Solo las suyas `{ datos, paginacion }`, sin `imagenes` (con `totalImagenes`) y con su cotización (vista cliente) |
| GET    | `/api/v1/solicitudes/:id`                           | CLIENTE | La suya con `imagenes` (enlaces temporales); ajena → 404                                                         |
| GET    | `/api/v1/admin/solicitudes?pagina&porPagina&estado` | ADMIN   | Todas, con `cliente { id, nombre, email, telefono }`, servicio y resumen de la cotización                        |
| GET    | `/api/v1/admin/solicitudes/:id`                     | ADMIN   | Detalle con la cotización y su **desglose** (si existe) e `imagenes`                                             |

`estado`: `PENDIENTE | ENVIADA | ACEPTADA | RECHAZADA`, de la más reciente a la más antigua.

### Estado coherente con la cotización

Cuando la cotización enlazada pasa a ENVIADA (`PATCH /admin/cotizaciones/:id/enviar`), ACEPTADA o RECHAZADA
(`PATCH /cotizaciones/:id/aceptar|rechazar`), la solicitud toma el **mismo estado en la misma transacción**.

### `PATCH /api/v1/admin/solicitudes/:id/responder` (ADMIN, RF-11)

Para una solicitud **sin cotización** (servicio por WhatsApp). Cuerpo estricto
`{ "precioFinal": "120.50", "observacionesAdmin": "…"?, "complejidad": "BAJA|MEDIA|ALTA"? (MEDIA) }`.
Crea una cotización **MANUAL** ENVIADA con el precio confirmado (`esEstimada: false`, RN-01) y la enlaza; la solicitud pasa a
ENVIADA. Después el cliente la acepta o la rechaza con `/cotizaciones/:id/aceptar|rechazar`.

Decisión (sin migración): los campos de cálculo de `cotizaciones`, obligatorios en el modelo, se guardan a 0 (horas,
materiales y mano de obra; factor neutro 1.00), `valorEstimado = precioFinal`, `cantidad = 1` y la versión de precios vigente.

| Caso                                              | Respuesta               |
| ------------------------------------------------- | ----------------------- |
| La solicitud ya tiene cotización (o se respondió) | 409 `CONFLICTO`         |
| La solicitud no está PENDIENTE                    | 409 `CONFLICTO`         |
| No hay configuración de precios vigente           | 422 `SIN_CONFIGURACION` |
| No existe                                         | 404 `NO_ENCONTRADO`     |

### Privacidad de las imágenes (RN-05, RNF-02)

- Nunca tienen URL pública: en disco están en `PRIVADOS_DIR` (fuera de `/uploads`) y en Cloudinary son `authenticated`.
- La API solo da un **enlace temporal** dentro de la solicitud, y solo al cliente dueño y a la administradora:
  - Cloudinary: URL firmada de Cloudinary que caduca.
  - Disco: `GET /api/v1/archivos/solicitudes/:imagenId?caduca=<epoch s>&firma=<HMAC-SHA256>` (sin token; la firma, con un
    secreto derivado de `JWT_SECRET`, cubre el id y la caducidad: no se puede falsificar ni alargar). Firma alterada o
    caducada → 403; imagen inexistente → 404. Responde la imagen con `Cache-Control: private, max-age=<restante>`.
- Duración: `CLOUDINARY_URL_FIRMADA_SEGUNDOS` (300 s por defecto). Las apps deben pedir de nuevo la solicitud para renovar.

### Errores

| Caso                                                                           | Respuesta                                          |
| ------------------------------------------------------------------------------ | -------------------------------------------------- |
| Datos inválidos (fecha, descripción, complejidad…)                             | 400 `VALIDACION` con `detalles[].campo`            |
| Contenido que no es imagen (o ilegible)                                        | 400 `VALIDACION` en `imagenes.<n>`                 |
| Más imágenes de las permitidas o archivo en otro campo                         | 400 `VALIDACION` en `imagenes`                     |
| Imagen mayor que `FOTO_MAX_MB`                                                 | 413 `ARCHIVO_DEMASIADO_GRANDE`                     |
| Sin token / administradora en `/solicitudes` / cliente en `/admin/solicitudes` | 401 / 403 / 403                                    |
| Solicitud ajena                                                                | 404 `NO_ENCONTRADO`                                |
| Cloudinary caído al subir                                                      | 502 `ALMACENAMIENTO_NO_DISPONIBLE` (nada guardado) |

### Pendiente (fuera del alcance de la 4.1)

Pantallas de la app y del panel (4.3a / 4.3b), notificaciones (RF-20), agenda (Fase 5) y pagos. Los pedidos llegaron en la 4.2.

## Pedidos (RF-12, RF-13, RF-14, RF-16, RN-02, RN-03, RN-05)

La administradora convierte en pedido una cotización **ACEPTADA** (venga o no de una solicitud), lo hace avanzar de estado y
el cliente consulta los suyos. **Sin migración**: usa los modelos `Pedido` e `HistorialEstadoPedido` de la 0.4.

### Endpoints

| Método | Ruta                                                                      | Quién   | Qué hace                                                                        |
| ------ | ------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------- |
| POST   | `/api/v1/admin/pedidos`                                                   | ADMIN   | Convierte una cotización ACEPTADA en pedido PENDIENTE (201, detalle admin)      |
| PATCH  | `/api/v1/admin/pedidos/:id/estado`                                        | ADMIN   | Cambia el estado `{ estado, comentario? }` y añade una fila al historial        |
| PATCH  | `/api/v1/admin/pedidos/:id`                                               | ADMIN   | Edita `fechaInicio`, `fechaEntregaPrevista`, `duracionEstimadaDias`, `notas`    |
| GET    | `/api/v1/admin/pedidos?estado&entregaDesde&entregaHasta&pagina&porPagina` | ADMIN   | Todos, por fecha de entrega prevista, con cliente, servicio y precio            |
| GET    | `/api/v1/admin/pedidos/:id`                                               | ADMIN   | Detalle con notas, historial (con usuario), cotización con desglose y solicitud |
| GET    | `/api/v1/pedidos?estado&pagina&porPagina`                                 | CLIENTE | Solo los suyos, del más reciente al más antiguo (sin historial)                 |
| GET    | `/api/v1/pedidos/:id`                                                     | CLIENTE | El suyo con su historial; ajeno → 404                                           |

`POST /admin/pedidos` (cuerpo estricto):

```json
{
  "cotizacionId": "uuid",
  "fechaInicio": "2027-01-10",
  "fechaEntregaPrevista": "2027-01-14",
  "duracionEstimadaDias": 3,
  "notas": "Nota interna (opcional)",
  "comentario": "Comentario del primer registro del historial (opcional)"
}
```

- Solo cotizaciones **ACEPTADAS** (RF-12; las solicitudes siguen el estado de su cotización, así que «solicitud aceptada» =
  «cotización aceptada»). Si la cotización viene de una solicitud, el pedido enlaza también `solicitudId`.
- Una cotización genera **como mucho un pedido**: si ya lo tiene → 409; dos peticiones simultáneas → una 201 y la otra 409
  (índice único de `cotizacion_id`).
- **RN-02**: `precioAcordado = precioFinal ?? valorEstimado` se **copia**. Cambiar después los precios, las recetas o la tarifa
  no lo altera y la API no permite editarlo (enviarlo es un 400).
- **RF-16, fechas** (días `AAAA-MM-DD` de Ecuador, `America/Guayaquil`, como en la 4.1): `fechaInicio` desde hoy y hasta dos
  años; `fechaEntregaPrevista ≥ fechaInicio` y hasta dos años. `duracionEstimadaDias` es opcional: por defecto son los días del
  intervalo **con ambos extremos incluidos** (`entrega − inicio + 1`; mismo día = 1). Si se indica, entre 1 y ese número.
- Estado inicial PENDIENTE y primera fila del historial (`estadoAnterior: null`, usuario = la administradora del token).
- Crear y editar devuelven `avisoAgenda` con los cruces de agenda (5.1, RF-17, RF-18); **no bloquean** (RN-04). Ver [Agenda](#agenda-rf-15-rf-17-rf-18-rf-19-rn-03-rn-04-rn-06-propuesta).

### Estados y transiciones (RF-13)

| Desde      | Puede pasar a         |
| ---------- | --------------------- |
| PENDIENTE  | EN_PROCESO, CANCELADO |
| EN_PROCESO | LISTO, CANCELADO      |
| LISTO      | ENTREGADO, CANCELADO  |
| ENTREGADO  | — (final)             |
| CANCELADO  | — (final)             |

- Cualquier otra transición → 409 con un mensaje que explica las posibles (p. ej. «Un pedido pendiente no puede pasar a listo:
  solo a en proceso o cancelado.»).
- El cambio es atómico (`updateMany` con el estado de origen) y la fila del historial va en la **misma transacción**; dos
  cambios simultáneos → uno 200 y el otro 409.
- Al pasar a ENTREGADO se guarda `entregadoEn` (para el reporte RF-23).
- `PATCH /admin/pedidos/:id` solo si el pedido no está ENTREGADO ni CANCELADO (409). Si cambian las fechas sin indicar la
  duración, se conserva la guardada si cabe en el intervalo nuevo; si no, pasa a ser el intervalo completo. La fecha de inicio
  guardada puede quedar en el pasado (pedido en curso); una fecha de inicio **nueva** debe ser desde hoy.

### Qué ve cada rol (RN-05)

- **Cliente**: `{ id, estado, servicio, precioAcordado, fechaInicio, fechaEntregaPrevista, duracionEstimadaDias, cotizacionId,
solicitudId, entregadoEn, creadoEn, actualizadoEn }` y, en el detalle, `historial: [{ estadoAnterior, estadoNuevo, comentario,
fecha }]`. **Sin** notas internas, sin desglose de la cotización y sin saber quién hizo cada cambio. El **comentario** de un
  cambio de estado **sí lo ve el cliente** (el panel debe indicarlo); lo interno va en `notas`.
- **Administradora**: además `cliente { id, nombre, email, telefono }` y, en el detalle, `notas`, `historial[].id` y
  `historial[].usuario { id, nombre }`, `cotizacion` (detalle con desglose) y `solicitud { id, descripcion, fechaDeseada, estado,
totalImagenes }` (las imágenes, en `/admin/solicitudes/:id`).
- Las vistas de **cotizaciones** y **solicitudes** (cliente y administradora, listado y detalle) incluyen
  `pedido: { id, estado } | null`.

### Errores

| Caso                                                              | Respuesta                               |
| ----------------------------------------------------------------- | --------------------------------------- |
| Datos inválidos, fechas incoherentes, campo no permitido (precio) | 400 `VALIDACION` con `detalles[].campo` |
| Sin token / cliente en `/admin/pedidos` / admin en `/pedidos`     | 401 / 403 / 403                         |
| Cotización o pedido inexistente; pedido ajeno                     | 404 `NO_ENCONTRADO`                     |
| Cotización no aceptada, ya convertida, transición no permitida    | 409 `CONFLICTO`                         |

### Pendiente (fuera del alcance de la 4.2)

Notificaciones al cliente (Fase 6,
RF-20), pagos y anticipo (4.4–4.7, a confirmar como RN-06) y las pantallas de la app y del panel (4.3a / 4.3b).

## Pagos (borrador DERCAS v1.1; RF-12, RF-13, RF-23, RN-02, RN-05, RNF-01, RNF-04)

Ampliación pedida por el profesor (`CONTEXTO/CAMBIOS_DERCAS_v1.1.md`, **borrador**). El sistema **no cobra ni mueve
dinero**: solo **registra y verifica** pagos hechos fuera de la app (transferencia o efectivo). **Con migración aditiva**
`20261211120000_pagos` (tras integrar: `npm run db:deploy`).

**Qué se registra:** la cuenta del negocio (una sola), el anticipo (por defecto 50 %) y el saldo de cada pedido, con
referencia y comprobante si es transferencia. **Qué no:** pasarela, tarjetas, cobros en línea, conexión con bancos,
devoluciones automáticas, contabilidad ni impuestos, cancelaciones automáticas por plazo.

### Endpoints

| Método | Ruta                                                   | Quién   | Qué hace                                                                                    |
| ------ | ------------------------------------------------------ | ------- | ------------------------------------------------------------------------------------------- |
| GET    | `/api/v1/admin/configuracion-pagos`                    | ADMIN   | Configuración (sin configurar: `configurada: false`, Banco Pichincha y 50 % por defecto)    |
| PUT    | `/api/v1/admin/configuracion-pagos`                    | ADMIN   | Reemplaza la configuración y guarda quién y cuándo                                          |
| GET    | `/api/v1/pedidos/:id/pago`                             | CLIENTE | Montos, estados, cuenta (solo si debe algo), plazo, política y sus pagos (ajeno → 404)      |
| POST   | `/api/v1/pedidos/:id/pagos`                            | CLIENTE | multipart `referencia`, `fechaPago`, `monto?`, `comprobante` → abono PENDIENTE_REVISION     |
| GET    | `/api/v1/pedidos/:id/pagos/:pagoId/comprobante`        | CLIENTE | Enlace temporal `{ url, caducaEn }` de SU comprobante                                       |
| GET    | `/api/v1/admin/pedidos/:id/pago`                       | ADMIN   | Lo mismo que el cliente + cliente y pagos con `comentario`, `registradoPor`, `revisadoPor`  |
| POST   | `/api/v1/admin/pedidos/:id/pagos/efectivo`             | ADMIN   | `{ monto, fechaPago, comentario?, tipo? }` → abono CONFIRMADO (sin comprobante)             |
| POST   | `/api/v1/admin/pedidos/:id/pagos/transferencia`        | ADMIN   | `{ monto, fechaPago, referencia, comentario?, tipo? }` → abono CONFIRMADO                   |
| GET    | `/api/v1/admin/pagos?estado&tipo&pagina&porPagina`     | ADMIN   | Bandeja con pedido, cliente y monto (con `estado=PENDIENTE_REVISION`, lo más antiguo antes) |
| PATCH  | `/api/v1/admin/pagos/:id/confirmar`                    | ADMIN   | Solo desde PENDIENTE_REVISION (si no, 409); sin cuerpo                                      |
| PATCH  | `/api/v1/admin/pagos/:id/rechazar`                     | ADMIN   | `{ motivo }` (5–500); solo desde PENDIENTE_REVISION (si no, 409)                            |
| GET    | `/api/v1/admin/pagos/:id/comprobante`                  | ADMIN   | Enlace temporal del comprobante                                                             |
| GET    | `/api/v1/archivos/comprobantes/:pagoId?caduca=&firma=` | enlace  | Sirve la imagen (disco) si la firma es válida y no ha caducado (403 si no)                  |
| PATCH  | `/api/v1/admin/pedidos/:id/estado` (de la 4.2)         | ADMIN   | Con `estado: "ENTREGADO"` admite `pagoSaldo: { metodo, fechaPago, referencia? }`            |

`PUT /admin/configuracion-pagos` (cuerpo estricto; lo que no se envía vuelve a su valor por defecto):

```json
{
  "banco": "Banco Pichincha",
  "tipoCuenta": "AHORROS",
  "numeroCuenta": "0000000000",
  "titular": "Titular de ejemplo",
  "cedulaTitular": "1700000001",
  "porcentajeAnticipo": 50,
  "plazoAnticipoHoras": null,
  "politicaDevolucion": null
}
```

(Datos **ficticios**. Los reales los escribe la administradora desde el panel: **nunca** van en el código ni en el `.env`,
porque el repositorio es público.) `numeroCuenta`: solo dígitos (6–20). `cedulaTitular`: cédula ecuatoriana validada
(provincia 01–24 o 30, tercer dígito 0–5 y dígito verificador **módulo 10**). `porcentajeAnticipo`: entero 1–100.
`plazoAnticipoHoras`: `null` (sin plazo) o entero 1–8760.

### Montos (exactos, en el servidor)

- `anticipo = precioAcordado × porcentaje / 100`, redondeado a centavos **half-up** (la mitad sube);
  `saldo = precioAcordado − anticipo`. Se calculan con enteros de centavos (`bigint`), **nunca float**: 19.88 × 50 % = 9.94;
  10.31 × 50 % = 5.16 y saldo 5.15; 0.01 × 50 % = 0.01 y saldo 0.00.
- **El anticipo se FIJA al crear el pedido** (`pedidos.porcentaje_anticipo` y `monto_anticipo`) con el porcentaje vigente
  (50 % si aún no hay configuración). Como RN-02: si después cambia el porcentaje, **no** altera los pedidos existentes. Los
  pedidos anteriores a esta migración (anticipo `null`) se calculan con el porcentaje vigente y se fijan con su primer pago.
- Anticipo 0.00 (precios ínfimos con porcentajes bajos): no hay mínimo; el pedido se da por asegurado al crearlo.

### Abonos (4.8a, borrador v1.1 §6) — **migración `20261219120000_abonos`**

El cliente puede pagar en **varios abonos**, más del mínimo o el total. El «anticipo» pasa a ser el **mínimo** para asegurar
el pedido (porcentaje configurable, fijado al crearlo).

- **Cada abono** (`tipo: "ABONO"`) lleva su monto (> 0, dos decimales) y, si es transferencia, su referencia y su
  comprobante. Cada uno se confirma o se rechaza a mano. El efectivo o la transferencia que registra la administradora nacen
  CONFIRMADOS. El campo `tipo` del panel es opcional y se ignora (compatibilidad).
- **Monto por defecto del cliente** (si no envía `monto`, como la app anterior): lo que falta para el mínimo sin contar lo
  que ya está en revisión; si el mínimo ya está cubierto, todo lo que falta.
- **Tope:** un abono nunca supera `precio − confirmados − en revisión` (`maximoPermitido`). Si lo supera → **400** en `monto`
  («El abono no puede superar $ X: es lo que falta por pagar, contando los abonos en revisión.»). Si no queda nada →
  **409** («Este pedido ya está pagado…» o «Los abonos en revisión ya cubren todo lo que falta…»).
- **Pagos simultáneos:** registrar, confirmar y rechazar **bloquean el pedido** (`SELECT … FOR UPDATE`) y vuelven a
  comprobar el tope dentro de la transacción. Dos abonos a la vez nunca superan el precio: el segundo recibe 409 con lo que
  queda.
- **RN-06 (ajustada):** el pedido entra en la agenda cuando la **suma de abonos CONFIRMADOS alcanza el mínimo**. Se
  recalcula al registrar, confirmar y **rechazar** un abono (saldo, máximo y agenda).
- Los pagos anteriores (`ANTICIPO` y `SALDO`) **no cambian** y cuentan como abonos.
- Resumen `pagos` (todas las vistas de pedido y `GET …/pago`) añade: `minimo`, `totalEnRevision`, `saldoPendiente`
  (`precio − confirmados`), `maximoPermitido` y `faltaParaMinimo`. `anticipoConfirmado` = mínimo alcanzado;
  `saldoPagado` = precio cubierto; `totalPagado` = suma de confirmados.

### Estados

- Pago: `PENDIENTE_REVISION` → `CONFIRMADO` | `RECHAZADO` (con motivo). El efectivo y la transferencia que registra la
  administradora nacen CONFIRMADOS.
- Resumen del pedido: `estadoAnticipo` PENDIENTE | EN_REVISION | CONFIRMADO | NO_APLICA; `estadoSaldo` PENDIENTE | PAGADO |
  NO_APLICA.
- Todas las vistas de pedido (cliente y administradora, listado y detalle) añaden
  `pagos: { porcentajeAnticipo, anticipo, saldo, estadoAnticipo, estadoSaldo, anticipoConfirmado, saldoPagado, totalPagado }`,
  `ocupaAgenda`, `anticipoVenceEn` y `anticipoVencido`.
- **Pago final al entregar** (d4 del borrador): `PATCH /admin/pedidos/:id/estado` con
  `{ "estado": "ENTREGADO", "pagoSaldo": { "metodo": "TRANSFERENCIA", "fechaPago": "2026-12-11", "referencia": "123456" } }`
  crea el **último abono** CONFIRMADO por **todo lo que falta** (sin contar lo en revisión) **en la misma transacción**, con
  el pedido bloqueado (si el abono falla, el pedido no cambia). `referencia` es obligatoria en transferencia y no se admite
  en efectivo; `pagoSaldo` solo con ENTREGADO (400). Sin `pagoSaldo`, el saldo queda pendiente y se registra después (también
  por partes). **No se bloquea** la entrega con saldo pendiente: la respuesta trae `avisoPagos` (p. ej. «No se alcanzó el
  mínimo de $ 4.50: hay $ 0.00 confirmados.», «Queda un saldo pendiente de $ 9.00…», «Hay $ 2.00 en abonos por revisar.»),
  como RN-04: la encargada decide.
- `fechaPago`: `AAAA-MM-DD`, no posterior a hoy (Ecuador) ni de hace más de un año. Pedido CANCELADO → no se registran pagos
  (409).

### Duplicados (409)

La misma **referencia** (normalizada: sin espacios ni guiones y en mayúsculas, `ab-12 34` = `AB1234`) o el mismo **archivo**
(huella **SHA-256** del archivo tal como se subió) no se aceptan dos veces entre pagos **no rechazados**. Lo garantizan los
índices únicos `referencia_vigente` y `hash_vigente` (se vacían al rechazar), así que también con peticiones **simultáneas**
gana una sola y la otra recibe 409 con el motivo. Al rechazar un pago, su referencia y su archivo quedan libres para volver a
enviarlos. Desde la 4.8a se admiten varios abonos por pedido (ya no existe el índice `pedido_id + tipo_vigente`).

### Privacidad (RN-05, RNF-01, RNF-04)

- Los datos de la cuenta solo los ve el **cliente dueño** del pedido y solo mientras tenga el anticipo o el saldo pendiente
  (en un pedido cancelado, no). No están en el catálogo ni en ninguna ruta pública. Sin configuración, el cliente recibe
  `mensajeCuenta: "Los datos de pago aún no están disponibles; contacta por WhatsApp."`.
- Los **comprobantes son archivos PRIVADOS** (como las imágenes de las solicitudes, 4.1): se procesan como las fotos
  (2.8b: sin EXIF/GPS, validación del contenido real, 50 MP como máximo) pero con **más resolución**, para que una captura
  larga de teléfono siga siendo legible: lado mayor hasta `COMPROBANTE_LADO_MAXIMO` (2400 px) y unos
  `COMPROBANTE_PESO_OBJETIVO_KB` (1000 KB). Una captura de 1080×2400 se guarda entera. Las fotos del catálogo y las imágenes
  de las solicitudes siguen en 1280 px y ~500 KB. Los comprobantes subidos antes de este cambio no se reprocesan. La huella
  SHA-256 de duplicados se calcula sobre el archivo **tal como lo subió** el cliente. Se guardan fuera de `/uploads`
  (disco `PRIVADOS_DIR`) o en Cloudinary «authenticated».
  Solo el cliente dueño y la administradora obtienen un **enlace temporal** (`CLOUDINARY_URL_FIRMADA_SEGUNDOS`); la firma
  HMAC usa un ámbito propio (`comprobante-pago`), así que un enlace de una imagen de solicitud no sirve para un comprobante.
- El cliente no ve quién registró o revisó cada pago ni el `comentario` interno; sí ve el `motivoRechazo`.

### RN-06 (ajustada en el borrador con los abonos)

Cuando la suma de abonos confirmados alcanza el mínimo (transferencias verificadas o efectivo) se guarda
`pedidos.anticipo_confirmado_en` y las vistas exponen `ocupaAgenda: true`. La [agenda](#agenda-rf-15-rf-17-rf-18-rf-19-rn-03-rn-04-rn-06-propuesta) usa ese dato: los pedidos
sin anticipo confirmado son **tentativos**.

## Agenda (RF-15, RF-17, RF-18, RF-19, RN-03, RN-04, RN-06 propuesta)

Solo la administradora (`/api/v1/admin/agenda`; sin sesión → 401, cliente → 403). Fechas = días `AAAA-MM-DD` de Ecuador,
intervalos **inclusivos** (un trabajo del 10 al 12 se cruza con otro que empieza el 12). Sin migraciones: usa las columnas
existentes de pedidos (fechas de la 4.2 y `anticipo_confirmado_en` de la 4.4) y de solicitudes.

### Confirmado o tentativo

| Tipo         | Qué es                                                                                                    | `motivoTentativo`                 | `codigoTentativo`     |
| ------------ | --------------------------------------------------------------------------------------------------------- | --------------------------------- | --------------------- |
| `CONFIRMADO` | Pedido `PENDIENTE`/`EN_PROCESO`/`LISTO` con el anticipo confirmado (`ocupaAgenda`); ocupa la agenda       | `null`                            | `null`                |
| `TENTATIVO`  | Pedido activo **sin** anticipo confirmado, en `[fechaInicio, fechaEntregaPrevista]`                       | `Pendiente de anticipo`           | `PENDIENTE_ANTICIPO`  |
| `TENTATIVO`  | Solicitud `PENDIENTE` o `ENVIADA` sin pedido, en su `fechaDeseada` (un solo día) (RF-19)                  | `Solicitud pendiente`             | `SOLICITUD_PENDIENTE` |
| `TENTATIVO`  | Solicitud `ACEPTADA` que **aún no tiene pedido**, en su `fechaDeseada` (un solo día) (RF-19)              | `Aceptada, falta crear el pedido` | `ACEPTADA_SIN_PEDIDO` |
| `ENTREGADO`  | Solo con `incluirEntregados=true`, como historial; nunca cuenta para los cruces. Los cancelados no salen. | `null`                            | `null`                |

- **Sin duplicados:** una solicitud deja de salir en cuanto tiene pedido (enlazado por la solicitud o por su cotización
  convertida). Desde ese momento solo sale el pedido. La misma regla se aplica en `POST /admin/agenda/comprobar`.
- **`codigoTentativo`** es un código estable para que el panel distinga cada tipo de tentativo sin comparar textos.

- **RN-03**: solo lo confirmado ocupa la agenda principal; lo pendiente se muestra como tentativo.
- **RN-06 es una PROPUESTA del borrador DERCAS v1.1** (`CONTEXTO/CAMBIOS_DERCAS_v1.1.md`). Con `AGENDA_EXIGIR_ANTICIPO=false`
  se vuelve a RN-03 sin anticipo: todo pedido activo es `CONFIRMADO`. La respuesta indica el modo en `exigeAnticipo`.

### `GET /api/v1/admin/agenda?desde=AAAA-MM-DD&hasta=AAAA-MM-DD[&incluirEntregados=true]`

Rango obligatorio, `hasta ≥ desde` y como mucho `AGENDA_RANGO_MAX_DIAS` días (93 por defecto) → si no, 400. Devuelve los
eventos que se cruzan con el rango, ordenados por fecha de inicio, fecha de fin y tipo:

```json
{
  "desde": "2027-01-01",
  "hasta": "2027-01-31",
  "exigeAnticipo": true,
  "resumen": { "confirmados": 1, "tentativos": 1, "entregados": 0 },
  "eventos": [
    {
      "tipo": "TENTATIVO",
      "origen": "PEDIDO",
      "motivoTentativo": "Pendiente de anticipo",
      "codigoTentativo": "PENDIENTE_ANTICIPO",
      "pedidoId": "…",
      "solicitudId": null,
      "cotizacionId": "…",
      "servicio": { "id": "…", "nombre": "Mural infantil" },
      "cliente": { "id": "…", "nombre": "Ana" },
      "estado": "PENDIENTE",
      "fechaInicio": "2027-01-10",
      "fechaFin": "2027-01-12",
      "duracionEstimadaDias": 3,
      "anticipoConfirmado": false
    }
  ]
}
```

En las solicitudes `pedidoId`, `duracionEstimadaDias` y `anticipoConfirmado` son `null` y `fechaInicio = fechaFin`.

### Cruces y `avisoAgenda` (RF-17, RF-18, RN-04)

`POST /api/v1/admin/agenda/comprobar` `{ fechaInicio, fechaEntregaPrevista, pedidoIdExcluir? }` (cuerpo estricto; entrega
≥ inicio; como mucho 731 días) comprueba un rango **sin guardar nada**. Responde (igual que `avisoAgenda`):

```json
{
  "hayConflicto": true,
  "confirmados": [
    { "…evento…": "…", "cruceDesde": "2027-01-12", "cruceHasta": "2027-01-12", "diasCruzados": 1 }
  ],
  "tentativos": [],
  "mensaje": "Las fechas se cruzan con 1 trabajo confirmado. Puedes registrarlo igualmente, modificar las fechas o reprogramar."
}
```

- `hayConflicto` solo es `true` si hay cruces con trabajos **CONFIRMADOS** (criterio de RF-17); los tentativos se
  informan aparte. Los entregados y cancelados se ignoran. `pedidoIdExcluir` evita que un pedido se cruce consigo mismo.
- **RN-04: el aviso no bloquea.** Estas respuestas añaden `avisoAgenda`, calculado ANTES de guardar, y la operación se
  guarda igual:
  - `POST /admin/pedidos` (convertir) y `PATCH /admin/pedidos/:id` (editar; con las fechas resultantes y excluyendo el
    propio pedido).
  - Al confirmar el anticipo, cuando el pedido pasa a ocupar la agenda: `PATCH /admin/pagos/:id/confirmar` y
    `POST /admin/pedidos/:id/pagos/efectivo|transferencia` con `tipo: ANTICIPO`. En los pagos del saldo, o si el pedido
    ya está entregado o cancelado, `avisoAgenda` es `null`.
- **Sin límite de capacidad**: el negocio puede tener trabajos a la vez; el sistema avisa y la encargada decide
  (AGENTS.md §8). No hay decisiones automáticas de agenda.

### Parámetros abiertos (sección 5 del borrador)

- **Plazo del anticipo** (`plazoAnticipoHoras`, sin valor por defecto): si se configura, las vistas indican `anticipoVenceEn`
  y `anticipoVencido` (pasó el plazo desde la creación del pedido sin anticipo confirmado). **Solo avisa**: no cancela nada.
- **Política de devolución** (`politicaDevolucion`): texto que se muestra al cliente. Las devoluciones las registra la
  administradora como decida; el sistema no las automatiza.

## Avisos (RF-20)

Avisos **dentro de la app** (campana y contador), guardados en la tabla `notificaciones`. Siempre
van al **cliente dueño** del objeto (RN-05). Las notificaciones push con Firebase Cloud Messaging
(RNF-09) **quedan pendientes** para una fase posterior.

> ⚠️ **Migración `20261222120000_avisos_abonos`** (solo aditiva): añade `ABONO_CONFIRMADO` y
> `ABONO_RECHAZADO` al enum `TipoNotificacion`. Tras integrar y con respaldo: `npm run db:deploy`.

### Eventos

| Tipo                    | Cuándo                                                                                             | `referenciaId` / `destino` |
| ----------------------- | -------------------------------------------------------------------------------------------------- | -------------------------- |
| `COTIZACION_DISPONIBLE` | La administradora envía la cotización o responde una solicitud con precio (RN-01: «estimado»)      | Cotización / `COTIZACION`  |
| `PEDIDO_ACEPTADO`       | Se crea el pedido (convertir una cotización aceptada)                                              | Pedido / `PEDIDO`          |
| `CAMBIO_ESTADO_PEDIDO`  | Cada cambio de estado; incluye el comentario si lo hay                                             | Pedido / `PEDIDO`          |
| `ABONO_CONFIRMADO`      | Se confirma un comprobante, o la administradora registra un abono (efectivo, transferencia, saldo) | Pedido / `PEDIDO`          |
| `ABONO_RECHAZADO`       | Se rechaza un comprobante (con el motivo)                                                          | Pedido / `PEDIDO`          |
| `ENTREGA_PROXIMA`       | Pedido PENDIENTE, EN_PROCESO o LISTO con la entrega entre hoy y hoy + `AVISO_ENTREGA_DIAS`         | Pedido / `PEDIDO`          |

- **Sin cron**: los de entrega próxima se generan al consultar los avisos del cliente (lista o
  contador) y con `npm run avisos:entrega-proxima` (para todos; se puede programar). Uno por pedido y
  fecha de entrega (idempotente, también con consultas simultáneas); si cambia la fecha, se avisa de la
  nueva. Días de Ecuador (America/Guayaquil).
- **No rompen la operación**: el aviso se guarda después de confirmar la operación, fuera de su
  transacción. Si falla, se registra en la consola (`console.warn`) y la operación responde igual.

### Endpoints del cliente

- `GET /api/v1/notificaciones?soloNoLeidas=true|false&pagina&porPagina` →
  `{ datos: [{ id, tipo, titulo, mensaje, leida, leidaEn, referenciaId, destino: { tipo: 'COTIZACION' | 'PEDIDO', id } | null, creadaEn }], paginacion, noLeidas }`
  (más reciente primero).
- `GET /api/v1/notificaciones/contador` → `{ noLeidas }`.
- `PATCH /api/v1/notificaciones/:id/leida` (sin cuerpo) → `{ notificacion, noLeidas }`. Ajena o
  inexistente → 404 «La notificación no existe.». Si ya estaba leída conserva su `leidaEn`.
- `PATCH /api/v1/notificaciones/leidas` (sin cuerpo) → `{ marcadas, noLeidas: 0 }`.
- Sin token → 401; la administradora → 403; parámetros inválidos → 400 `VALIDACION`.

### Pendientes de la administradora

`GET /api/v1/admin/notificaciones?limite=1..50` (por defecto 20) →
`{ total, comprobantesPorRevisar, solicitudesPendientes, datos: [{ tipo: 'COMPROBANTE_POR_REVISAR' | 'SOLICITUD_NUEVA', titulo, mensaje, referenciaId, destino: { tipo: 'PAGO' | 'SOLICITUD', id }, creadaEn }] }`.
Se **calculan** al consultar (pagos en revisión y solicitudes pendientes): no se guardan ni se marcan
como leídos.

## Formato de errores

Todas las respuestas de error son JSON con la misma forma (RNF-02). `detalles` solo aparece si hay:

```json
{
  "error": {
    "codigo": "VALIDACION",
    "mensaje": "Los datos enviados no son válidos.",
    "detalles": [{ "campo": "nombre", "ubicacion": "body", "mensaje": "El nombre es obligatorio" }]
  }
}
```

| Estado | `codigo`                  | Cuándo                                                  |
| ------ | ------------------------- | ------------------------------------------------------- |
| 400    | `VALIDACION`              | Los datos no cumplen el esquema Zod                     |
| 400    | `JSON_INVALIDO`           | El cuerpo no es un JSON válido                          |
| 401    | `NO_AUTENTICADO`          | Falta el token                                          |
| 401    | `TOKEN_INVALIDO`          | El token no es válido (firma, formato, emisor…)         |
| 401    | `TOKEN_EXPIRADO`          | El token caducó                                         |
| 401    | `CREDENCIALES_INVALIDAS`  | Correo o contraseña incorrectos (inicio de sesión)      |
| 403    | `PROHIBIDO`               | Sin permiso para la acción (RN-05)                      |
| 403    | `CUENTA_DESACTIVADA`      | La cuenta está desactivada                              |
| 404    | `NO_ENCONTRADO`           | El recurso no existe                                    |
| 404    | `RUTA_NO_ENCONTRADA`      | La ruta no existe                                       |
| 409    | `CONFLICTO`               | La operación choca con el estado actual                 |
| 413    | `CUERPO_DEMASIADO_GRANDE` | El cuerpo supera 1 MB                                   |
| 429    | `DEMASIADOS_INTENTOS`     | Límite de intentos de inicio de sesión superado         |
| 500    | `ERROR_INTERNO`           | Error inesperado (se registra en el servidor, sin pila) |

En el código, los servicios lanzan `AppError` con sus fábricas:
`AppError.noEncontrado()`, `AppError.validacion(detalles)`, `AppError.noAutorizado(mensaje?, codigo?)`,
`AppError.prohibido()`, `AppError.conflicto(mensaje)`, `AppError.demasiadosIntentos(mensaje)` y
`AppError.noImplementado()`.
El manejador central (`src/shared/errors/error-handler.ts`) los convierte en la respuesta JSON.

## Validación con Zod (`validate`)

Toda entrada se valida en el servidor (RNF-04). En Express 5 `req.query` es de solo lectura,
así que los datos validados se guardan en `res.locals` y se leen con `datosValidados(res, esquemas)`,
que devuelve los tipos inferidos de los esquemas:

```ts
import { z } from 'zod';
import { datosValidados, validate } from '../../shared/middlewares/validate.js';

const esquemas = {
  params: z.object({ id: z.coerce.number().int().positive() }),
  body: z.object({ nombre: z.string().trim().min(1, 'El nombre es obligatorio') }),
};

router.put('/:id', validate(esquemas), (_req, res) => {
  const { params, body } = datosValidados(res, esquemas); // { id: number }, { nombre: string }
  res.json(servicio.actualizar(params.id, body));
});
```

Si algo falla responde 400 `VALIDACION` con un detalle por cada campo de `body`, `query` o `params`.
Los mensajes que no defina el esquema salen en español (`z.locales.es()`).

## Arquitectura por capas (RNF-07)

```
src/
├── app.ts                      # crea la app Express (sin listen; se usa en las pruebas)
├── server.ts                   # arranque del servidor
├── routes.ts                   # router raíz: monta los módulos bajo /api/v1
├── config/
│   ├── env.ts                  # variables de entorno validadas con Zod
│   └── app-info.ts             # nombre y versión de la API
├── shared/
│   ├── database/prisma.ts      # cliente Prisma único (adapter PrismaPg)
│   ├── errors/                 # AppError, manejador central de errores y 404
│   ├── security/
│   │   ├── password.ts         # hash y verificación de contraseñas con bcrypt (RNF-01)
│   │   └── tokens.ts           # firmar/verificar JWT (HS256, iss/aud, reloj inyectable)
│   └── middlewares/
│       ├── validate.ts         # validación de body, query y params con Zod
│       ├── auth.ts             # crearAuth(tokens): exige Authorization: Bearer <token>
│       ├── require-role.ts     # requireRole('ADMIN' | 'CLIENTE') con el rol del token
│       ├── usuario-actual.ts   # RN-05: idUsuarioActual(res) y exigirPropietario(recurso, id)
│       ├── limite-intentos.ts  # límite de intentos de inicio de sesión (429)
│       └── request-logger.ts   # registro de peticiones (desactivado en NODE_ENV=test)
├── generated/prisma/           # cliente generado por Prisma (no se versiona)
└── modules/
    ├── admin/
    │   └── admin.routes.ts       # grupo /admin: auth + requireRole('ADMIN') UNA vez; MODULOS_ADMIN
    ├── auth/
    │   ├── auth.routes.ts        # /auth/registro, /auth/login, GET y PATCH /auth/perfil
    │   ├── auth.controller.ts    # HTTP, sin lógica
    │   ├── auth.service.ts       # reglas: registro de clientes, login, perfil
    │   ├── auth.repository.ts    # Prisma: usuarios (nunca devuelve el hash al exterior)
    │   └── auth.schemas.ts       # validación Zod de registro, login y edición del perfil
    ├── usuarios/
    │   ├── usuarios.routes.ts    # GET /admin/clientes (se monta solo a través de /admin)
    │   ├── usuarios.controller.ts
    │   ├── usuarios.service.ts   # { datos, paginacion }; nunca el hash
    │   ├── usuarios.repository.ts # Prisma: clientes con búsqueda (comodines escapados)
    │   └── usuarios.schemas.ts   # query: pagina, porPagina (máx. 100) y q
    └── health/
        ├── health.routes.ts      # rutas: conecta las capas
        ├── health.controller.ts  # HTTP: lee req y responde res, sin lógica
        ├── health.service.ts     # lógica: no toca req/res ni Prisma
        └── health.repository.ts  # acceso a datos: SELECT 1 con Prisma
prisma/                         # schema, migraciones y seed
tests/                          # pruebas unitarias (Vitest + Supertest)
└── integracion/                # pruebas contra creafacil_test (global-setup aplica migraciones)
```

Flujo de cada petición: **rutas → controlador → servicio → repositorio**. El controlador no tiene
lógica de negocio, el servicio no conoce Express y solo el repositorio usa Prisma. `crearApp(env, { prisma })`
recibe el cliente inyectado, de modo que las pruebas eligen la base de datos; también admite un
`reloj` (para simular la expiración de los tokens) y un `limitadorLogin` (para probar el 429 con un límite bajo). Al recibir SIGINT o SIGTERM,
`server.ts` deja de aceptar peticiones y cierra las conexiones con PostgreSQL antes de salir.
Cada módulo nuevo se registra en `src/routes.ts`; las rutas de la administradora, en `MODULOS_ADMIN`
(ver «Rutas de la administradora»).

## Pruebas (RNF-07; DERCAS §6)

| Tipo        | Dónde                                                   | Cómo se ejecuta            |
| ----------- | ------------------------------------------------------- | -------------------------- |
| Unitarias   | `tests/*.test.ts` (sin base de datos)                   | `npm run test:unit`        |
| Integración | `tests/integracion/*.test.ts` (contra `creafacil_test`) | `npm run test:integracion` |
| Todas       | Vitest + Supertest                                      | `npm test`                 |
| Cobertura   | Informe en `coverage/`                                  | `npm run test:coverage`    |
| Postman     | `postman/` (colección + entornos)                       | `npm run test:postman`     |

- **Unitarias**: capas, contrato de errores (404, 400 `JSON_INVALIDO`, 413, 415, 500, 503 degradado),
  401/403 de `auth` y `requireRole`, tokens JWT (firma, alteración, algoritmo, expiración con reloj simulado),
  servicio/repositorio/esquemas de `auth`, límite de intentos (429), validación con Zod, variables de
  entorno y hash de contraseñas.
- **Integración de `auth`** (`tests/integracion/auth.integracion.test.ts`): registro, duplicado, validaciones,
  login de cliente y de ADMIN, 401 idénticos, cuenta desactivada, perfil, token alterado y expirado, y 429 con
  un límite bajo. Sus usuarios usan el dominio `auth.creafacil.test` y se borran al terminar.
- **Catálogo** (`tests/catalogo-admin.test.ts` y `tests/integracion/catalogo-admin.integracion.test.ts`): CRUD
  de categorías y materiales, 400/404/409, activar y desactivar, recuento de servicios, formato y precisión del
  precio, RN-02 (la copia del precio en una cotización no cambia), 401/403 y ausencia de DELETE. Sus datos usan
  el prefijo `[catalogo-test] ` y el dominio `catalogo.creafacil.test`. La regresión `tests/admin-rutas.test.ts`
  recorre también las rutas nuevas.
- **Integración**: necesitan `.env.test` con `DATABASE_URL_TEST` (copia `.env.test.example`). Por seguridad,
  el nombre de la base de datos **debe terminar en `_test`**; el `globalSetup` aplica las migraciones antes.
- **Cobertura** (`@vitest/coverage-v8`): mide `src/` y `scripts/`, sin `src/generated/` (cliente de Prisma),
  `src/server.ts` (arranque; se comprueba con newman en la CI) ni `scripts/limpiar-datos-prueba.ts` (punto de
  entrada de la limpieza; se ejecuta en la CI). Umbrales mínimos: **80 %** de líneas,
  sentencias y funciones y **75 %** de ramas; si no se alcanzan, el comando (y la CI) falla.
  El informe HTML queda en `coverage/index.html`.
- **Postman**: con el servidor en marcha (`npm run dev`), `npm run test:postman` ejecuta la colección con
  newman (descargado con `npx` en la versión fijada 6.2.3; no es dependencia del proyecto). El script
  `scripts/postman.js` lee `ADMIN_EMAIL` y `ADMIN_PASSWORD` del `.env` para el inicio de sesión de la
  administradora sin mostrarlos. Cómo importarla en la app de Postman: [`postman/README.md`](postman/README.md).

### Limpieza de los datos de prueba de newman

> Desde la 2.2 también borra los **servicios** `[newman] ` con sus fotos (registro **y archivo** en
> `UPLOADS_DIR`). Si una cotización o solicitud que no es de prueba usa uno de esos servicios, no borra nada.

Cada ejecución de la colección registra un cliente con un correo del dominio **reservado**
`@newman.creafacil.test` (solo lo usa newman). Para que no se acumulen:

- `npm run test:postman` ejecuta `npm run db:limpiar-pruebas` **al terminar**, pase o falle newman, y
  conserva el código de salida de newman (si la limpieza falla, solo avisa).
- A mano, contra la BD del `.env`:

  ```sh
  npm run db:limpiar-pruebas -- --simular            # muestra qué borraría, sin borrar nada
  npm run db:limpiar-pruebas                         # borra los clientes *@newman.creafacil.test y el catálogo «[newman] …»
  npm run db:limpiar-pruebas -- --incluir-antiguos   # y también los antiguos cliente+<marca>@creafacil.test
  npm run db:limpiar-pruebas -- --ayuda
  ```

Protecciones (`scripts/limpieza-datos-prueba.ts`, con pruebas en Vitest):

- Solo borra cuentas con rol **CLIENTE** cuyo correo sea del dominio de newman (o, con `--incluir-antiguos`,
  `cliente+<marca>@creafacil.test`). Una cuenta **ADMIN nunca se borra**, aunque su correo coincida.
- Doble filtro: la consulta filtra por dominio y rol, y cada correo se vuelve a comprobar con una expresión
  regular estricta antes de borrarlo por id (`x@sub.newman.creafacil.test` u `otro+1@creafacil.test` no cuentan).
- Se **niega** a ejecutarse con `NODE_ENV=production` (sin forma de saltárselo) y rechaza argumentos desconocidos.
- Borra en una **transacción** sus cotizaciones, solicitudes, pedidos y el historial de esos pedidos
  (las notificaciones y los dispositivos FCM caen en cascada). Si algún dato ajeno referencia a un cliente de
  prueba, la transacción falla y **no se borra nada**.
- Muestra la base de datos (sin credenciales) y cuántos usuarios y filas borra.
- **Catálogo de prueba:** borra también las categorías y los materiales cuyo nombre empieza por el prefijo
  reservado **`[newman] `** (los crea la carpeta «Catálogo · Administración»). Es la única excepción a «el
  catálogo solo se desactiva», porque son datos de prueba. Doble filtro (prefijo en la consulta + expresión
  regular estricta: `[NEWMAN] x` o `[newman]x` no cuentan), en la misma transacción y **después** de los clientes
  de prueba. Si una categoría de prueba tiene servicios o un material de prueba se usa en un servicio o una
  cotización que no es de prueba, **no se borra nada** y se explica el motivo.
- **Configuración de precios (3.1):** la carpeta «Precios y receta» no cambia la configuración real: guarda los
  valores vigentes, crea una versión con valores **marca** imposibles en la realidad (tarifa **9876.54** y factores
  **4.97 / 4.98 / 4.99**) y enseguida crea otra con los valores que había. La limpieza borra las versiones marca
  **cerradas** y sin cotizaciones (tienen que coincidir los cuatro valores; nunca toca una versión real). Si newman
  se cortara antes de restaurar y la vigente fuera la marca, la limpieza crea una versión nueva con los valores de
  la última versión real. Queda en el historial una versión por ejecución con los **mismos** valores que la
  vigente anterior (no se puede evitar sin editar versiones, que nunca se editan).
- **Pagos (4.4):** borra los pagos de los pedidos de los clientes de prueba **antes** que sus pedidos y, después de
  confirmar, sus **comprobantes privados**. La carpeta «Pagos» **nunca sobrescribe** una configuración de pagos existente:
  si no hay ninguna, crea una **ficticia** (titular `[newman] …` y cuenta `0000000000`) y la limpieza la borra. Solo se
  borra si se cumplen las dos marcas; una configuración real nunca se toca.

No hay ningún endpoint HTTP para borrar usuarios: no es un requisito del DERCAS y sería una superficie de
ataque innecesaria. La limpieza es una herramienta de desarrollo que vive en `scripts/` (fuera de `src/` y de
`dist/`) y solo se ejecuta desde la terminal con acceso a la base de datos.

## Integración continua (GitHub Actions)

El flujo [`.github/workflows/ci.yml`](.github/workflows/ci.yml) se ejecuta en cada push a `develop` y `main`
y en cada pull request, en `ubuntu-latest` con **Node.js 24 LTS** y un servicio **PostgreSQL 17**:

1. `npm ci` (con caché de npm). Los scripts de instalación permitidos están en `allowScripts`
   (`esbuild`, `prisma`, `@prisma/engines`); el `postinstall` genera el cliente de Prisma y un paso lo comprueba.
2. Crea `creafacil_test` y aplica las migraciones en las dos bases de datos (`prisma migrate deploy`).
3. `lint`, `typecheck`, `format:check` y `build`.
4. `test:coverage` (sube el informe `cobertura` como artefacto).
5. Arranca el servidor compilado (`npm start`), espera a `/health`, ejecuta `db:seed` y la colección de
   Postman con newman (informe JUnit como artefacto `newman`). Si algo falla, sube `servidor.log`.
6. Ejecuta `db:limpiar-pruebas` (primero con `--simular`) aunque newman falle, y comprueba con `psql` que no
   queda ningún cliente `@newman.creafacil.test` y que la administradora sigue. La BD de la CI es efímera, pero
   así se ejecuta de verdad el comando y se verifica que solo borra datos de prueba.

Las variables de la CI son **de prueba** (no hay secretos reales). La CI fija `LOGIN_MAX_INTENTOS=1000`
para que newman no se bloquee y pasa a newman las credenciales de prueba de la administradora con
`--env-var adminEmail=… --env-var adminPassword=…` (los entornos versionados no llevan la contraseña). Los resultados se ven en la pestaña
**Actions** del repositorio y en el badge del inicio de este README.

## Ramas

- `main`: versiones estables.
- `develop`: integración. Todo cambio entra por Pull Request desde `feature/*`, `fix/*` o `refactor/*`.
