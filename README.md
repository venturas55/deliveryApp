
## Direcciones y geocodificación

El checkout y **Mi cuenta** requieren seleccionar una sugerencia del buscador de
direcciones. El servidor consulta el geocodificador configurado y guarda la
dirección estructurada, coordenadas y `place_id`; una cadena escrita manualmente
no se acepta como dirección definitiva. El piso/puerta y las instrucciones se
guardan aparte y nunca se usan para calcular coordenadas.

Se usa Geoapify Geocoding server-side. Configura `GEOAPIFY_API_KEY` en `.env`;
puedes obtener una clave en https://myprojects.geoapify.com/.
# Pizzería Delivery Platform — V0.2

Esta versión evoluciona el MVP hacia una pequeña plataforma profesional/multi-restaurante.

## Incluye

- Node.js + Express
- MariaDB
- Multi-restaurante a nivel de datos (`restaurants`)
- Usuarios administradores con JWT + bcrypt
- Menú por restaurante
- Categorías, orden y activación de productos
- Zonas de reparto
- Pedidos transaccionales
- Historial de eventos de cada pedido
- Panel protegido
- Seguimiento privado del pedido
- Rate limiting
- Helmet
- Proveedor de reparto desacoplado
- Mock delivery para desarrollo
- Uber Direct y Glovo On-Demand configurables por restaurante
- Just Eat JET Go configurable por restaurante
- Credenciales de reparto cifradas con AES-256-GCM
- Cotización simultánea, selección de proveedor y webhooks autenticados

## Instalación

1. Crear BD desde cero:

```bash
mysql -u root -p < schema.sql
```

`schema.sql` es autosuficiente para una instalación nueva o una reconstrucción:
elimina y crea `deliveryapp`, y después crea todas las tablas, columnas, índices
y datos demo. **Es destructivo** y no necesitas ejecutar `npm run migrate` después.
Las migraciones siguen disponibles únicamente para actualizar instalaciones que
ya contienen datos.

Haz una copia de seguridad antes de ejecutarlo si la base actual contiene datos.
Las migraciones siguen disponibles únicamente para actualizar instalaciones que
ya contienen datos sin eliminarlos.

2. Copiar configuración:

```bash
cp .env.example .env
```

3. Cambiar al menos:

- DB_*
- ADMIN_EMAIL
- ADMIN_PASSWORD
- JWT_SECRET
- DELIVERY_CREDENTIALS_KEY: clave base64 de 32 bytes para cifrar credenciales

Genera la clave con `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
y copia el resultado en `DELIVERY_CREDENTIALS_KEY` dentro de `.env`. No la guardes
en Git ni la cambies después de cifrar credenciales sin un procedimiento de rotación.

4. Instalar:

```bash
npm install
```

5. Arrancar:

```bash
npm start
```

6. Crear el primer administrador:

```bash
curl -X POST http://localhost:7007/api/setup-admin
```

El endpoint lee `ADMIN_EMAIL` y `ADMIN_PASSWORD` desde `.env` y crea el
administrador para el restaurante seleccionado por ID. En Windows PowerShell puedes usar:

```powershell
Invoke-RestMethod -Method Post -Uri http://localhost:7007/api/setup-admin -ContentType "application/json" -Body "{}"
```

Después entra en `http://localhost:7007/admin/login` con ese email y contraseña.
Cuando el acceso funcione, añade esta variable a `.env` y reinicia el servidor:

```env
SETUP_DISABLED=true
```

Así `/api/setup-admin` queda deshabilitado y no puede volver a utilizarse para
crear administradores. Si el email ya existe, el endpoint no cambia la contraseña
y devuelve que el administrador ya está creado.

Luego acceder a:

- Tienda: `/`
- Seguimiento: `/tracking.html?id=1`
- Administración: `/admin.html`

## Renderizado del servidor

Todas las pantallas llegan como HTML completo generado por Handlebars. La carta,
el carrito, los pedidos, los formularios de cuenta y el panel del restaurante
funcionan con enlaces y formularios nativos, sin JavaScript del navegador.

