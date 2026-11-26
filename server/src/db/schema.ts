import { boolean, date, foreignKey, index, integer, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { tenantRoles } from "@tenantdesk/domain";
import { user } from "./auth-schema";

export * from "./auth-schema";

export const tenantRole = pgEnum("tenant_role", tenantRoles);

export const companies = pgTable("companies", {
  id: uuid().defaultRandom().primaryKey(),
  name: text().notNull(),
  demoPlan: text("demo_plan").default("inactive").notNull(),
  stripeCustomer: text("stripe_customer").unique(),
  stripeCheckout: text("stripe_checkout"),
  stripeStatus: text("stripe_status"),
  stripeCancelScheduled: boolean("stripe_cancel_scheduled").default(false).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

export const memberships = pgTable("memberships", {
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  userId: text("user_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  role: tenantRole().default("member").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.companyId, table.userId] }),
  index("memberships_user_id_idx").on(table.userId),
]);

export const invitations = pgTable("invitations", {
  id: uuid().defaultRandom().primaryKey(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  email: text().notNull(),
  role: tenantRole().notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
}, (t) => [index("invitations_company_idx").on(t.companyId)]);

export const taskStates = ["todo", "doing", "done"] as const;
export const taskState = pgEnum("task_state", taskStates);
export const priorities = ["low", "normal", "high"] as const;
export const priority = pgEnum("task_priority", priorities);
export const tasks = pgTable("tasks", {
  id: uuid().defaultRandom().primaryKey(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  title: text().notNull(),
  detail: text().default("").notNull(),
  state: taskState().default("todo").notNull(),
  priority: priority().default("normal").notNull(),
  dueDate: date("due_date"),
  assigneeId: text("assignee_id"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [
  index("tasks_company_created_idx").on(t.companyId, t.createdAt),
  index("tasks_company_assignee_idx").on(t.companyId, t.assigneeId),
  foreignKey({ name: "tasks_assignee_membership_fk", columns: [t.companyId, t.assigneeId], foreignColumns: [memberships.companyId, memberships.userId] }),
]);

export const accessHistory = pgTable("access_history", {
  id: uuid().defaultRandom().primaryKey(),
  companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
  actorName: text("actor_name").notNull(),
  action: text().notNull(),
  target: text(),
  role: tenantRole(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
}, (t) => [index("access_history_company_created_idx").on(t.companyId, t.createdAt)]);

export const requestLimits = pgTable("request_limits", {
  key: text().primaryKey(),
  count: integer().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (t) => [index("request_limits_expires_idx").on(t.expiresAt)]);
