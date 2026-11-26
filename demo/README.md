# Demostración de TenantDesk

- **Video principal:** [Descargar el MP4](https://github.com/Nivi018/tenantdesk/releases/download/v1.0.0/tenantdesk-demo.mp4).
- **Paquete de portafolio:** [Release v1.0.0](https://github.com/Nivi018/tenantdesk/releases/tag/v1.0.0) con el video, los subtítulos y el ZIP de capturas.
- **Subtítulos en español:** [SRT](tenantdesk-demo.es.srt).
- **Capturas de las vistas:** [26 PNG](capturas/), ordenados por el recorrido.
- **Galería local:** clona el repositorio y abre `demo/index.html` en Chrome para ver el video y las capturas desde un solo lugar.
- **Edición:** los scripts de esta carpeta regeneran `material/index.html` y sus fuentes para HyperFrames; el material intermedio no se publica.

El video proviene de una grabación automatizada de Chrome con la aplicación y los servicios reales en ejecución. Se ajustó el ritmo de algunos tramos, se añadió una narración en español y HyperFrames realizó la composición final. Las capturas de página completa son material aparte; no se usaron para montar el video. Se crearon cuentas y empresas ficticias y se retiraron los datos temporales después de grabar. Stripe se usó solo en Sandbox.

| Tiempo | Capítulo |
| --- | --- |
| 0:00 | Alta de empresa y verificación de correo |
| 0:14 | Activación demo y tablero |
| 0:27 | Edición, filtros y archivo |
| 0:40 | Invitación y permisos de miembro |
| 0:53 | Cuenta, empresas e historial |
| 1:05 | Solo lectura y recuperación de contraseña |
| 1:20 | Stripe Checkout, activación y factura |
| 1:44 | Portal de facturación y cancelación |

## Volver a generar

Con PostgreSQL y Mailpit disponibles, Chrome instalado, y `ffmpeg` y `ffprobe` en `PATH`, ejecuta desde la raíz de TenantDesk:

```powershell
npm run build
node demo/capturar.mjs
# Opcional: requiere TenantDesk en ejecución con Stripe Sandbox y reenvío de webhooks.
node --env-file=.env demo/capturar-stripe.mjs
powershell -NoProfile -ExecutionPolicy Bypass -File demo/narrar.ps1
node demo/componer.mjs
```

Ejecuta HyperFrames desde `demo/` para renderizar la composición:

```powershell
npx hyperframes@0.9.99 render material -o tenantdesk-demo.mp4 --fps 24 --quality high
```

Las capturas nuevas se escriben en `demo/material/capturas/` antes de preparar la entrega. El repositorio incluye el MP4 final y los PNG seleccionados, no las grabaciones originales ni los archivos intermedios.

Si Chrome no habilita los subtítulos al abrir la galería como archivo local, abre el MP4 en un reproductor con el archivo `.srt` o sirve `demo/` en `127.0.0.1`.