- `src/views/client/`: carta, login, cuenta, historial y seguimiento.
- `src/views/admin/`: login, pedidos, detalle, artículos y confirmación de borrado.
- `src/views/partials/`: cabecera, navegación y campo CSRF compartidos.
- `src/views/layouts/main.handlebars`: estructura general de las páginas.
- `src/routes/pages.js`: contexto y montaje de las vistas.
- `src/routes/client-pages.js`: carta, carrito, cuenta y pedidos del cliente.
- `src/routes/admin-pages.js`: acceso y formularios de gestión del restaurante.
- `src/controllers/`: operaciones compartidas entre páginas y API; mantienen las
  mismas validaciones, transacciones y restricciones por cuenta/restaurante.
- `src/routes/api.js`, `admin.js`, `clients.js`, `customer-auth.js`: API JSON
  existente, compatible con sus tokens Bearer.
- `src/services/web-session.js`: cookies de sesión, carrito firmado y protección CSRF.
- `public/page-behavior.js`: confirmación y prevención de doble envío, actualización
  de páginas de pedidos cada cinco segundos si no se está editando un formulario.
- `public/google-login.js`: integración opcional con el SDK de Google. No genera
  vistas de la aplicación; Google necesita JavaScript para su botón oficial.

Las sesiones web de cliente y administrador se guardan por separado en cookies
`HttpOnly`, `SameSite=Lax` y `Secure` en producción. No se usan tokens del navegador
almacenados en `localStorage`. Todos los formularios POST incluyen un token CSRF.
Las sesiones anteriores de `localStorage` requieren volver a iniciar sesión.
El carrito solo guarda identificadores y cantidades en una cookie firmada;
los precios y la disponibilidad siempre se calculan desde la base de datos.

Rutas de cliente: `/`, `/client/login`, `/client/account`, `/client/orders` y
`/tracking?id=...`. Rutas de restaurante: `/admin/login`, `/admin/orders`,
`/admin/orders/:id` y `/admin/products`. Se conservan los alias `/index.html`,
`/admin.html`, `/admin` y `/tracking.html`. Las pantallas privadas redirigen al
login correspondiente cuando falta su sesión. La identidad del restaurante es
estable y la navegación marca la sección activa.

Después de actualizar, reinicia `npm start` e inicia sesión de nuevo.
Esta migración de vistas no cambia la base de datos ni requiere nuevas dependencias.
Sin JavaScript, utiliza el enlace de actualización o recarga para ver nuevos estados.

## Cuentas de clientes y acceso con Google

Para una base de datos existente, ejecuta `npm run migrate` una vez antes de
arrancar esta versión. Es idempotente: crea `customers` y añade `orders.customer_id`
sin borrar pedidos. Las instalaciones nuevas también incluyen estos cambios en
`schema.sql`. En este entorno de desarrollo ya se ha aplicado la migración.

La sesión de la API móvil usa access tokens HS256 de 30 minutos y refresh tokens
aleatorios de 30 días, guardados en `auth_refresh_tokens` únicamente como hashes.
`POST /api/auth/refresh` rota la sesión y `POST /api/auth/logout` revoca el refresh
token. El login/register de cliente y Google nativo también emiten ambos tokens;
`POST /api/auth/login` hace lo mismo para administradores. Ejecuta `npm run migrate`
para crear la tabla `auth_refresh_tokens` en bases existentes. Las cookies de la
sesión web mantienen su comportamiento actual.

- `/client/login`: registro con nombre, email y contraseña, e inicio de sesión.
- `/`: carta pública; confirmar un pedido requiere una cuenta de cliente.
- `/client/orders`: pedidos en curso e historial del cliente autenticado.
- `/client/account`: nombre, teléfono, dirección habitual e indicaciones de entrega.
- `/tracking?id=...`: detalle y seguimiento privado, actualizado cada cinco segundos.

