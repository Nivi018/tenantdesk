import { createHmac, randomInt } from "node:crypto";
import { isIP } from "node:net";
import { lt, sql } from "drizzle-orm";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { MiddlewareHandler } from "hono";
import * as s from "./db/schema";

const rules: Record<string, { max: number; minutes: number }> = {
  "/api/auth/sign-in/email": { max: 12, minutes: 10 },
  "/api/auth/request-password-reset": { max: 6, minutes: 15 },
  "/api/auth/send-verification-email": { max: 6, minutes: 15 },
  "/api/auth/reset-password": { max: 10, minutes: 15 },
  "/api/auth/change-password": { max: 10, minutes: 15 },
  "/api/product/register": { max: 8, minutes: 15 },
  "/api/product/companies": { max: 15, minutes: 15 },
  "/api/product/demo": { max: 8, minutes: 15 },
  "/api/product/invitation/accept": { max: 12, minutes: 15 },
};

export function accountLimits(db: NodePgDatabase<typeof s>, secret: string, trustProxy: boolean): MiddlewareHandler {
  return async (c, next) => {
    const rule = c.req.method === "POST" ? rules[c.req.path.replace(/\/+$/, "")] : undefined;
    if (!rule) return next();
    const forwarded = trustProxy ? c.req.header("X-TenantDesk-Client-IP") : undefined;
    const raw = forwarded && isIP(forwarded) ? forwarded : getConnInfo(c).remote.address ?? "unknown";
    const key = createHmac("sha256", secret).update(`${raw}:${c.req.path.replace(/\/+$/, "")}`).digest("hex");
    const duration = rule.minutes * 60000;
    const [bucket] = await db.insert(s.requestLimits).values({ key, count: 1, expiresAt: new Date(Date.now() + duration) })
      .onConflictDoUpdate({ target: s.requestLimits.key, set: {
        count: sql`case when ${s.requestLimits.expiresAt} <= now() then 1 else least(${s.requestLimits.count} + 1, 10000) end`,
        expiresAt: sql`case when ${s.requestLimits.expiresAt} <= now() then now() + ${rule.minutes} * interval '1 minute' else ${s.requestLimits.expiresAt} end`,
      } }).returning();
    if (randomInt(40) === 0) {
      void db.delete(s.requestLimits).where(lt(s.requestLimits.expiresAt, new Date())).catch(() => undefined);
    }
    if (!bucket || bucket.count > rule.max) {
      c.header("Retry-After", String(Math.max(1, Math.ceil(((bucket?.expiresAt.getTime() ?? Date.now() + duration) - Date.now()) / 1000))));
      return c.json({ error: "Demasiados intentos. Espera unos minutos antes de reintentar." }, 429);
    }
    await next();
  };
}
