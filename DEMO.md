# Demostración de CreaFácil

Guía para presentar CreaFácil: qué hace hoy, qué falta, cómo mostrarlo, un guion de 5–7 minutos,
cómo arrancarlo desde cero y qué hacer si algo falla.

## a) Qué hace CreaFácil hoy

**App del cliente** (`CreaFacil_Frontend`, Android y web)

- Registro e inicio de sesión del cliente (RF-01).
- Catálogo de servicios por categorías, con portada y precio «desde» (RF-03).
- Ficha de cada servicio con descripción, materiales habituales y galería de fotos (RF-04).
- Botón de contacto por WhatsApp con el negocio (sin chat propio).
- Pedir cotización: elige complejidad, cantidad, medidas y materiales y ve el estimado calculado por el servidor (RF-06, RF-07).
- Mis cotizaciones: lista, detalle y botones Aceptar o Rechazar cuando la administradora la envía (RF-09).

**Panel de la administradora** (`CreaFacil_AdminWeb`, navegador)

- Inicio de sesión solo para la administradora (RF-02).
- Categorías: crear, editar, activar y desactivar (RF-22).
- Servicios: crear, editar, activar y desactivar, con sus materiales habituales (RF-05).
- Materiales con su precio (RF-08).
- Fotos de cada servicio: subir, ordenar (la primera es la portada) y borrar.
- Precios: tarifa por hora y factores de complejidad, con historial de versiones (RF-08).
- Receta de cada servicio: horas y cantidades, con el estimado del servidor en baja, media y alta (RF-08).
- Cotizaciones: lista con filtro por estado, desglose y «Enviar con precio final» (RF-09, RF-11).

**Servidor y API** (`CreaFacil_Backend`)

- Fotos procesadas al subirlas (tamaño reducido, sin datos de ubicación) y guardadas en Cloudinary.
- Configuración de precios: costo por hora de mano de obra y factor de complejidad BAJA, MEDIA y ALTA (RF-08).
- Receta de cada servicio: horas de mano de obra y cantidades de materiales de referencia (RF-08).
- Cálculo de la cotización estimada: (materiales + mano de obra) × factor de complejidad (RF-07).
- Cotizaciones guardadas: el cliente ve solo el «Estimado»; la administradora ve el desglose completo (RN-01, RN-05).
- Estados de la cotización: pendiente → enviada (con precio final) → aceptada o rechazada (RF-09, RF-11, RF-12).

## b) Qué NO está hecho todavía (no mostrarlo)

- Convertir una cotización aceptada en pedido.
- Solicitudes con fotos de referencia.
- Pedidos, agenda y avisos de cruce de fechas.
- Notificaciones.
- Reportes y PDF.
- Pagos en línea (fuera de alcance del proyecto).

> **Aviso:** las recetas de «Piñata personalizada de cumpleaños», «Piñata de números» y
> «Manualidades en Foami» tienen horas y cantidades **PROVISIONALES DE PRUEBA**. No son valores
> de la dueña del negocio y deben confirmarse con ella. Para dejarlas vacías otra vez, ver
> «Si algo falla».

## Recorrido en pantallas (presentación)

Es el flujo principal completo, sin Postman. Antes de empezar, arranca todo con los comandos del
apartado e). Usa una cuenta de cliente **nueva** para la demo: nombre que empiece por `[newman] `
(por ejemplo «[newman] Ana Demo») y correo terminado en `@newman.creafacil.test`. Así, al terminar,
`npm run db:limpiar-pruebas` borra esa cuenta y su cotización sin tocar los datos reales.