La navegación común está en `src/views/partials/client/navigation.handlebars`.
La migración `002-customer-profile.sql`, incluida en `npm run migrate`, añade
teléfono, dirección e indicaciones a las cuentas existentes. Ya se ha aplicado
en este entorno. La tienda rellena el formulario con estos datos; los cambios
realizados en el pedido afectan solo a esa entrega. Para cambiar los valores
habituales, utiliza **Mi cuenta**. El email de acceso se muestra como solo lectura.
La API de pedidos también usa el perfil cuando se omiten los campos de entrega.
Cada pedido conserva una copia de sus datos, aunque el cliente cambie su cuenta.
Las sesiones de cliente y administrador son independientes. El carrito se conserva al ir a iniciar sesión; después se muestran los datos guardados en la cuenta. Los pedidos antiguos
sin cuenta siguen disponibles para el restaurante, pero no se asignan a clientes
automáticamente. La antigua API `/api/orders/:id/public` también requiere ahora
la sesión del propietario; ya no permite consultar pedidos ajenos por su número.

Para habilitar **Continuar con Google**:

1. Crea un cliente OAuth de tipo **Aplicación web** en Google Cloud / Google Auth
   Platform y configura la pantalla de consentimiento (y usuarios de prueba si procede).
2. Añade `http://localhost:7007` a los **Orígenes autorizados de JavaScript**.
   Añade el dominio HTTPS correspondiente al publicar la aplicación.
3. Copia su identificador en `.env`: `GOOGLE_CLIENT_ID=...apps.googleusercontent.com`.
4. Reinicia el servidor. El botón aparecerá en `/client/login`.

Este flujo utiliza Google Identity Services con respuesta JavaScript: no requiere
un secreto de cliente ni una ruta de redirección OAuth. El servidor verifica la
firma, audiencia y caducidad del ID token con la biblioteca oficial y comprueba
un nonce de la sesión de acceso. Google puede pedir selección de cuenta o
consentimiento; no se entra sin la autorización del usuario. Si el correo ya
está registrado con contraseña, se exige usar ese método, sin vinculación automática.
Sin `GOOGLE_CLIENT_ID`, el registro y acceso por contraseña siguen funcionando.
Configuración oficial: https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid

Las pruebas cubren registro, login, separación de roles, privacidad de pedidos y
rechazo de credenciales Google inválidas. La prueba real con Google requiere
configurar un cliente OAuth y usar el botón en un navegador.

## Proveedores de reparto

El administrador configura cada proveedor por separado en `/admin/providers`.
La configuración pertenece al restaurante autenticado; activar Uber no activa
Glovo. Los secretos se cifran con AES-256-GCM usando `DELIVERY_CREDENTIALS_KEY`,
que debe ser una clave base64 de exactamente 32 bytes y debe vivir en el entorno
o en un gestor de secretos, nunca en MariaDB.

Uber usa OAuth `client_credentials` con el scope `eats.deliveries` y las rutas
oficiales de Direct para quotes y deliveries. Glovo y Just Eat JET Go conservan
la URL base y las rutas contratadas por restaurante: sus adapters no inventan
endpoints de creación.
La cotización consulta en paralelo los proveedores activos y permite elegir uno
antes de solicitar el reparto. Los webhooks se reciben en
`/api/webhooks/delivery/:provider/:restaurantId` con firma HMAC en
`x-delivery-signature`.

Para completar pruebas locales sin esperar a un repartidor real, define
`DELIVERY_SIMULATION=true` y reinicia el servidor. En un pedido Uber solicitado
aparecerán los botones **Simular asignación**, **Simular recogida** y
**Simular entrega**. Son acciones internas del panel del restaurante: reutilizan
la aplicación de estados y evidencias, pero no llaman a Uber ni sustituyen un
webhook real. No actives esta variable en producción.

Para Uber, la verificación QR de recogida se envía siempre cuando se solicita el
reparto. La verificación QR de entrega es opt-in: en la configuración de Uber,
selecciona **QR del cliente** solo si el contrato de Uber Direct de la cuenta
admite `dropoff_verification`. El cliente verá un QR privado durante el estado
`out_for_delivery`; el resultado del escaneo llega por webhook o por la
sincronización manual. Los códigos no se incluyen en la API JSON del cliente.

## Gestión de artículos

