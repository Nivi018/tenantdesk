import { relative } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { z } from "zod";
import { createApi } from "./api";
import { authOptions } from "./auth-options";
import * as schema from "./db/schema";
import { createProduct } from "./product";
import { configureStripe } from "./stripe-billing";
import { configureMail } from "./mail";
import { accountLimits } from "./limits";

const production = process.env.NODE_ENV === "production";
const envSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  BETTER_AUTH_SECRET: z.string().min(32),
  BETTER_AUTH_URL: z.url({ protocol: production ? /^https$/ : /^https?$/ }),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  API_HOST: z.string().min(1).default("127.0.0.1"),
});
const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  throw new Error(`Configuración inválida: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
}
const env = parsed.data;
const authOrigin = new URL(env.BETTER_AUTH_URL).origin;
const sendMail = configureMail(process.env, production);
const pool = new Pool({ connectionString: env.DATABASE_URL, connectionTimeoutMillis: 2000, query_timeout: 2000 });
pool.on("error", () => console.error("Se perdió una conexión inactiva con PostgreSQL."));
const db = drizzle(pool, { schema });
const auth = betterAuth({
  ...authOptions,
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
  emailAndPassword: {
    ...authOptions.emailAndPassword, requireEmailVerification: true, minPasswordLength: 12,
    resetPasswordTokenExpiresIn: 1800, revokeSessionsOnPasswordReset: true,
    sendResetPassword: async ({ user, url }) => sendMail({
      to: user.email, subject: "Restablece tu contraseña en TenantDesk", text: `Cambia tu contraseña en los próximos 30 minutos:\n${url}\n\nSi no lo pediste, ignora este correo.`,
    }),
  },
  emailVerification: {
    sendOnSignIn: true, expiresIn: 3600,
    sendVerificationEmail: async ({ user, url }) => sendMail({
      to: user.email, subject: "Verifica tu correo en TenantDesk", text: `Confirma tu correo en la próxima hora:\n${url}\n\nSi no creaste la cuenta, ignora este correo.`,
    }),
  },
  // The PostgreSQL middleware supplies shared, persistent limits for account operations.
  rateLimit: { enabled: false },
  advanced: { useSecureCookies: production },
});

async function verifiedSession(headers: Headers) {
  const user = (await auth.api.getSession({ headers }))?.user;
  return user?.emailVerified ? user : null;
}

const app = new Hono();
app.use("*", async (c, next) => {
  const id = randomUUID();
  const started = Date.now();
  c.header("X-Request-Id", id);
  await next();
  if (c.req.path.startsWith("/api/") && (c.res.status >= 400 || process.env.LOG_HTTP === "1")) {
    console.log(JSON.stringify({ event: "http", id, method: c.req.method, route: c.req.routePath, status: c.res.status, ms: Date.now() - started }));
  }
});
app.use("*", accountLimits(db, env.BETTER_AUTH_SECRET, production && process.env.TRUST_TENANTDESK_PROXY === "1"));
app.route("/", createApi({
  checkDatabase: async () => { await db.execute(sql`select 1`); },
  handleAuth: (request) => auth.handler(request),
  getSessionUserId: async (headers) => (await verifiedSession(headers))?.id ?? null,
  findRole: async (companyId, userId) => {
    const [membership] = await db.select({ role: schema.memberships.role })
      .from(schema.memberships)
      .where(and(eq(schema.memberships.companyId, companyId), eq(schema.memberships.userId, userId)))
      .limit(1);
    return membership?.role ?? null;
  },
}));
const localDemo = !production && env.API_HOST === "127.0.0.1" && new URL(authOrigin).hostname === "127.0.0.1";
app.route("/", createProduct(db, authOrigin, verifiedSession, configureStripe(process.env), { sendMail, localDemo }));

if (production || (localDemo && process.env.SERVE_LOCAL_BUILD === "1")) {
  const root = relative(process.cwd(), fileURLToPath(new URL("../../client/dist", import.meta.url)));
  app.get("/assets/*", serveStatic({ root }));
  app.get("/tenantdesk.svg", serveStatic({ root, path: "tenantdesk.svg" }));
  app.get("/", serveStatic({ root, path: "index.html" }));
}

serve({ fetch: app.fetch, hostname: env.API_HOST, port: env.API_PORT }, ({ port }) => {
  console.log(`API escuchando en ${env.API_HOST}:${port}`);
});