| Paso | Dónde                                              | Qué hago                                                                                                                                                                                                   | Qué digo                                                                                                                                                     |
| ---- | -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1    | App (`http://localhost:5000`)                      | Abro **Explorar el catálogo**, elijo una categoría y abro **Piñata de números**; paso las fotos.                                                                                                           | «El cliente ve los servicios con fotos, materiales y un precio “desde”. Así ya no tiene que preguntar lo mismo por WhatsApp.»                                |
| 2    | App · ficha → **Pedir cotización**                 | Elijo complejidad **Baja**, cantidad **1** y pulso **Calcular estimado** (sale **$ 10,30**). Pulso **Enviar solicitud de cotización**, creo la cuenta `[newman]`, escribo los detalles del diseño y envío. | «El servidor calcula un estimado con la receta, la mano de obra y la complejidad. Es aproximado: queda **pendiente** hasta que la dueña confirme el precio.» |
| 3    | Panel (`http://localhost:5001`) · **Cotizaciones** | Inicio sesión como administradora, filtro por **Pendiente**, abro la cotización recién creada, muestro el desglose y pulso **Enviar con precio final** (dejo 10.30 o escribo otro valor) → **Enviada**.    | «La administradora ve el desglose: materiales, mano de obra y factor. Ella decide el precio final; los precios quedan guardados aunque luego cambien.»       |
| 4    | App · **Mis cotizaciones** (botón en el inicio)    | Recargo, abro la cotización («Lista para responder», «Precio confirmado por la administradora») y pulso **Aceptar** → **Aceptada**.                                                                        | «El cliente recibe el precio confirmado y decide. Al aceptarla, el siguiente paso será convertirla en pedido y planificar la fecha.»                         |

Al terminar, en la terminal del backend: `npm run db:limpiar-pruebas`.

> No uses las cotizaciones de ejemplo ya existentes para enviar o aceptar: deben quedarse como están.

## c) Cómo mostrarlo

### Pantallas

1. **App del cliente** (`http://localhost:5000`): registro, catálogo, ficha con fotos, WhatsApp, pedir cotización y Mis cotizaciones.
2. **Panel** (`http://localhost:5001`): inicio de sesión, categorías, servicios, materiales, fotos, precios, recetas y cotizaciones.

El recorrido completo paso a paso está en «Recorrido en pantallas (presentación)».

Los comandos para abrirlas están en el apartado e).

### Colección «Demo» de Postman (las cotizaciones)

Archivo: `postman/CreaFacil-Demo.postman_collection.json`. Son 10 peticiones que se ejecutan en orden,
y cada una guarda lo que necesita la siguiente:

| N.º | Petición                                | Qué se ve                                                                    |
| --- | --------------------------------------- | ---------------------------------------------------------------------------- |
| 1   | Iniciar sesión como administradora      | Token de la administradora                                                   |
| 2   | Registrar el cliente de demostración    | «[newman] Cliente Demo» con un correo nuevo; ya queda con la sesión iniciada |
| 3   | Ver el catálogo público                 | Categorías y servicios activos                                               |
| 4   | Ver la ficha de la piñata con sus fotos | «Piñata personalizada de cumpleaños», precio «desde» y fotos                 |
| 5   | Ver la configuración de precios vigente | Costo por hora y factores de complejidad                                     |
| 6   | El cliente pide una cotización          | Piñata, complejidad MEDIA, 1 unidad → `PENDIENTE` y estimada                 |
| 7   | El cliente ve su cotización             | Solo el «Estimado», sin desglose                                             |
| 8   | La administradora ve el desglose        | Materiales, mano de obra, factor, total y versión de precios                 |
| 9   | La administradora la envía              | Precio final = valor estimado → `ENVIADA`                                    |
| 10  | El cliente la acepta                    | `ACEPTADA`                                                                   |

**Importarla en Postman**

1. Postman → **Import** → elige `postman/CreaFacil-Demo.postman_collection.json`.
2. Importa también `postman/demo.postman_environment.example.json` (entorno «CreaFácil · Demo (ejemplo)»).
3. En ese entorno, escribe `adminEmail` y `adminPassword` (los de tu `.env`) **solo en la columna
   «Current value»**. Esa columna no se exporta ni se sube. **Nunca** guardes la contraseña en el archivo.
4. Selecciona el entorno arriba a la derecha.
5. La URL de la API es la variable de colección `baseUrl` (por defecto `http://localhost:3000/api/v1`).
6. Ejecuta las peticiones **en orden** (o **Run collection**).

**Ejecutarla entera desde la terminal**

```powershell
npm run demo:postman
```

