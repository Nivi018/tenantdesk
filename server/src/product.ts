import { createHash, randomBytes, randomUUID } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { and, desc, eq, gt, ilike, isNotNull, isNull, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type Stripe from "stripe";
import { z } from "zod";
import { tenantRoles } from "@tenantdesk/domain";
import * as s from "./db/schema";
import type { StripeBilling } from "./stripe-billing";
import { billingReturn, getCustomerSubscriptions, isMonthlyPlan, isOpenSubscription } from "./stripe-billing";
import type { SendMail } from "./mail";
import { planAccess } from "./entitlements";

type DB = NodePgDatabase<typeof s>;
type TenantDB = Pick<DB, "select">;
type Writer = Pick<DB, "insert">;
type Session = { id: string; name: string; email: string };
const credentials = z.object({
  name: z.string().trim().min(2).max(100),
  email: z.email().max(254).transform((email) => email.toLowerCase()),
  password: z.string().min(12).max(128),
});
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const tokenFormat = /^[a-f0-9]{64}$/;
const taskInput = z.object({
  title: z.string().trim().min(2).max(100), detail: z.string().trim().max(600).default(""),
  priority: z.enum(s.priorities).default("normal"),
  dueDate: z.iso.date().refine((date) => date >= "1900-01-01").nullable().default(null),
  assigneeId: z.uuid().nullable().default(null),
});

async function recordAccess(db: Writer, companyId: string, actorName: string, action: string, target?: string, role?: typeof s.memberships.$inferSelect.role) {
  await db.insert(s.accessHistory).values({ companyId, actorName, action, target, role });
}

async function createCompany(db: Writer, name: string, actor: Pick<Session, "id" | "name">) {
  const id = randomUUID();
  await db.insert(s.companies).values({ id, name });
  await db.insert(s.memberships).values({ companyId: id, userId: actor.id, role: "admin" });
  await recordAccess(db, id, actor.name, "company_created");
  return id;
}

async function validAssignee(db: TenantDB, companyId: string, id: string | null) {
  if (!id) return true;
  const [member] = await db.select({ id: s.memberships.userId }).from(s.memberships)
    .where(and(eq(s.memberships.companyId, companyId), eq(s.memberships.userId, id)));
  return !!member;
}

// All membership and invitation writes for a company take this lock first.
async function lockCompany(db: TenantDB, companyId: string) {
  await db.select({ id: s.companies.id }).from(s.companies).where(eq(s.companies.id, companyId)).for("update");
}

function activeInvite() {
  return and(isNull(s.invitations.acceptedAt), isNull(s.invitations.revokedAt), gt(s.invitations.expiresAt, new Date()));
}
const uniqueViolation = (error: unknown) => {
  for (let e = error; e && typeof e === "object"; e = "cause" in e ? e.cause : undefined) {
    if ("code" in e && e.code === "23505") return true;
  }
  return false;
};

async function createUser(db: Writer, name: string, email: string, passwordHash: string, emailVerified = false) {
  const id = randomUUID();
  await db.insert(s.user).values({ id, name, email, emailVerified });
  await db.insert(s.account).values({
    id: randomUUID(), userId: id, accountId: id, providerId: "credential", password: passwordHash, updatedAt: new Date(),
  });
  return id;
}

export function createProduct(db: DB, origin: string, session: (headers: Headers) => Promise<Session | null>,
  billing: StripeBilling | null, options?: { sendMail: SendMail; localDemo: boolean }) {
  const app = new Hono().basePath("/api/product");

  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.method === "POST" && c.req.path !== "/api/product/stripe/webhook" && c.req.header("Origin") !== origin) {
      return c.json({ error: "Origen no permitido." }, 403);
    }
    await next();
  });
  app.use("*", bodyLimit({ maxSize: 128 * 1024 }));
  app.onError((error, c) => {
    console.error("Error en TenantDesk:", error.name);
    return c.json({ error: "No se pudo completar la operación. Inténtalo de nuevo." }, 500);
  });

  const read = async <T>(c: Context, schema: z.ZodType<T>) =>
    schema.safeParse(await c.req.json().catch(() => null));
  const current = (c: Context) => session(c.req.raw.headers);
  const statusOf = (company: typeof s.companies.$inferSelect) =>
    billing ? company.stripeStatus ?? "inactive" : options?.localDemo ? company.demoPlan : "inactive";
  const readOnlyTeam = (c: Context) => c.json({ error: "El equipo está en solo lectura. Revisa el plan para cambiar accesos." }, 403);
  const readOnlyTasks = (c: Context) => c.json({ error: "Activa el plan de esta empresa para cambiar tareas." }, 403);

  async function access(c: Context, admin = false, source: TenantDB = db, lock = false) {
    const actor = await current(c);
    if (!actor) return { denied: c.json({ error: "Inicia sesión." }, 401) };
    const id = z.uuid().safeParse(c.req.param("companyId"));
    if (!id.success) return { denied: c.json({ error: "Empresa no disponible." }, 404) };
    if (lock) await lockCompany(source, id.data);
    const [row] = await source.select({ role: s.memberships.role, company: s.companies }).from(s.memberships)
      .innerJoin(s.companies, eq(s.memberships.companyId, s.companies.id))
      .where(and(eq(s.memberships.companyId, id.data), eq(s.memberships.userId, actor.id)));
    if (!row) return { denied: c.json({ error: "Empresa no disponible." }, 404) };
    if (admin && row.role !== "admin") return { denied: c.json({ error: "Solo administradores." }, 403) };
    return { actor, ...row };
  }

  app.get("/me", async (c) => {
    const actor = await current(c);
    if (!actor) return c.json({ user: null, companies: [], demoAvailable: !!options?.localDemo && !billing });
    const companies = await db.select({ id: s.companies.id, name: s.companies.name, role: s.memberships.role })
      .from(s.memberships).innerJoin(s.companies, eq(s.memberships.companyId, s.companies.id))
      .where(eq(s.memberships.userId, actor.id)).orderBy(s.companies.name);
    return c.json({ user: { id: actor.id, name: actor.name, email: actor.email }, companies, demoAvailable: false });
  });

  app.post("/profile", async (c) => {
    const actor = await current(c);
    if (!actor) return c.json({ error: "Inicia sesión." }, 401);
    const input = await read(c, z.object({ name: credentials.shape.name }));
    if (!input.success) return c.json({ error: "Introduce un nombre válido." }, 400);
    await db.update(s.user).set({ name: input.data.name }).where(eq(s.user.id, actor.id));
    return c.json({ ok: true });
  });

  app.post("/companies", async (c) => {
    const actor = await current(c);
    if (!actor) return c.json({ error: "Inicia sesión." }, 401);
    const input = await read(c, z.object({ name: credentials.shape.name }));
    if (!input.success) return c.json({ error: "Introduce un nombre de empresa válido." }, 400);
    const id = await db.transaction((tx) => createCompany(tx, input.data.name, actor));
    return c.json({ id }, 201);
  });

  app.post("/companies/:companyId/settings", async (c) => {
    const input = await read(c, z.object({ name: credentials.shape.name }));
    if (!input.success) return c.json({ error: "Introduce un nombre de empresa válido." }, 400);
    return db.transaction(async (tx) => {
      const grant = await access(c, true, tx, true);
      if (grant.denied) return grant.denied;
      if (!planAccess(statusOf(grant.company)).teamWritable) return readOnlyTeam(c);
      if (grant.company.name !== input.data.name) {
        await tx.update(s.companies).set({ name: input.data.name }).where(eq(s.companies.id, grant.company.id));
        await recordAccess(tx, grant.company.id, grant.actor.name, "company_renamed", input.data.name);
      }
      return c.json({ ok: true });
    });
  });

  app.get("/companies/:companyId/history", async (c) => {
    const grant = await access(c, true);
    if (grant.denied) return grant.denied;
    const input = z.coerce.number().int().min(1).max(10000).safeParse(c.req.query("page") ?? "1");
    if (!input.success) return c.json({ error: "Página inválida." }, 400);
    const { company } = grant;
    const columns = {
      id: s.accessHistory.id, actorName: s.accessHistory.actorName, action: s.accessHistory.action,
      target: s.accessHistory.target, role: s.accessHistory.role, createdAt: s.accessHistory.createdAt,
    };
    const events = await db.select(columns).from(s.accessHistory).where(eq(s.accessHistory.companyId, company.id))
      .orderBy(desc(s.accessHistory.createdAt), desc(s.accessHistory.id)).limit(31).offset((input.data - 1) * 30);
    return c.json({ events: events.slice(0, 30), hasMore: events.length > 30 });
  });

  async function register(c: Context, demo = false) {
    if (demo && (!options?.localDemo || billing)) return c.json({ error: "La cuenta demo no está disponible." }, 404);
    const parsed = await read(c, credentials.extend({ company: z.string().trim().min(2).max(100) }));
    if (!parsed.success) return c.json({ error: "Completa los campos; la contraseña debe tener al menos 12 caracteres." }, 400);
    const { name, email, password, company } = parsed.data;
    if (demo && (!/^demo-[a-f0-9-]{36}@example\.test$/.test(email) || name !== "Administrador demo" || company !== "Mi empresa demo")) {
      return c.json({ error: "Datos de demo inválidos." }, 400);
    }
    if (await current(c)) return c.json({ error: "Cierra tu sesión para registrar otra cuenta." }, 409);
    const passwordHash = await hashPassword(password);
    try {
      await db.transaction(async (tx) => {
        const userId = await createUser(tx, name, email, passwordHash, demo);
        await createCompany(tx, company, { id: userId, name });
      });
    } catch (error) {
      if (uniqueViolation(error)) return c.json({ error: "No se pudo usar este correo. Si ya tienes cuenta, inicia sesión." }, 409);
      throw error;
    }
    return c.json({ ok: true }, 201);
  }
  app.post("/register", (c) => register(c));
  app.post("/demo", (c) => register(c, true));

  app.get("/companies/:companyId", async (c) => {
    const grant = await access(c);
    if (grant.denied) return grant.denied;
    const { company, role } = grant;
    const status = statusOf(company);
    const [members, invitations] = await Promise.all([
      db.select({ id: s.user.id, name: s.user.name, email: s.user.email, role: s.memberships.role })
        .from(s.memberships).innerJoin(s.user, eq(s.user.id, s.memberships.userId))
        .where(eq(s.memberships.companyId, company.id)).orderBy(s.user.name),
      role === "admin" ? db.select({
        id: s.invitations.id, email: s.invitations.email, role: s.invitations.role, expiresAt: s.invitations.expiresAt,
      }).from(s.invitations).where(and(eq(s.invitations.companyId, company.id), activeInvite()))
        .orderBy(s.invitations.expiresAt) : [],
    ]);
    return c.json({
      id: company.id, name: company.name, role, members, invitations,
      permissions: planAccess(status),
      billing: {
        mode: billing ? "stripe" : options?.localDemo ? "demo" : "unavailable",
        status,
        cancelScheduled: !!billing && company.stripeCancelScheduled,
        portalAvailable: role === "admin" && !!billing && !!company.stripeCustomer && !!company.stripeStatus && company.stripeStatus !== "inactive",
      },
    });
  });

  app.get("/companies/:companyId/tasks", async (c) => {
    const grant = await access(c);
    if (grant.denied) return grant.denied;
    const parsed = z.object({
      q: z.string().trim().max(100).optional(), priority: z.enum(s.priorities).optional(),
      assignee: z.union([z.uuid(), z.literal("none")]).optional(), state: z.enum(s.taskStates).optional(),
      archived: z.enum(["0", "1"]).default("0"), page: z.coerce.number().int().min(1).max(10000).default(1),
    }).safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "Filtros inválidos." }, 400);
    const { q, priority, assignee, state, archived, page } = parsed.data;
    const search = q ? `%${q.replace(/[\\%_]/g, "\\$&")}%` : null;
    const rows = await db.select({
      id: s.tasks.id, title: s.tasks.title, detail: s.tasks.detail, state: s.tasks.state, priority: s.tasks.priority,
      dueDate: s.tasks.dueDate, assigneeId: s.tasks.assigneeId, archivedAt: s.tasks.archivedAt,
    }).from(s.tasks).where(and(
      eq(s.tasks.companyId, grant.company.id), archived === "1" ? isNotNull(s.tasks.archivedAt) : isNull(s.tasks.archivedAt),
      search ? or(ilike(s.tasks.title, search), ilike(s.tasks.detail, search)) : undefined,
      priority ? eq(s.tasks.priority, priority) : undefined, state ? eq(s.tasks.state, state) : undefined,
      assignee === "none" ? isNull(s.tasks.assigneeId) : assignee ? eq(s.tasks.assigneeId, assignee) : undefined,
    )).orderBy(desc(s.tasks.createdAt), desc(s.tasks.id)).limit(51).offset((page - 1) * 50);
    return c.json({ tasks: rows.slice(0, 50), hasMore: rows.length > 50 });
  });

  app.post("/companies/:companyId/tasks", async (c) => {
    const parsed = await read(c, taskInput);
    if (!parsed.success) return c.json({ error: "Revisa el título, la fecha y los datos de la tarea." }, 400);
    return db.transaction(async (tx) => {
      const grant = await access(c, false, tx, true);
      if (grant.denied) return grant.denied;
      if (!planAccess(statusOf(grant.company)).tasksWritable) return readOnlyTasks(c);
      if (!await validAssignee(tx, grant.company.id, parsed.data.assigneeId)) return c.json({ error: "El responsable no pertenece a esta empresa." }, 400);
      const [task] = await tx.insert(s.tasks).values({ ...parsed.data, companyId: grant.company.id }).returning({ id: s.tasks.id });
      return c.json(task, 201);
    });
  });

  app.post("/companies/:companyId/tasks/:taskId", async (c) => {
    const taskId = z.uuid().safeParse(c.req.param("taskId"));
    const parsed = await read(c, z.discriminatedUnion("action", [
      z.object({ action: z.literal("state"), state: z.enum(s.taskStates) }),
      taskInput.extend({ action: z.literal("edit") }),
      z.object({ action: z.literal("archive") }),
      z.object({ action: z.literal("restore") }),
    ]));
    if (!taskId.success || !parsed.success) return c.json({ error: "Acción o tarea inválida." }, 400);
    return db.transaction(async (tx) => {
      const { action } = parsed.data;
      const grant = await access(c, action === "archive" || action === "restore", tx, true);
      if (grant.denied) return grant.denied;
      if (!planAccess(statusOf(grant.company)).tasksWritable) return readOnlyTasks(c);
      const where = and(eq(s.tasks.id, taskId.data), eq(s.tasks.companyId, grant.company.id),
        action === "restore" ? isNotNull(s.tasks.archivedAt) : isNull(s.tasks.archivedAt));
      let values: Partial<typeof s.tasks.$inferInsert>;
      if (parsed.data.action === "edit") {
        const { title, detail, dueDate, assigneeId, priority } = parsed.data;
        if (!await validAssignee(tx, grant.company.id, assigneeId)) return c.json({ error: "El responsable no pertenece a esta empresa." }, 400);
        values = { title, detail, dueDate, assigneeId, priority };
      } else if (parsed.data.action === "state") values = { state: parsed.data.state };
      else values = { archivedAt: action === "archive" ? new Date() : null };
      const [task] = await tx.update(s.tasks).set(values).where(where).returning({ id: s.tasks.id });
      return task ? c.json({ ok: true }) : c.json({ error: "Tarea no disponible." }, 404);
    });
  });

  app.post("/companies/:companyId/members/:userId", async (c) => {
    const data = await read(c, z.discriminatedUnion("action", [
      z.object({ action: z.literal("role"), role: z.enum(tenantRoles) }),
      z.object({ action: z.literal("remove") }),
    ]));
    if (!data.success) return c.json({ error: "Acción o rol inválidos." }, 400);
    const userId = z.uuid().safeParse(c.req.param("userId"));
    if (!userId.success) return c.json({ error: "Miembro no disponible." }, 404);
    return db.transaction(async (tx) => {
      const grant = await access(c, true, tx, true);
      if (grant.denied) return grant.denied;
      if (!planAccess(statusOf(grant.company)).teamWritable) return readOnlyTeam(c);
      const companyId = grant.company.id;
      const target = and(eq(s.memberships.companyId, companyId), eq(s.memberships.userId, userId.data));
      const [member] = await tx.select({ role: s.memberships.role, email: s.user.email }).from(s.memberships)
        .innerJoin(s.user, eq(s.memberships.userId, s.user.id)).where(target);
      if (!member) return c.json({ error: "Miembro no disponible." }, 404);
      if (data.data.action === "role" && member.role === data.data.role) return c.json({ ok: true });
      if (member.role === "admin") {
        const admins = await tx.select({ id: s.memberships.userId }).from(s.memberships)
          .where(and(eq(s.memberships.companyId, companyId), eq(s.memberships.role, "admin"))).limit(2);
        if (admins.length < 2) return c.json({ error: "La empresa debe conservar al menos un administrador." }, 409);
      }
      if (data.data.action === "role") {
        await tx.update(s.memberships).set({ role: data.data.role }).where(target);
        await recordAccess(tx, companyId, grant.actor.name, "role_changed", member.email, data.data.role);
      } else {
        await tx.update(s.tasks).set({ assigneeId: null }).where(and(eq(s.tasks.companyId, companyId), eq(s.tasks.assigneeId, userId.data)));
        await tx.delete(s.memberships).where(target);
        await recordAccess(tx, companyId, grant.actor.name, "member_removed", member.email);
      }
      await tx.update(s.invitations).set({ revokedAt: new Date() }).where(and(
        eq(s.invitations.companyId, companyId), eq(s.invitations.email, member.email), activeInvite(),
      ));
      return c.json({ ok: true });
    });
  });

  app.post("/companies/:companyId/invitations", async (c) => {
    const data = await read(c, z.object({ email: credentials.shape.email, role: z.enum(tenantRoles) }));
    if (!data.success) return c.json({ error: "Introduce un correo y un rol válidos." }, 400);
    const result = await db.transaction(async (tx) => {
      const grant = await access(c, true, tx, true);
      if (grant.denied) return grant.denied;
      if (!planAccess(statusOf(grant.company)).teamWritable) return readOnlyTeam(c);
      const companyId = grant.company.id;
      const [member] = await tx.select({ id: s.user.id }).from(s.memberships).innerJoin(s.user, eq(s.user.id, s.memberships.userId))
        .where(and(eq(s.memberships.companyId, companyId), eq(s.user.email, data.data.email)));
      if (member) return c.json({ error: "Esta persona ya pertenece a la empresa." }, 409);
      const [pending] = await tx.select({ id: s.invitations.id }).from(s.invitations).where(and(
        eq(s.invitations.companyId, companyId), eq(s.invitations.email, data.data.email), activeInvite(),
      )).limit(1);
      if (pending) return c.json({ error: "Ya hay una invitación vigente. Revócala antes de generar otro enlace." }, 409);
      const token = randomBytes(32).toString("hex");
      const expiresAt = new Date(Date.now() + 7 * 86400000);
      await tx.insert(s.invitations).values({ ...data.data, companyId, tokenHash: hash(token), expiresAt });
      await recordAccess(tx, companyId, grant.actor.name, "invitation_created", data.data.email, data.data.role);
      return { url: `${origin}/#invite=${token}`, company: grant.company.name };
    });
    if (result instanceof Response) return result;
    options?.sendMail({
      to: data.data.email, subject: "Invitación a TenantDesk",
      text: `Te invitaron a ${result.company}. Abre este enlace en los próximos siete días:\n${result.url}`,
    });
    return c.json({ url: result.url }, 201);
  });

  app.post("/companies/:companyId/invitations/:id/revoke", async (c) => {
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) return c.json({ error: "Invitación no disponible." }, 404);
    return db.transaction(async (tx) => {
      const grant = await access(c, true, tx, true);
      if (grant.denied) return grant.denied;
      if (!planAccess(statusOf(grant.company)).teamWritable) return readOnlyTeam(c);
      const [changed] = await tx.update(s.invitations).set({ revokedAt: new Date() }).where(and(
        eq(s.invitations.id, id.data), eq(s.invitations.companyId, grant.company.id), activeInvite(),
      )).returning({ email: s.invitations.email });
      if (changed) await recordAccess(tx, grant.company.id, grant.actor.name, "invitation_revoked", changed.email);
      return changed ? c.json({ ok: true }) : c.json({ error: "Invitación no disponible." }, 404);
    });
  });

  app.post("/invitation", async (c) => {
    const data = await read(c, z.object({ token: z.string().regex(tokenFormat) }));
    if (!data.success) return c.json({ error: "Invitación no válida." }, 404);
    const [row] = await db.select({ invite: s.invitations, company: s.companies.name })
      .from(s.invitations).innerJoin(s.companies, eq(s.companies.id, s.invitations.companyId))
      .where(eq(s.invitations.tokenHash, hash(data.data.token)));
    if (!row || row.invite.acceptedAt || row.invite.revokedAt || row.invite.expiresAt <= new Date()) {
      return c.json({ error: "La invitación venció o ya no está disponible." }, 404);
    }
    const [existing] = await db.select({ id: s.user.id }).from(s.user).where(eq(s.user.email, row.invite.email));
    return c.json({ company: row.company, email: row.invite.email, role: row.invite.role, existing: !!existing });
  });

  app.post("/invitation/accept", async (c) => {
    const parsed = await read(c, z.object({
      token: z.string().regex(tokenFormat),
      name: credentials.shape.name.optional(),
      password: credentials.shape.password.optional(),
    }));
    if (!parsed.success) return c.json({ error: "Revisa tus datos y la invitación." }, 400);
    const { token, name, password } = parsed.data;
    const actor = await current(c);
    const tokenHash = hash(token);
    const [candidate] = await db.select({ companyId: s.invitations.companyId }).from(s.invitations)
      .where(and(eq(s.invitations.tokenHash, tokenHash), activeInvite()));
    if (!candidate) return c.json({ error: "La invitación venció o ya no está disponible." }, 404);
    const passwordHash = !actor && password && name ? await hashPassword(password) : undefined;
    try {
      return await db.transaction(async (tx) => {
        await lockCompany(tx, candidate.companyId);
        const [company] = await tx.select().from(s.companies).where(eq(s.companies.id, candidate.companyId));
        if (company && !planAccess(statusOf(company)).teamWritable) return readOnlyTeam(c);
        const [invite] = await tx.select().from(s.invitations).where(eq(s.invitations.tokenHash, tokenHash)).for("update");
        if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= new Date()) {
          return c.json({ error: "La invitación venció o ya no está disponible." }, 404);
        }
        if (actor && actor.email.toLowerCase() !== invite.email) return c.json({ error: "Usa la cuenta que recibió la invitación." }, 403);
        const [existing] = await tx.select({ id: s.user.id }).from(s.user).where(eq(s.user.email, invite.email));
        if (!actor && existing) return c.json({ error: "Inicia sesión con el correo invitado." }, 409);
        if (!actor && (!name || !passwordHash)) return c.json({ error: "Elige un nombre y contraseña." }, 400);
        const userId = actor?.id ?? await createUser(tx, name!, invite.email, passwordHash!);
        await tx.insert(s.memberships).values({ companyId: invite.companyId, userId, role: invite.role }).onConflictDoNothing();
        await tx.update(s.invitations).set({ acceptedAt: new Date() }).where(eq(s.invitations.id, invite.id));
        await recordAccess(tx, invite.companyId, actor?.name ?? name!, "invitation_accepted", invite.email, invite.role);
        return c.json({ companyId: invite.companyId, email: invite.email });
      });
    } catch (error) {
      if (uniqueViolation(error)) return c.json({ error: "Inicia sesión con el correo invitado." }, 409);
      throw error;
    }
  });

  app.post("/companies/:companyId/billing", async (c) => {
    const parsed = await read(c, z.object({ action: z.enum(["activate", "cancel", "portal"]) }));
    if (!parsed.success) return c.json({ error: "Acción inválida." }, 400);
    const { action } = parsed.data;
    return db.transaction(async (tx) => {
      const grant = await access(c, true, tx, true);
      if (grant.denied) return grant.denied;
      const { company } = grant;
      if (!billing) {
        if (!options?.localDemo) return c.json({ error: "La facturación no está configurada en este servidor." }, 503);
        if (action === "portal") return c.json({ error: "El portal solo está disponible con Stripe." }, 400);
        await tx.update(s.companies).set({ demoPlan: action === "activate" ? "active" : "canceled" }).where(eq(s.companies.id, company.id));
        return c.json({ ok: true });
      }
      const { client, priceId, portalId } = billing;
      if (action === "cancel") return c.json({ error: "Cancela el plan desde el portal de Stripe." }, 400);
      if (action === "portal") {
        if (!company.stripeCustomer) return c.json({ error: "Esta empresa aún no tiene una cuenta de facturación." }, 409);
        const configuration = await client.billingPortal.configurations.retrieve(portalId);
        if (!configuration.active || configuration.livemode || !configuration.features.subscription_cancel.enabled ||
          configuration.features.subscription_update.enabled) {
          return c.json({ error: "El portal debe permitir cancelar sin cambiar de plan." }, 503);
        }
        const portal = await client.billingPortal.sessions.create({
          customer: company.stripeCustomer, configuration: portalId, return_url: billingReturn(origin, company.id, "portal"),
        });
        return c.json({ url: portal.url });
      }
      const price = await client.prices.retrieve(priceId);
      if (!isMonthlyPlan(price)) return c.json({ error: "El precio configurado debe ser de prueba y cobrarse una vez al mes." }, 503);
      const customer = company.stripeCustomer ?? (await client.customers.create(
        { name: company.name, metadata: { companyId: company.id } }, { idempotencyKey: `tenantdesk-customer-${company.id}` },
      )).id;
      await tx.update(s.companies).set({ stripeCustomer: customer }).where(eq(s.companies.id, company.id));
      if ((await getCustomerSubscriptions(billing, customer)).anyOpen) {
        return c.json({ error: "Ya existe una suscripción. Usa el portal para gestionarla." }, 409);
      }
      if (company.stripeCheckout) {
        const previous = await client.checkout.sessions.retrieve(company.stripeCheckout);
        if (previous.status === "open" && previous.url) return c.json({ url: previous.url });
      }
      const checkout = await client.checkout.sessions.create({
        mode: "subscription", customer, line_items: [{ price: priceId, quantity: 1 }],
        success_url: billingReturn(origin, company.id, "checkout"), cancel_url: billingReturn(origin, company.id, "abandoned"),
      }, { idempotencyKey: `tenantdesk-checkout-${company.id}-${company.stripeCheckout ?? "first"}` });
      if (!checkout.url) throw new Error("Stripe no devolvió una URL de Checkout.");
      await tx.update(s.companies).set({ stripeCheckout: checkout.id }).where(eq(s.companies.id, company.id));
      return c.json({ url: checkout.url });
    });
  });

  app.get("/companies/:companyId/billing", async (c) => {
    const grant = await access(c);
    if (grant.denied) return grant.denied;
    if (!billing) return c.json({ price: null, nextBilling: null, invoices: [] });
    const { company, role } = grant;
    const customer = company.stripeCustomer;
    const [price, snapshot, records] = await Promise.all([
      billing.client.prices.retrieve(billing.priceId),
      customer && company.stripeStatus !== "canceled" && company.stripeStatus !== null
        ? getCustomerSubscriptions(billing, customer) : undefined,
      customer && role === "admin" ? billing.client.invoices.list({ customer, limit: 20 }) : undefined,
    ]);
    const subscription = snapshot?.subscription;
    const periodEnd = subscription?.items.data.find((item) => item.price.id === billing.priceId)?.current_period_end;
    const nextBilling = subscription && ["active", "trialing"].includes(subscription.status) &&
      !subscription.cancel_at_period_end && !subscription.cancel_at ? subscription.trial_end ?? periodEnd : null;
    const invoices = records?.data.filter((invoice) => !invoice.livemode && invoice.status !== "draft").map((invoice) => ({
      id: invoice.id, number: invoice.number, status: invoice.status, total: invoice.total,
      currency: invoice.currency, created: invoice.created,
      url: invoice.hosted_invoice_url?.startsWith("https://invoice.stripe.com/") ? invoice.hosted_invoice_url : null,
    })) ?? [];
    return c.json({
      price: isMonthlyPlan(price) ? { amount: price.unit_amount, currency: price.currency } : null,
      nextBilling: nextBilling ? new Date(nextBilling * 1000).toISOString() : null, invoices,
    });
  });

  app.post("/stripe/webhook", async (c) => {
    if (!billing) return c.json({ error: "Stripe no configurado." }, 404);
    let event: Stripe.Event;
    try {
      event = billing.client.webhooks.constructEvent(await c.req.text(), c.req.header("Stripe-Signature") ?? "", billing.webhookSecret);
    } catch {
      return c.json({ error: "Firma inválida." }, 400);
    }
    if (event.livemode) return c.json({ error: "Solo se acepta el modo prueba." }, 400);
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded" ||
      event.type === "checkout.session.async_payment_failed" || event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted" ||
      event.type === "invoice.paid" || event.type === "invoice.payment_failed") {
      const reference = event.data.object.customer;
      const customer = typeof reference === "string" ? reference : reference?.id;
      if (customer) await db.transaction(async (tx) => {
        const [company] = await tx.select({ id: s.companies.id }).from(s.companies)
          .where(eq(s.companies.stripeCustomer, customer)).for("update");
        if (!company) return;
        const { subscription } = await getCustomerSubscriptions(billing, customer);
        await tx.update(s.companies).set({
          stripeStatus: subscription?.status ?? "inactive",
          stripeCancelScheduled: !!subscription && isOpenSubscription(subscription.status) &&
            (subscription.cancel_at_period_end || subscription.cancel_at !== null),
        }).where(eq(s.companies.id, company.id));
      });
    }
    return c.json({ received: true });
  });
  return app;
}