Desde el panel, abre **Gestionar artículos** (`/admin/products`). Puedes crear,
listar, editar y eliminar artículos de tu restaurante, con nombre, descripción,
categoría, precio en euros, orden dentro de la categoría y disponibilidad.
**Ocultar/Publicar** permite retirar temporalmente un artículo sin eliminarlo.
Los cambios se muestran al volver a cargar la tienda. Eliminar un artículo
requiere confirmación y conserva el nombre y precio registrados en pedidos anteriores.

La API protegida utiliza `GET/POST /api/admin/products` y
`PATCH/DELETE /api/admin/products/:id`. Los precios se envían en céntimos enteros;
`PATCH` admite cambios parciales. Todas las operaciones se limitan al restaurante
del administrador autenticado. No hace falta modificar el esquema de MariaDB.

## Circuito completo con reparto simulado

El listado de pedidos permite filtrar por **Todos**, **Pendientes** (sin aceptar),
**En curso** (aceptados, en preparación, listos o en reparto), **Entregados** y
**Cancelados**. La selección se guarda en la URL y se respeta al actualizar la página. Cada
filtro muestra hasta los 200 pedidos más recientes del restaurante.

Configura `DELIVERY_PROVIDER=mock` en `.env` y reinicia el servidor.
No requiere cambios en el esquema de la base de datos.

1. Crea un pedido desde la tienda (`/`).
2. En `/admin.html`, pulsa **Aceptar pedido**, **Preparar pedido** y **Marcar listo**.
3. Pulsa **Consultar reparto** para ver el coste y el tiempo estimado. La oferta
   es válida durante cinco minutos; una nueva consulta sustituye a la anterior.
4. Pulsa **Confirmar reparto**. El pedido pasa a buscar repartidor.
5. Usa **Simular asignación**, **Simular recogida** y **Simular entrega**, en ese orden.
6. Abre **Gestionar pedido** para ver el contenido y el historial. El cliente
   consulta su seguimiento privado desde **Mis pedidos**.

La simulación avanza manualmente desde el panel, sin contratar ningún servicio
externo. El tiempo mostrado es orientativo y no activa un temporizador.
Los estados y eventos se guardan en MariaDB y se conservan al reiniciar.
Se puede cancelar antes de solicitar el reparto. Los pedidos entregados o
cancelados no se pueden reabrir. El coste cotizado del proveedor se registra en
el historial y no modifica el importe que ya pagará el cliente.

### Prueba de integración

Con MariaDB disponible y el esquema importado, ejecuta `npm test`.
La prueba inicia su propio servidor con el proveedor simulado, crea un restaurante
temporal y elimina sus datos al terminar. Comprueba la entrega completa, el
seguimiento público, la cancelación, el aislamiento por restaurante, la caducidad
de ofertas y el rechazo de duplicados y transiciones fuera de orden.

## Seguridad

`/api/setup-admin` está pensado únicamente para el bootstrap inicial. Después de crear el administrador, añadir:

`SETUP_DISABLED=true`

y reiniciar.

En producción se recomienda poner nginx delante con HTTPS, usar una contraseña larga y aleatoria para `JWT_SECRET`, restringir el panel y configurar copias de seguridad de MariaDB.

## Próximos módulos

1. Imágenes de productos desde el panel.
2. Gestión de zonas/CP.
3. Horarios y festivos.
4. Pago online.
5. Dirección estructurada + geocodificación.
6. Webhooks reales del proveedor de reparto.
7. Multi-tenant completo: cada restaurante con usuarios, branding, dominio/subdominio y credenciales de reparto independientes.
8. Notificaciones SMS/WhatsApp/email.
9. PWA instalable en móvil/tablet.

## Verificación del renderizado

`npm test` comprueba las APIs y los formularios sin ejecutar JavaScript del cliente:
login, permisos, CSRF, HTML escapado, datos precargados, carrito, checkout,
historial, CRUD del restaurante y cierre independiente de ambas sesiones.
Requiere MariaDB configurado con `schema.sql` y las migraciones aplicadas.
Los datos de prueba se eliminan al terminar. El botón de Google necesita sus
credenciales reales y comprobación interactiva en navegador.

## Prueba rápida de Glovo LaaS API