Lee `ADMIN_EMAIL` y `ADMIN_PASSWORD` del `.env` sin mostrarlos, ejecuta las 10 peticiones con newman y,
al terminar, borra el cliente de demostración y su cotización (`npm run db:limpiar-pruebas`).
Para otra URL: `npm run demo:postman -- --env-var baseUrl=http://localhost:3100/api/v1`.

## d) Guion de 5–7 minutos

| Minuto | Qué hago                                  | Qué digo                                                                                                                                  |
| ------ | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 0:00   | Muestro la portada de la app              | «CreaFácil ayuda a un negocio de manualidades a atender a sus clientes sin responder siempre lo mismo por WhatsApp.»                      |
| 0:45   | App: me registro o inicio sesión          | «El cliente crea su cuenta con su correo; la contraseña se guarda cifrada.»                                                               |
| 1:15   | App: recorro el catálogo y abro la piñata | «Aquí ve los servicios por categoría, las fotos, los materiales y un precio “desde”.»                                                     |
| 2:00   | App: pulso WhatsApp                       | «Si quiere hablar con la dueña, la app abre WhatsApp. No reemplaza la conversación.»                                                      |
| 2:30   | Panel: inicio sesión y abro Servicios     | «La administradora gestiona categorías, servicios, materiales con precio y fotos.»                                                        |
| 3:15   | Panel: subo o reordeno una foto           | «Las fotos se reducen solas, se les quita la ubicación y se guardan en la nube.»                                                          |
| 3:45   | Postman: peticiones 1 a 5                 | «Ahora, por la API: la administradora entra, el cliente se registra, ve el catálogo, y la tarifa por hora y los factores de complejidad.» |
| 4:30   | Postman: peticiones 6 y 7                 | «El cliente pide una cotización. El servidor calcula el estimado y el cliente solo ve el total “estimado”.»                               |
| 5:15   | Postman: petición 8                       | «La administradora ve el desglose: materiales, mano de obra y factor. Ella decide el precio final.»                                       |
| 5:45   | Postman: peticiones 9 y 10                | «Ella la envía con el precio confirmado y el cliente la acepta.»                                                                          |
| 6:15   | Cierre                                    | «Lo siguiente es llevar la cotización a las pantallas, y después pedidos, agenda y notificaciones.»                                       |

## e) Arranque desde cero

Antes de empezar, **PostgreSQL debe estar encendido** (servicio `postgresql-x64-17`).

**Terminal 1 · Backend**

```powershell
cd C:\Proyectos\CreaFacil\CreaFacil_Backend
git switch develop
git pull
npm install
npm run dev
```

Espera el mensaje «CreaFácil API escuchando en http://localhost:3000/api/v1».

**Terminal 2 · App del cliente**

```powershell
cd C:\Proyectos\CreaFacil\CreaFacil_Frontend
git switch develop
git pull
flutter pub get
flutter run -d chrome --web-port 5000 --dart-define=API_URL=http://localhost:3000/api/v1 --dart-define=WHATSAPP_NUMERO=<número>
```

Sin `WHATSAPP_NUMERO`, el botón de WhatsApp aparece deshabilitado.

**Terminal 3 · Panel**

```powershell
cd C:\Proyectos\CreaFacil\CreaFacil_AdminWeb
git switch develop
git pull
flutter pub get
flutter run -d chrome --web-port 5001 --dart-define=API_URL=http://localhost:3000/api/v1
```

Los puertos 5000 (app) y 5001 (panel) son obligatorios: la API solo acepta esos dos orígenes.

**Postman:** abre la colección «Demo» con el entorno seleccionado (apartado c).

### Si algo falla

