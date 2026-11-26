# Arquitectura y decisiones

## Componentes

```mermaid
flowchart LR
    Browser["Navegador · React y TanStack Query"] --> API["API Hono · Better Auth"]
    API --> DB[("PostgreSQL · Drizzle")]
    API --> SMTP["SMTP · Mailpit en local"]
    API --> Stripe["Stripe Sandbox · Checkout y Portal"]
    Stripe --> Listener["Stripe CLI · reenvío local"]
    Listener --> API
```

| Ruta | Responsabilidad |
| --- | --- |
| `client/` | Interfaz del tablero, el equipo, el acceso y la facturación; componentes shadcn/ui. |
| `server/src/` | Autenticación, autorización, reglas de negocio, correo y facturación. |
| `server/drizzle/` | Migraciones SQL versionadas, incluidas las restricciones entre empresas. |
| `packages/domain/` | Roles y reglas de dominio compartidas. |
| `scripts/` | Arranque local y comprobación de copias. |
| `server/test/` | Pruebas de contrato HTTP, integración, Chrome y Stripe. |

## Modelo y controles

- **Identidad frente a permisos:** Better Auth gestiona las sesiones. `memberships` conecta usuario y empresa y guarda el rol `admin` o `member`. Conocer un ID de empresa no otorga acceso. Las consultas de acceso están en la API; no se configura RLS.
- **Cambios de equipo:** las transacciones bloquean por empresa para serializar las modificaciones de membresías. El último administrador no puede ser retirado ni degradado. Los tokens de invitación se almacenan como hashes, caducan y se consumen una sola vez.
- **Tareas:** pertenecen a una empresa y un responsable opcional. Una clave foránea compuesta comprueba la pertenencia del responsable; cuando se retira una membresía, sus tareas quedan sin asignar. Archivar no borra filas.
- **Suscripción:** cada empresa tiene su cliente de Stripe. El webhook comprueba la firma y consulta el estado actual en Stripe para que un evento atrasado no revierta el estado. Los miembros pueden ver el estado del plan; solo los administradores gestionan la suscripción y consultan facturas.
- **Entornos locales:** Docker publica PostgreSQL y Mailpit únicamente en loopback. La ruta de disponibilidad comprueba la conexión a PostgreSQL. Los logs HTTP omiten cuerpos y credenciales.

## Guion para presentar el proyecto

1. Arranca sin configurar Stripe y abre la empresa demo. Activa el plan, crea una tarea con prioridad y responsable y muévela a **En curso**.
2. Genera una invitación para un miembro. Acepta el enlace en una ventana privada y verifica el correo en Mailpit. Compara qué botones ven el administrador y el miembro.
3. Crea una segunda empresa con la misma cuenta. Cambia de empresa y verifica que no ve las tareas ni el equipo de la primera.
4. Cancela el plan demo: el tablero conserva las tareas pero deja de aceptar cambios. Vuelve a activar para recuperar la escritura.
5. Para mostrar facturación realista, configura [Stripe Sandbox](../README.md#stripe-en-modo-prueba) y recorre Checkout y cancelación usando exclusivamente tarjetas de prueba.

## Límites conocidos

El proyecto está orientado a una demostración local. Stripe acepta solo credenciales de prueba. Mailpit no envía correo a destinatarios reales. El archivo de Compose para producción y Caddy son una base de despliegue, no una operación pública administrada: usarlo con clientes requiere configurar DNS, SMTP, copias externas, monitoreo y políticas operativas.
