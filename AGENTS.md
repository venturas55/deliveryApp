# Guía de desarrollo para agentes

## Objetivo y alcance

Continuar y perfeccionar esta plataforma de pedidos y reparto manteniendo la
compatibilidad entre backend, web y aplicaciones móviles. Estas instrucciones
se aplican a todo el repositorio; las instrucciones de un `AGENTS.md` más cercano
al archivo prevalecen para ese ámbito.

Comunica los cambios y resultados en español. Prioriza soluciones pequeñas,
claras y verificables que reutilicen la arquitectura existente.

## Arquitectura actual

- **Backend:** Node.js, JavaScript con módulos ES, Express 5.
- **Base de datos:** MariaDB mediante el paquete `mariadb`, sin ORM.
- **Web:** renderizado en servidor con Handlebars; conservar navegación y
  formularios funcionales sin depender del JavaScript del navegador.
- **Móvil:** React Native y Expo, con interfaces CLIENT y ADMIN en un proyecto.
- **Integraciones:** Google, Redsys, correo, geocodificación y proveedores de reparto.
- Hay dos paquetes npm independientes: raíz y `react-native/`, cada uno con su
  `package-lock.json`. Consultar sus versiones y scripts antes de ejecutar comandos.

### Mapa del repositorio

| Ruta | Responsabilidad |
| --- | --- |
| `src/server.js` | Arranque y configuración del servidor |
| `src/routes/` | Rutas web y API JSON |
| `src/controllers/` | Operaciones compartidas por web y API |
| `src/services/` | Servicios e integraciones |
| `src/delivery/` | Integración de proveedores de reparto |
| `src/auth.js` | Autenticación y controles de acceso |
| `src/db.js` | Pool, consultas y transacciones |
| `src/views/`, `public/` | Plantillas y recursos web |
| `react-native/App.js` | Entrada e interfaz de cliente |
| `react-native/src/api.js` | Transporte y gestión compartida de sesiones |
| `react-native/src/admin/` | Interfaz de restaurante |
| `react-native/src/shared/` | Componentes móviles compartidos |
| `react-native/src/i18n/` | Traducciones |
| `react-native/app.config.js`, `react-native/plugins/` | Configuración nativa |
| `migrations/`, `scripts/migrate.js` | Actualización de bases existentes |
| `schema.sql` | Reconstrucción completa de la base |
| `test/` | Pruebas mediante `node:test` |
| `docs/` | Reglas funcionales y procedimientos de despliegue |

## Forma de trabajar

1. Revisa `git status --short` y conserva los cambios existentes del usuario.
2. Lee el código afectado, sus pruebas y la documentación pertinente antes de editar.
   Consulta `README.md`, `react-native/README.md` y los documentos de `docs/`.
   Si hay discrepancias, contrasta el comportamiento con código y configuración.
3. Define qué comportamiento debe cambiar y cómo comprobarlo. Para errores,
   identifica la causa y reproduce el problema cuando sea posible.
4. Implementa en la capa responsable, compartiendo reglas entre web y móvil.
   Evita refactorizaciones globales, dependencias o nuevas abstracciones sin necesidad.
5. Ejecuta las verificaciones relevantes y revisa el diff final.
6. Resume archivos modificados, pruebas ejecutadas y cualquier paso pendiente de
   configuración, migración o compilación. No presentes como probado lo no ejecutado.

Mantén el estilo de los archivos existentes. No migres a TypeScript, otro ORM,
otro framework o una arquitectura nueva salvo petición expresa. No reformatees
archivos ajenos al cambio ni modifiques artefactos generados como sustituto del código fuente.

## Backend y contratos

- Mantén delgadas las rutas y reutiliza controladores y servicios existentes.
- Valida entradas en el servidor, incluso si la interfaz ya las valida.
- Conserva contratos JSON, códigos HTTP y formatos de errores existentes.
  Prefiere ampliaciones compatibles: las aplicaciones instaladas pueden ser antiguas.
- Comprueba autenticación, rol, propiedad y restaurante en cada operación protegida.
  Un rol o identificador enviado por el cliente no concede autorización.
- Recalcula precios, disponibilidad, descuentos y totales en el servidor.
- Conserva las transiciones válidas de pedidos, pagos y reparto. Evita duplicar
  pedidos, cobros o entregas ante reintentos, concurrencia o webhooks repetidos.
- No confirmes pagos por una redirección móvil/web: utiliza la verificación
  existente del proveedor en el backend.
- No bloquees el event loop con tareas costosas. Limita y pagina listados; evita
  consultas N+1. Optimiza a partir de evidencia, no de suposiciones.

## MariaDB y migraciones

- Usa consultas parametrizadas; nunca concatenes entradas del usuario en SQL.
  Para identificadores u ordenaciones dinámicas, utiliza listas permitidas.
- Reutiliza `query` y `transaction` de `src/db.js`. Dentro de una transacción,
  ejecuta las consultas con su conexión para conservar la atomicidad.
- Mantén consistentes pedidos, líneas, importes, eventos y relaciones de clientes.
- Para cambios de esquema, añade una migración numerada sin colisionar con las
  existentes, regístrala en la lista explícita de `scripts/migrate.js` y actualiza
  `schema.sql` para instalaciones nuevas.