Se ha añadido una prueba mínima y separada de la integración Glovo en `src/delivery/glovo.js` y `scripts/test-glovo.js`.

La prueba hace únicamente:

1. `POST /oauth/token` con `grantType=client_credentials`.
2. `GET /v2/laas/addresses` para comprobar autenticación y ver los `addressBook` disponibles.
3. Si existe `GLOVO_ADDRESS_BOOK_ID`, solicita una cotización mediante `POST /v2/laas/quotes`.

**No crea ningún pedido/reparto real.**

Esta prueba independiente no forma parte de la configuración normal del
restaurante. Si necesitas ejecutarla, proporciona temporalmente estas variables
solo para ese proceso (PowerShell: `$env:NOMBRE=valor`), sin guardarlas en `.env`:

```env
GLOVO_API_BASE_URL=<URL DE STAGING O PRODUCCION INDICADA POR GLOVO>
GLOVO_CLIENT_ID=
GLOVO_CLIENT_SECRET=
GLOVO_ADDRESS_BOOK_ID=
GLOVO_TEST_ADDRESS=Carrer de Colón 20, Valencia, Spain
GLOVO_TEST_LAT=39.4699
GLOVO_TEST_LNG=-0.3763
GLOVO_TEST_DETAILS=Prueba API
```

Ejecuta:

```bash
npm install
npm run glovo:test
```

O pasando una dirección directamente:

```bash
npm run glovo:test -- "Carrer de Colón 20, Valencia, Spain"
```

La API de Glovo documenta OAuth 2.0, `POST /oauth/token`, `POST /v2/laas/quotes` y el uso obligatorio de `addressBook` para el pickup en las cotizaciones. La cotización no crea el reparto y tiene una validez limitada.

## Avisos sonoros de pedidos

En `/admin/orders`, los avisos están activos por defecto. Si el navegador bloquea el audio automático, un clic o una pulsación de teclado permite habilitarlo; los avisos pendientes se reproducen entonces. Consulta cada cinco segundos, independientemente del filtro seleccionado. Los pedidos en efectivo avisan al entrar (tres notas); los de tarjeta online, wallets y tarjeta al entregar avisan con otro tono (cuatro notas) solo cuando constan como pagados. También detecta el pago de un pedido pendiente anterior a la apertura de la pantalla. Los pagos ya confirmados al abrir la página no avisan; cada evento se reproduce una sola vez por sesión de página y los avisos de una misma consulta suenan consecutivamente. Pedidos cancelados y tarjetas pendientes, fallidas o reembolsadas no generan nuevos avisos.

Mantener esta pestaña abierta. La lista se actualiza sin recargar el documento para conservar el permiso de audio; no se reemplaza mientras se edita un formulario. Al navegar o recargar, los avisos vuelven a estar activos por defecto; el navegador puede exigir otra interacción. El navegador puede retrasar las consultas en segundo plano o suspender el audio con el dispositivo bloqueado. Cada pestaña activada emite su propio aviso. El botón **Silenciar avisos** detiene el sonido.

## SEO

Configura `PUBLIC_URL` con el origen público definitivo, por ejemplo `https://restaurante.example`, sin rutas, parámetros ni credenciales. Se reutiliza para canonical, imágenes sociales y sitemap; nunca se toma el dominio del encabezado Host. Si falta o es inválido, las páginas llevan `noindex` y `/sitemap.xml` devuelve 503.

La página pública `/eliminar-cuenta` permite solicitar por correo la eliminación de la cuenta de Massa e fuoco sin iniciar sesión. Antes de declarar esta URL en Google Play, completa el correo legal del restaurante y configura `ACCOUNT_DELETION_RESPONSE_PERIOD`, `ACCOUNT_DELETION_RECORDS_PERIOD` y `ACCOUNT_DELETION_BACKUPS_PERIOD` con los plazos reales, sus fechas de inicio y los motivos de conservación. El equipo debe atender el buzón, verificar la identidad, ejecutar la supresión de los datos no sujetos a conservación y confirmar el resultado. La página no ejecuta una eliminación automática. Comprueba la URL desplegada y el canal de atención; Google Play exige además una opción para iniciar la eliminación desde la aplicación.

