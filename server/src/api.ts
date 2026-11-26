import { Hono } from "hono";
import { z } from "zod";
import { canManageCompany } from "@tenantdesk/domain";
import type { TenantRole } from "@tenantdesk/domain";

type Dependencies = {
  checkDatabase: () => Promise<void>;
  handleAuth: (request: Request) => Response | Promise<Response>;
  getSessionUserId: (headers: Headers) => Promise<string | null>;
  findRole: (companyId: string, userId: string) => Promise<TenantRole | null>;
};

export function createApi(deps: Dependencies) {
  return new Hono()
    .get("/api/health", (c) => c.json({ status: "ok" }, 200))
    .get("/api/ready", async (c) => {
      try {
        await deps.checkDatabase();
        return c.json({ status: "ready" }, 200);
      } catch {
        return c.json({ status: "unavailable" }, 503);
      }
    })
    .on(["GET", "POST"], "/api/auth/*", (c) => deps.handleAuth(c.req.raw))
    .get("/api/companies/:companyId/access", async (c) => {
      c.header("Cache-Control", "no-store");
      const userId = await deps.getSessionUserId(c.req.raw.headers);
      if (!userId) return c.json({ error: "unauthenticated" }, 401);

      const companyId = z.uuid().safeParse(c.req.param("companyId"));
      if (!companyId.success) return c.json({ error: "not_found" }, 404);

      // The URL selects a company; only a membership for this session grants access.
      const role = await deps.findRole(companyId.data, userId);
      if (!role) return c.json({ error: "not_found" }, 404);

      return c.json({ role, canManageCompany: canManageCompany(role) }, 200);
    });
}