- El ejecutor actual separa sentencias por `;`: evita migraciones incompatibles
  con ese mecanismo. Comprueba repetibilidad y conservación de datos.
- No asumas que una transacción revierte todo el DDL de MariaDB. Documenta el
  orden de despliegue y la reversión; prioriza ampliaciones compatibles.
- **`schema.sql` elimina y recrea la base.** No lo ejecutes sobre una base existente
  sin una petición explícita y confirmación del destino.
- Ejecuta migraciones y pruebas que escriben datos únicamente contra una base de
  desarrollo/pruebas identificada. No uses producción para validar cambios.

## Reglas funcionales que preservar

- Aísla datos por restaurante. La identidad estable es `restaurants.id`; `slug`
  es editable. El administrador opera con el restaurante de su sesión.
- Las cuentas de clientes son globales; las relaciones con restaurantes y la
  visibilidad de pedidos siguen `docs/restaurant-customers.md`.
- Conserva la separación entre sesiones de cliente y administrador.
- Las direcciones de entrega requieren selección geocodificada y datos estructurados;
  piso, puerta e instrucciones son independientes de las coordenadas.
- Cada pedido conserva sus datos históricos aunque cambie el perfil del cliente.
- Para programación horaria, sigue `docs/order-scheduling.md`: persistencia UTC
  y selección en `Europe/Madrid`, contemplando cambios de horario y límites de día.
- Reutiliza los adaptadores de reparto; no inventes endpoints de proveedores.
  Usa mocks o entornos de prueba para evitar encargos y cobros reales.

## React Native y Expo

- Reutiliza `src/api.js` para peticiones y sesiones, y los componentes de
  `src/shared/` cuando encajen. Evita duplicar reglas de negocio del servidor.
- Conserva access tokens en memoria y refresh tokens en SecureStore.
  No guardes credenciales en AsyncStorage ni las incluyas en logs.
- Respeta `APP_TARGET` y `APP_VARIANT`, los perfiles EAS, identificadores de
  aplicación y esquemas de enlaces profundos existentes.
- Lee `src/config.js` y la configuración efectiva para determinar la URL de API;
  no copies puertos o direcciones de ejemplos sin verificarlos.
- Mantén textos coherentes con el sistema de traducciones y actualiza los idiomas
  afectados. Contempla carga, vacío, error, reintento y prevención de doble envío.
- Conserva Safe Areas, accesibilidad, texto ampliado y adaptación a móvil/tablet.
  Limpia temporizadores y suscripciones; respeta el ciclo de vida de la aplicación.
- Los módulos nativos requieren Development Build; Expo Go no es compatible con
  todas las integraciones actuales. Cambiar plugins, permisos, esquemas o
  dependencias nativas puede exigir recompilar: reiniciar Metro no es suficiente.
- iOS local necesita macOS/Xcode. No lances builds remotas ni publicaciones sin
  que formen parte del encargo.

## Configuración y datos sensibles

- No publiques `.env`, claves, tokens, contraseñas ni datos personales de clientes.
  Documenta variables nuevas en `.env.example` usando valores ficticios.
- Las variables `EXPO_PUBLIC_*` son públicas: nunca contienen secretos de servidor.
- Conserva cookies web seguras, protección CSRF, validación de tokens, límites
  de solicitudes y comprobación de webhooks.
- Mantén cifradas las credenciales de reparto con el mecanismo existente.
  No cambies `DELIVERY_CREDENTIALS_KEY` sin un procedimiento de rotación.
- Los errores y logs deben ayudar a diagnosticar sin exponer secretos o payloads sensibles.

## Comandos y verificación

Desde la **raíz**:

```sh
npm ci
npm run dev
npm test
npm run test:native
node --test test/order-flow.test.js
```

`npm start` arranca el servidor sin modo watch. `npm run migrate` actualiza la base
configurada: comprueba el destino antes de ejecutarlo.

Desde **`react-native/`**:

```sh
npm ci
npm start
npm run android
npx expo config --type public
```

- Ejecuta primero las pruebas relacionadas con el cambio. Para cambios compartidos
  de backend, verifica la suite general; para móvil, añade `npm run test:native`
  desde la raíz y las pruebas específicas correspondientes.
- Algunas pruebas de integración requieren MariaDB y crean/eliminan datos.
  Revisa su configuración antes de ejecutarlas.
- `npm test` enumera archivos explícitamente: si añades una prueba que debe formar
  parte de la suite, actualiza el script correspondiente.
- Añade pruebas de regresión cuando aporten evidencia del comportamiento corregido;
  evita pruebas que solo repitan la implementación.
- No hay scripts de lint o typecheck declarados actualmente: no los des por existentes.
- Las pruebas Node y la exportación de bundles no sustituyen pruebas en dispositivo
  de OAuth, permisos, enlaces profundos, notificaciones o integraciones nativas.
- Para documentación basta revisar exactitud, rutas, comandos y `git diff --check`.
  Si falta un servicio, dispositivo o credencial, informa de la verificación pendiente.

## Criterio de finalización

El cambio está completo cuando resuelve el encargo, conserva los contratos
afectados, tiene verificaciones proporcionales y documenta los pasos operativos
necesarios. Revisa que el diff no incluya secretos, artefactos ni cambios ajenos.
No hagas commits, despliegues o publicaciones salvo que se soliciten.
