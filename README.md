# TenantDesk

[![CI](https://github.com/Nivi018/tenantdesk/actions/workflows/ci.yml/badge.svg)](https://github.com/Nivi018/tenantdesk/actions/workflows/ci.yml)

**Micro-SaaS B2B para organizar el trabajo de un equipo sin mezclar los datos entre empresas.** Cada empresa tiene su propio tablero, miembros, historial de accesos y suscripción mensual. Una persona puede administrar una empresa y participar en otra con permisos distintos.

Proyecto de portafolio ejecutable en local. Incluye un modo demo sin credenciales externas y una integración opcional con **Stripe Sandbox**. No procesa cobros reales ni está desplegado públicamente.

## Video de demostración

[![Ver el recorrido de TenantDesk: tablero, roles y Stripe Sandbox](demo/portada.png)](https://github.com/Nivi018/tenantdesk/releases/download/v1.0.0/tenantdesk-demo.mp4)

**[Descargar el video (MP4 · 2 min)](https://github.com/Nivi018/tenantdesk/releases/download/v1.0.0/tenantdesk-demo.mp4)** · [Release v1.0.0](https://github.com/Nivi018/tenantdesk/releases/tag/v1.0.0) · [26 capturas](demo/capturas) · [Capítulos y galería local](demo/README.md)

Una grabación del flujo real en Chrome, editada con HyperFrames y narrada en español: alta de empresa, tablero, invitaciones, permisos y contratación y cancelación en Stripe Sandbox.

## Inicio local

Requisitos: **Node.js 22.13+ (rama 22)**, npm y Docker con Compose. En Windows usa Docker Desktop.

```sh
git clone https://github.com/Nivi018/tenantdesk.git
cd tenantdesk
npm ci
npm run local
```

Abre [TenantDesk](http://127.0.0.1:5187) y elige **Explorar una empresa demo → Activar plan demo**. Podrás crear tareas, asignarlas, filtrarlas y ver qué ocurre cuando cancelas el plan. La demo está disponible sin Stripe configurado. Para probar invitaciones y recuperación de contraseña, usa la [bandeja local de Mailpit](http://127.0.0.1:8025).

Después de instalar dependencias, solo necesitas `npm run local`, también tras reiniciar Windows. El comando inicia Docker Desktop si hace falta, espera PostgreSQL y Mailpit, aplica migraciones y levanta la web y la API. Si Stripe de prueba está configurado, también inicia Stripe CLI y guarda su secreto de firma sin mostrarlo. No duplica una instancia que ya responde. Deja la terminal abierta; `Ctrl+C` detiene los procesos de la app y del reenvío, pero conserva PostgreSQL y el correo local. Si Stripe CLI no está en `PATH`, puedes definir `TENANTDESK_STRIPE_CLI` con la ruta a su ejecutable.

Usa `127.0.0.1` (no `localhost`) para coincidir con `BETTER_AUTH_URL`. `/api/health` comprueba la API y `/api/ready` comprueba PostgreSQL. Los errores HTTP registran ID de solicitud, método, ruta, estado y duración; `LOG_HTTP=1` incluye solicitudes exitosas. No se registran cuerpos, claves ni contraseñas.

## Qué demuestra

| Decisión | Implementación |
| --- | --- |
| Aislamiento multiempresa | La membresía combina `company_id` y `user_id`. La API valida sesión y membresía antes de operar; la base además impide asignar una tarea a un usuario ajeno a la empresa. |
| Autorización | Los roles pertenecen a la membresía y se verifican en el servidor. Las modificaciones de acceso se registran y la empresa conserva al menos un administrador bajo cambios concurrentes. |
| Facturación | Stripe Checkout y Billing Portal en Sandbox. Webhooks firmados sincronizan los estados; un impago limita la escritura sin borrar los datos. |
| Operación reproducible | Docker Compose para PostgreSQL y Mailpit, migraciones versionadas, copia y restauración, y pruebas automatizadas sin depender de servicios externos para la CI. |

**Stack:** TypeScript y npm workspaces · React, Vite, TanStack Query y shadcn/ui · Hono, Better Auth y Drizzle ORM · PostgreSQL 16 · Stripe SDK · Playwright.

Consulta [Arquitectura y decisiones](docs/arquitectura.md) para ver el modelo de datos, los límites de seguridad y un guion de demostración.

## Flujos

- **Registro y recuperación:** registra tu usuario y empresa y confirma el correo antes de entrar. Al intentar iniciar sesión con una cuenta sin confirmar se envía el enlace. **Olvidé mi contraseña** envía un enlace que vence a los 30 minutos y solo se puede usar una vez. Cambiar la contraseña cierra las sesiones anteriores. En local, Mailpit captura mensajes en [http://127.0.0.1:8025](http://127.0.0.1:8025) sin enviarlos a destinatarios reales. Las cuentas anteriores que no estén verificadas también deben confirmar su correo.
- **Equipo:** como administrador, genera un enlace de invitación. Se intenta entregar por correo y también puedes compartirlo por un canal privado. Los enlaces se pueden revocar, caducan a los siete días y son de un solo uso. No se crean invitaciones duplicadas ni se invita a miembros actuales. Desde **Gestionar** puedes cambiar el rol o retirar el acceso a esa empresa sin borrar la cuenta. La empresa debe conservar al menos un administrador, incluso si dos administradores intentan cambiar sus roles a la vez.
- **Aislamiento:** una cuenta puede participar en varias empresas y tener un rol distinto en cada una. Selecciona la empresa en la cabecera. La API exige una membresía para leer el equipo y el rol `admin` para gestionar accesos, invitaciones o facturación. El aislamiento se aplica en las consultas de servidor, no mediante políticas RLS.
- **Tablero:** un equipo con plan activo o en prueba puede editar tareas, asignarlas a miembros de la misma empresa, añadir fecha límite y prioridad, y moverlas por estado. Puedes buscar por título o descripción, filtrar por prioridad, responsable o estado y consultar el archivo. Solo un administrador puede archivar y restaurar; no se borran tareas desde el tablero.
- **Cuenta y empresas:** desde **Mi cuenta y empresas** puedes cambiar tu nombre y contraseña o crear otra empresa con la misma cuenta. Cambiar la contraseña cierra las demás sesiones. En **Ajustes de empresa** un administrador puede renombrar el espacio y consultar el historial de accesos desde que se instaló esta función.
- **Reglas del plan:** sin suscripción puedes configurar el equipo, pero no escribir en el tablero. Con pago pendiente, plan cancelado o cualquier otro estado no habilitado, el equipo y las tareas pasan a solo lectura: no se borran datos y un administrador aún puede gestionar la facturación. Una cancelación programada no corta el acceso mientras Stripe mantenga el plan activo. El modo demo permite activar y cancelar sin tarjetas ni cobros.

## Stripe en modo prueba

Sin credenciales, TenantDesk conserva la facturación demo en desarrollo local; en producción queda deshabilitada. Para probar la integración alojada necesitas una cuenta de Stripe y Stripe CLI:

1. En un entorno de prueba de Stripe, crea un producto con un precio fijo positivo que se cobre una vez al mes y copia el ID `price_…`.
2. Crea una configuración de Billing Portal que permita cancelar, pero no cambiar de plan. Para probar la cancelación en el momento, configura `immediately`. También se admite `at_period_end`; en ese caso TenantDesk muestra **Cancelación programada** y conserva el estado activo hasta que Stripe lo cambie.

   ```sh
   stripe login
   stripe post /v1/billing_portal/configurations -d "features[subscription_cancel][enabled]=true" -d "features[subscription_cancel][mode]=immediately" -d "features[subscription_update][enabled]=false"
   ```

   Usa la CLI con el mismo entorno de prueba, sin la opción `--live`, y verifica que la respuesta tenga `"livemode": false`. Copia el ID `bpc_…`.
3. Inicia el reenvío y deja la terminal abierta durante la prueba:

   ```sh
   stripe listen --events "checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed" --forward-to http://127.0.0.1:5187/api/product/stripe/webhook
   ```

4. Aplica `npm run db:migrate`. En tu `.env` local, configura `STRIPE_SECRET_KEY` (`sk_test_…` del mismo entorno), `STRIPE_PRICE_ID`, `STRIPE_PORTAL_CONFIGURATION_ID` y `STRIPE_WEBHOOK_SECRET` (el `whsec_…` que muestra `stripe listen`). Reinicia `npm run dev`. No compartas claves en el chat ni las guardes en el repositorio.
5. Entra como administrador de la empresa A, abre Checkout y paga con la tarjeta de prueba `4242 4242 4242 4242`, una fecha futura y un CVC de prueba. Al volver a TenantDesk, espera a que el estado cambie a **Activa**. Abre **Gestionar en Stripe**, cancela y comprueba **Cancelada** (o **Cancelación programada** si la cancelación es al final del periodo). Comprueba que la empresa B sigue sin suscripción y que un miembro no puede abrir Checkout ni el portal.

El servidor verifica la firma sobre el cuerpo original, rechaza eventos en vivo y consulta a Stripe por el cliente vinculado a la empresa. Procesar un evento repetido o antiguo vuelve a consultar el estado actual en lugar de sobrescribirlo con datos antiguos. Regresar de Checkout no activa el plan por sí solo. La facturación demo y la de Stripe se guardan por separado.

El panel muestra el precio mensual, la siguiente fecha de cobro cuando aplica y las facturas recientes para administradores. En caso de impago, la empresa puede consultar datos y el administrador sigue pudiendo abrir una factura de Stripe o gestionar el plan desde el portal.

## Verificación

```sh
npm run typecheck
npm run lint
npm test
npm run build
```

Con PostgreSQL y Mailpit en marcha, `npm run test:mvp` crea un servidor temporal sin Stripe y comprueba registro, correo, recuperación, límite de intentos, permisos, tareas, aislamiento y transiciones a solo lectura. Crea y retira datos con identificadores aleatorios. No uses esta prueba en una base compartida. `npm run test:browser` compila la aplicación y añade el recorrido automatizado del tablero en Chrome.

`npm run test:stripe` prueba Checkout, el portal, la validación de firmas y los cambios de estado con el SDK oficial, PostgreSQL y un simulador HTTP local. No usa credenciales externas ni sustituye la prueba manual con el Checkout alojado.

`npm run test:stripe-sandbox` requiere la app iniciada con `npm run local` y credenciales de prueba. Comprueba una tarjeta rechazada y simula una renovación con un reloj de Stripe, un impago y la recuperación del acceso después de pagar. Solo crea recursos temporales en Sandbox.

GitHub Actions ejecuta tipos, lint, pruebas unitarias, compilación y pruebas de integración con PostgreSQL, Mailpit y un simulador HTTP de Stripe. No necesita claves de Stripe.

## Preparar una publicación con HTTPS

En un servidor autorizado con Docker, apunta el DNS de un dominio a ese servidor y habilita los puertos TCP 80 y 443. Copia `.env.production.example` a `.env.production`, rellénalo con un secreto propio de al menos 32 caracteres, la URL pública HTTPS, credenciales de PostgreSQL y un proveedor SMTP autenticado con TLS. Configura el dominio del remitente en el proveedor (SPF, DKIM y DMARC). Mantén el archivo fuera del control de versiones.

```sh
docker compose --env-file .env.production -f compose.production.yaml run --rm --build migrate
docker compose --env-file .env.production -f compose.production.yaml up -d --build
```

Caddy obtiene el certificado para el dominio público y redirige HTTP a HTTPS. La aplicación y PostgreSQL no publican puertos al exterior. Los límites de inicio de sesión, registro y recuperación se guardan en PostgreSQL. Deja `TRUST_TENANTDESK_PROXY=1` solo detrás del proxy incluido, que sustituye la cabecera de IP; si cambias la topología, revisa la confianza de proxies. Antes de abrir un piloto, comprueba la entrega SMTP y la recepción de webhooks con el dominio real. No se ha publicado este entorno en Internet.

## Copias y restauración

```sh
npm run db:backup -- tenantdesk.dump
npm run db:restore-check -- tenantdesk.dump
```

Para la base del Compose de producción añade `--production` al final de ambos comandos. La comprobación restaura la copia en una base temporal con nombre aleatorio, verifica el esquema y elimina únicamente esa base. No restaura sobre la base activa. Guarda copias cifradas fuera del servidor, programa su rotación y ensaya la restauración periódicamente. Las copias contienen datos de clientes; no las incluyas en repositorios ni las compartas.