La página pública `/eliminar-datos` permite solicitar por el mismo correo la eliminación de datos concretos o de todos los datos prescindibles sin cerrar la cuenta. El equipo debe verificar la identidad, respetar las categorías solicitadas, mantener el acceso a la cuenta y confirmar los datos eliminados o conservados. Reutiliza los mismos plazos y la advertencia sobre copias de seguridad pendientes de confirmar. Es un procedimiento manual; la página no modifica la base de datos ni envía correos desde el servidor. Publica esta URL en el campo opcional de eliminación de datos de Google Play únicamente después de desplegarla y comprobar el buzón y los plazos.

La carta, los productos activos del restaurante y las páginas legales incluyen título, descripción y canonical. `/index.html` redirige con 301 a `/`. El sitemap se genera desde los productos activos; no incluye cuentas, pedidos, pagos ni administración. Estas rutas reciben `X-Robots-Tag: noindex, follow`, y las vistas privadas también incluyen la etiqueta meta correspondiente. `robots.txt` permite rastrear para que el buscador pueda leer `noindex`; esto no sustituye la autenticación.

La portada publica JSON-LD de tipo Restaurant con datos guardados del comercio, sin inventar horarios ni valoraciones. Tras desplegar, comprobar el dominio definitivo, validar los datos en Google Rich Results Test y enviar `/sitemap.xml` en Search Console. La implementación no garantiza indexación ni posiciones.

Pruebas específicas: `node --test test/seo.test.js`.

## Cobros con tarjeta: Redsys o Cecabank

En **Gestión → Pagos** el administrador guarda los datos de cada pasarela, elige entorno de pruebas o real y decide cuál cobra los pedidos nuevos. Las claves se cifran con `DELIVERY_CREDENTIALS_KEY` y no se vuelven a mostrar. Mientras el restaurante no guarde nada, se usan las variables `REDSYS_MERCHANT_CODE`, `REDSYS_TERMINAL`, `REDSYS_SECRET_KEY` y `REDSYS_ENV`.

Antes de desplegar: copia de seguridad de la base de datos y `npm run migrate` (023 añade las columnas de cobro que falten; 024 crea `payment_gateways` y `payment_attempts` y registra los pagos de Redsys existentes). Se pueden repetir.

Para Cecabank hace falta `PUBLIC_URL` con HTTPS y registrar en su panel la dirección de comunicación on-line `/payment/cecabank/notification` con respuesta obligatoria. La clave de 32 caracteres firma con HMAC; la antigua de 8, con SHA2.

Reglas de cobro:

- Solo la notificación firmada marca un pedido como pagado; la vuelta del navegador nunca lo hace.
- Un pedido online sin pagar no se puede aceptar. El restaurante puede cambiarlo a **Cobrar en la entrega**.
- Cada reintento tras un rechazo usa una referencia nueva; todas quedan en `payment_attempts`.
- Si se cobra un pedido cancelado o ya pagado, Cecabank recibe un rechazo y en Redsys se devuelve automáticamente. Si la devolución no se confirma, el pedido muestra **Devolver ahora**.
- Las devoluciones usan la pasarela y el entorno con los que se cobró. No borres los datos de la anterior mientras queden pedidos por devolver.

En **Gestión → Zonas de reparto** se definen los códigos postales y el pedido mínimo para los pedidos de clientes. Revísalas antes de desplegar: la instalación inicial incluye una zona de ejemplo de Valencia que ahora sí se aplica.

Pruebas: `node --test test/payment-gateways.test.js` (necesita MariaDB; no llama a los bancos).

## Horarios

En **Gestión → Horarios** se definen hasta dos turnos por día, los días cerrados y una pausa temporal (hora de Europe/Madrid). Mientras no se active un horario se aceptan pedidos a cualquier hora. Con horario, los clientes solo ven las horas de hoy en las que el local está abierto y el servidor rechaza el resto. Los pedidos creados desde el panel no se bloquean.

## Avisos

