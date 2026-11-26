import nodemailer from "nodemailer";

type Mail = { to: string; subject: string; text: string };
export type SendMail = (mail: Mail) => void;

export function configureMail(env: NodeJS.ProcessEnv, production: boolean): SendMail {
  const host = env.SMTP_HOST || (production ? undefined : "127.0.0.1");
  const port = Number(env.SMTP_PORT || (production ? 587 : 1025));
  const from = env.SMTP_FROM || (production ? undefined : "TenantDesk <no-reply@tenantdesk.example.test>");
  const user = env.SMTP_USER;
  const pass = env.SMTP_PASSWORD;
  if (!host || !from || !Number.isInteger(port) || port < 1 || port > 65535 ||
    (!!user !== !!pass) || (production && (!user || !pass))) {
    throw new Error("Configura SMTP_HOST, SMTP_PORT, SMTP_FROM y las credenciales SMTP para producción.");
  }
  const secure = port === 465;
  const transport = nodemailer.createTransport({
    host, port, secure, requireTLS: production && !secure, auth: user && pass ? { user, pass } : undefined,
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000,
  });
  return (message) => {
    // Return immediately for indistinguishable password-reset responses; never log URLs/tokens.
    void transport.sendMail({ from, ...message }).catch(() => console.error("TenantDesk: no se pudo entregar un correo."));
  };
}