| Problema                                                                       | Solución                                                                                                                          |
| ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| Puerto ocupado (3000, 5000 o 5001)                                             | Cierra la terminal anterior o busca el proceso: `Get-NetTCPConnection -LocalPort 3000` y luego `Stop-Process -Id <OwningProcess>` |
| PostgreSQL apagado (la API no arranca o `/health` dice error de base de datos) | Abre **Servicios** de Windows y arranca `postgresql-x64-17`, o ejecuta `Start-Service postgresql-x64-17` como administradora      |
| «Tu sesión ha expirado» o 401 en Postman                                       | El token dura 8 horas: vuelve a ejecutar la petición 1 (y la 2 para el cliente)                                                   |
| Sin internet / Cloudinary no responde al subir fotos                           | En el `.env` cambia `ALMACENAMIENTO_FOTOS=local` y reinicia `npm run dev`. Las fotos nuevas se guardarán en `uploads/`            |
| 429 al calcular cotizaciones                                                   | Hay un límite de cálculos por minuto. Espera 1 minuto y repite                                                                    |
| Quedaron datos de la demo                                                      | `npm run db:limpiar-pruebas` (borra solo los datos `[newman]` de prueba)                                                          |
| Volver a dejar vacías las recetas provisionales                                | Con el backend encendido: `node C:\Users\USUARIO\AppData\Local\Temp\opencode\demo\revertir-recetas.mjs`                           |

## f) Cotizaciones de ejemplo

Hay 3 cotizaciones reales de ejemplo en la base de datos, creadas por la API con clientes de prueba y
calculadas con la configuración de precios vigente (5.00 por hora; factores 1.00 / 1.25 / 1.50):

| Cliente                | Servicio                           | Complejidad | Cantidad | Materiales | Mano de obra               | Factor | Estimado | Precio final | Estado    |
| ---------------------- | ---------------------------------- | ----------- | -------- | ---------- | -------------------------- | ------ | -------- | ------------ | --------- |
| maria.lopez@prueba.com | Piñata personalizada de cumpleaños | MEDIA       | 1        | 5.90       | 2.00 h × 1 × 5.00 = 10.00  | 1.25   | 19.88    | —            | PENDIENTE |
| demo1@prueba.com       | Piñata de números                  | BAJA        | 2        | 9.60       | 2.00 h × 2 × 5.00 = 20.00  | 1.00   | 29.60    | 29.60        | ENVIADA   |
| maria.lopez@prueba.com | Manualidades en Foami              | MEDIA       | 20       | 12.80      | 0.75 h × 20 × 5.00 = 75.00 | 1.25   | 109.75   | 109.75       | ACEPTADA  |

Mano de obra = horas por unidad × cantidad × costo por hora. Total = (materiales + mano de obra) × factor.

### Ejemplo de RN-02: el precio de una cotización no cambia

Después de crear estas cotizaciones se ajustaron las horas de las recetas, porque el precio «Desde» de
cada servicio ya incluye mano de obra y materiales y el estimado con complejidad BAJA debe quedar cerca
de él. Las cotizaciones de «Piñata de números» (29.60) y «Manualidades en Foami» (109.75) se calcularon
con las horas **anteriores** (2 h y 0,75 h) y **no cambian**: guardan la versión de precios, las horas y
los precios unitarios usados al cotizar (RN-02). Con las horas nuevas saldrían 20.60 y 84.75.

Recetas actuales y estimado con complejidad BAJA y 1 unidad:

| Servicio                           | Horas | Materiales | Mano de obra | Estimado | «Desde» |
| ---------------------------------- | ----- | ---------- | ------------ | -------- | ------- |
| Piñata personalizada de cumpleaños | 2     | 5.90       | 10.00        | 15.90    | 15.00   |
| Piñata de números                  | 1.1   | 4.80       | 5.50         | 10.30    | 10.00   |
| Manualidades en Foami              | 0.5   | 0.65       | 2.50         | 3.15     | 3.00    |

> Las recetas usadas son **provisionales de prueba** (no son de la dueña del negocio) y deben confirmarse
> con ella. Para dejarlas vacías otra vez:
> `node C:\Users\USUARIO\AppData\Local\Temp\opencode\demo\revertir-recetas.mjs`

El cálculo redondea cada material a centavos antes de sumar. Por eso los materiales de «Manualidades en
Foami» suman 0.65 y no 0.64.

La cotización que se crea **en vivo** durante la demo es del cliente «[newman] Cliente Demo» y se borra
con `npm run db:limpiar-pruebas`. Esa limpieza **no toca** estas 3 cotizaciones ni ningún dato real.