No usan servicios externos: se calculan a partir de los pedidos guardados en MariaDB y solo llegan con la web o la app abierta. El cliente recibe uno cuando su pedido se acepta, está listo para recoger, sale a reparto o se cancela; `orders.customer_seen_stage` guarda el último que ha visto. El restaurante recibe uno con cada pedido que se cobra en mano y con cada pago online confirmado.

## Tamaños, extras y alérgenos

Se editan en cada artículo. El precio principal corresponde al primer tamaño, así que las versiones anteriores de la app piden ese. En la API, cada línea del pedido admite `size`, `extras` y `without` con los identificadores de `options`; el servidor calcula siempre el precio. La elección queda escrita en el nombre del artículo del pedido. Hasta que se marcan como revisados, los alérgenos aparecen «sin indicar».

## Hora prevista y motivo de rechazo

Al aceptar un pedido se elige en cuántos minutos estará (`eta_minutes`, opcional en la API) y el cliente ve la hora en el seguimiento. Se puede cambiar hasta que sale a reparto. Al rechazarlo se puede indicar un motivo (`reason`), que también ve el cliente.

## Repartidores propios y modo de reparto

En **Gestión → Repartidores** se elige cómo se reparte normalmente (repartidores propios, Uber Direct o decidir en cada pedido). El modo decide qué opción aparece primero en el pedido; la otra queda disponible como alternativa.

Cada repartidor entra en `/repartidor` con un enlace privado que se crea en esa pantalla (requiere `PUBLIC_URL`). La base de datos solo guarda el hash del enlace. Crear otro enlace o dar de baja al repartidor cierra sus sesiones. Desde ahí ve únicamente sus pedidos en curso, abre la ruta, llama al cliente y confirma recogida, cobro y entrega.

Un reparto de Uber se puede cancelar desde el pedido antes de la recogida. Uber puede aplicar cargos. El pedido vuelve a **Listo** para asignarlo de nuevo; las notificaciones posteriores del reparto cancelado se ignoran. Si es Uber quien cancela antes de la recogida, el pedido también vuelve a **Listo** con un aviso. Si el repartidor ya lo tenía, el pedido queda cancelado y el pago con tarjeta se devuelve automáticamente en la pasarela donde se cobró. Hay dos excepciones, y en ambas el pedido muestra **Devolver ahora**: que el banco no confirme la devolución, o que Uber indique que no se entregó por un motivo del cliente (ausente, rechazó el pedido o dirección incorrecta).

## Orden de la carta, cocina y correo de confirmación

Requieren `npm run migrate` (030 añade `restaurants.category_order`; 031 añade `orders.confirmation_sent_at`).

- **Orden de la carta** (`/admin/menu-order`, desde «Ordenar carta»): el administrador sube o baja categorías y artículos. Se guarda en MariaDB y vale para la web, la app y los pedidos telefónicos. Las categorías que no se han movido van al final, por orden alfabético.
- **Cambiar el nombre de una categoría**: en la misma pantalla. Cambia en todos sus artículos y en las promociones que la usan. Si el nombre ya existe, pregunta antes de unir las dos.
- **Cocina** (`/admin/kitchen`): pensada para una tablet. Muestra qué preparar y para cuándo, sin teléfono, dirección ni precios, y se actualiza sola. Los pedidos con pago online pendiente no aparecen. La pantalla se mantiene encendida solo si el sitio usa HTTPS.
- **Cocina en la app**: el administrador la abre en «Cocina» (`GET /api/admin/kitchen`). En todo el modo restaurante, con la sesión iniciada, `expo-keep-awake` evita que la pantalla se apague y se pierdan los avisos sonoros. Para ello ejecuta `npm install` en `react-native` antes de compilar.
- **Correo de confirmación**: se envía una vez por pedido, al crearlo o, si se paga online, cuando el banco confirma el cobro. Necesita las variables `EMAIL_*` en `.env`; sin `EMAIL_HOST` no se envía nada. Si falla, el pedido sigue adelante y queda anotado en su historial. Los pedidos telefónicos no lo envían.

## Google Pay y Apple Pay con Redsys

El checkout ofrece una opción conjunta `Google Pay / Apple Pay` cuando `REDSYS_WALLETS_ENABLED=true` y Redsys es la pasarela en uso. Antes de habilitarla, solicitar al banco la activación de ambos métodos para el código de comercio y terminal utilizados, incluido el entorno de pruebas si procede. Reiniciar la aplicación tras cambiar la variable. Por defecto está desactivada.

El cliente confirma el pedido y accede a la pantalla alojada de Redsys para elegir su wallet y autorizar el pago. Redsys decide qué botones mostrar según la habilitación del terminal y la compatibilidad del dispositivo. No son botones de pago nativos integrados en nuestra página. Se envía `DS_MERCHANT_PAYMETHODS=xpay` dentro de los parámetros firmados; la opción Tarjeta conserva el formulario habitual. Cuando las wallets están habilitadas por el banco, Redsys también puede ofrecerlas en ese formulario habitual.

Los pedidos wallet se almacenan como `payment_method=online`; comparten importe calculado en servidor, notificación firmada y devolución Redsys. La redirección del navegador no confirma el pago en base de datos. No se guardan tarjetas ni tokens wallet en la aplicación. Una petición wallet con la función deshabilitada se rechaza antes de crear el pedido.

Validación antes de producción: probar Google Pay y Apple Pay en dispositivos compatibles con el terminal habilitado; verificar notificación autorizada, cancelación/rechazo y devolución. Las pruebas locales (`node --test test/redsys-wallets.test.js`) cubren parámetros firmados, selección de método, bloqueo y renderizado, pero no activación bancaria ni cobros reales.

Documentación Redsys: [Google Pay](https://pagosonline.redsys.es/desarrolladores-inicio/documentacion-otros-metodos-de-pago/otros-metodos-de-pago-google-pay/) y [Apple Pay](https://pagosonline.redsys.es/desarrolladores-inicio/documentacion-otros-metodos-de-pago/otros-metodos-de-pago-apple-pay/).

## NOTAS PERSONALES PARA BUILD

##IOS
Si no, se detecta automaticamente y tener corriendo:
    npx expo start --dev-client, se han añadido scripts ahora vale:
    npm run dev o npm run dev:clear
    
Para una build final:
     ==> PARA DESARROLLO
            npx eas-cli@latest build --platform ios --profile development   

    ==> PARA PRODUCCION
            echo $env:APP_VARIANT
            echo $env:GOOGLE_IOS_CLIENT_ID
            npx expo config --type public
            npx eas-cli@latest build --platform ios --profile production    
Para subirla a App Store Connect:
            npx eas-cli@latest submit --platform ios     => aparecera en App Store Connect

    ==> O claudio dice que hagas esto:
            Remove-Item Env:APP_VARIANT -ErrorAction SilentlyContinue
            Remove-Item Env:GOOGLE_IOS_CLIENT_ID -ErrorAction SilentlyContinue
            npx eas-cli@latest build --platform ios --profile production --auto-submit



##ANDROID

    ==> PARA DESARROLLO
        cd D:\CFGS\development\dev\delivery\react-native
        # 1. Seleccionar entorno DEV
        $env:APP_VARIANT="development"
        $env:GOOGLE_IOS_CLIENT_ID="42207435401-24td0lvmvr4gfkboab41hp9i4d35utgu.apps.googleusercontent.com"
        # 2. Comprobar dependencias
        npx expo-doctor
        # 3. Comprobar configuración efectiva
        npx expo config --type public
        # 4. Compilar APK de desarrollo
        npx eas-cli@latest build --platform android --profile development
        # 5. Limpiar variables al terminar
        Remove-Item Env:APP_VARIANT -ErrorAction SilentlyContinue
        Remove-Item Env:GOOGLE_IOS_CLIENT_ID -ErrorAction SilentlyContinue
            ==> SI COMPARTES WIFI CON EL MOVIL
                npx expo start --dev-client --tunnel

    ==> PARA PRODUCCION
        Remove-Item Env:APP_VARIANT -ErrorAction SilentlyContinue
        Remove-Item Env:GOOGLE_IOS_CLIENT_ID -ErrorAction SilentlyContinue
        npx expo config --type public
        npx eas-cli@latest build --platform android --profile production
