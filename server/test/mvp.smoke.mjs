import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";

const url = new URL(process.env.DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "Utiliza una base local.");
const testEnv = { ...process.env };
for (const key of Object.keys(testEnv)) if (key.startsWith("STRIPE_")) delete testEnv[key];
const slot = createServer();
await new Promise((resolve, reject) => { slot.once("error", reject); slot.listen(0, "127.0.0.1", resolve); });
const port = slot.address().port;
await new Promise((resolve) => slot.close(resolve));
const origin = `http://127.0.0.1:${port}`;
const smtpInbox = "http://127.0.0.1:8025";
const secret = randomUUID() + randomUUID();
const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  env: { ...testEnv, NODE_ENV: "development", API_HOST: "127.0.0.1", API_PORT: String(port),
    SMTP_HOST: "127.0.0.1", SMTP_PORT: "1025", SMTP_USER: "", SMTP_PASSWORD: "",
    BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret, SERVE_LOCAL_BUILD: process.argv.includes("--browser") ? "1" : "0" },
  stdio: ["ignore", "pipe", "inherit"],
});
const id = randomUUID();
const password = randomUUID();
const admin = { name: "Admin prueba", email: `admin-${id}@example.test`, company: `Prueba A ${id}`, password };
const other = { name: "Otro admin", email: `other-${id}@example.test`, company: `Prueba B ${id}`, password };
const member = { name: "Miembro prueba", email: `member-${id}@example.test`, password };
const extraName = `Prueba adicional ${id}`;
const renamed = `Prueba editada ${id}`;

async function request(path, options = {}) {
  const { body, cookie, status = 200, trusted = true } = options;
  const headers = body ? { "Content-Type": "application/json", Origin: trusted ? origin : "https://other.example.test" } : {};
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(origin + path, { method: body ? "POST" : "GET", headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(8000) });
  assert.equal(response.status, status, `${path}: HTTP ${response.status}`);
  return {
    data: await response.json(),
    cookie: response.headers.getSetCookie().find((value) => value.includes("session_token="))?.split(";")[0],
  };
}
const product = (path, options) => request(`/api/product${path}`, options);
const messages = new Set();
async function mailLink(email, subject) {
  for (let i = 0; i < 25; i++) {
    const address = `${smtpInbox}/api/v1/search?query=` + encodeURIComponent(`to:${email}`);
    const { messages: list } = await fetch(address, { signal: AbortSignal.timeout(2000) }).then((r) => r.json());
    const item = list.find((mail) => mail.Subject === subject);
    if (item) {
      messages.add(item.ID);
      const mail = await fetch(`${smtpInbox}/api/v1/message/${item.ID}`, { signal: AbortSignal.timeout(2000) }).then((r) => r.json());
      const link = mail.Text.match(/https?:\/\/\S+/)?.[0];
      assert.ok(link);
      assert.equal(new URL(link).origin, origin);
      return link;
    }
    await delay(180);
  }
  throw new Error(`No llegó el correo local: ${subject}`);
}
async function login(user, status = 200, inputPassword = password) {
  const { cookie, data } = await request("/api/auth/sign-in/email", {
    body: { email: user.email, password: inputPassword, callbackURL: `${origin}/?account=verified` }, status,
  });
  if (status !== 200) return data;
  assert.ok(cookie);
  return cookie;
}
async function verify(user) {
  assert.equal((await login(user, 403)).code, "EMAIL_NOT_VERIFIED");
  const link = await mailLink(user.email, "Verifica tu correo en TenantDesk");
  const response = await fetch(link, { redirect: "manual" });
  assert.match(response.headers.get("location"), /\?account=verified$/);
  return login(user);
}

async function browserCheck() {
  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(12000);
    const title = "Tarea desde Chrome";
    const edited = "Tarea editada desde Chrome";
    await page.goto(origin);
    await page.locator("#email").fill(admin.email);
    await page.locator("#password").fill(password);
    await page.getByRole("button", { name: "Entrar", exact: true }).click();
    await page.getByRole("combobox", { name: "Empresa activa" }).selectOption({ label: renamed });
    await page.getByRole("heading", { name: renamed, exact: true }).waitFor();
    await page.getByText("Mi cuenta y empresas", { exact: true }).click();
    await page.locator("#profile-name").fill("Perfil desde Chrome");
    await page.getByRole("button", { name: "Guardar perfil" }).click();
    await page.getByText("Perfil actualizado.", { exact: true }).waitFor();
    const activate = page.getByRole("button", { name: "Activar plan demo" });
    if (await activate.isVisible()) await activate.click();
    await page.locator("#new-title").fill(title);
    await page.locator("#new-priority").selectOption("high");
    await page.locator("#new-date").fill("2032-01-10");
    await page.locator("#new-assignee").selectOption({ label: "Perfil desde Chrome" });
    await page.getByRole("button", { name: "Crear tarea" }).click();
    await page.getByRole("button", { name: `Editar tarea ${title}` }).click();
    const edit = page.locator(".task-card form");
    await edit.locator("input[name$='-title']").fill(edited);
    await edit.getByRole("button", { name: "Guardar cambios" }).click();
    await page.getByText(edited, { exact: true }).waitFor();
    await page.locator("#q").fill("no existe esta tarea");
    await page.getByRole("button", { name: "Filtrar", exact: true }).click();
    await page.getByText(edited, { exact: true }).waitFor({ state: "hidden" });
    await page.getByRole("button", { name: "Limpiar filtros" }).click();
    await page.getByRole("button", { name: `Archivar tarea ${edited}` }).click();
    await page.getByRole("button", { name: "Archivadas", exact: true }).click();
    await page.getByRole("button", { name: `Restaurar tarea ${edited}` }).click();
    await page.getByRole("button", { name: "Tareas activas" }).click();
    await page.getByText(edited, { exact: true }).waitFor();
    await page.getByText("Historial de accesos", { exact: true }).waitFor({ state: "hidden" });
    await page.getByText("Ajustes de empresa", { exact: true }).click();
    await page.getByText("Historial de accesos", { exact: true }).click();
    await page.getByText("Renombró la empresa", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Cancelar plan demo" }).click();
    await page.getByText("Solo lectura", { exact: true }).waitFor();
    await page.getByText(edited, { exact: true }).waitFor();
    console.log("Chrome: acceso, tablero, filtros, archivo, historial y solo lectura OK.");
  } finally { await browser.close(); }
}

const db = new Client({ connectionString: url.href });
try {
  await db.connect();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No arrancó el servidor local de prueba.")), 12000);
    child.stdout.on("data", (chunk) => { if (chunk.toString().includes("API escuchando")) { clearTimeout(timer); resolve(); } });
    child.once("exit", (code) => { clearTimeout(timer); reject(new Error(`El servidor de prueba salió: ${code}`)); });
  });
  assert.deepEqual((await request("/api/ready")).data, { status: "ready" });
  await product("/register", { body: admin, trusted: false, status: 403 });
  await product("/register", { body: admin, status: 201 });
  await product("/register", { body: other, status: 201 });
  let adminCookie = await verify(admin);
  const otherCookie = await verify(other);
  const [{ id: a }] = (await product("/me", { cookie: adminCookie })).data.companies;
  const [{ id: b }] = (await product("/me", { cookie: otherCookie })).data.companies;
  const company = `/companies/${a}`;
  const extra = await product("/companies", { cookie: adminCookie, body: { name: extraName }, status: 201 });
  await product("/profile", { cookie: adminCookie, body: { name: "Perfil editado" } });
  assert.equal((await product("/me", { cookie: adminCookie })).data.user.name, "Perfil editado");
  assert.equal((await product("/me", { cookie: adminCookie })).data.companies.length, 2);
  await product(`${company}/settings`, { cookie: adminCookie, body: { name: renamed } });
  assert.equal((await product(company, { cookie: adminCookie })).data.name, renamed);
  assert.equal((await product(`/companies/${extra.data.id}`, { cookie: adminCookie })).data.billing.status, "inactive");
  await product(company, { status: 401 });
  await product(`/companies/${b}`, { cookie: adminCookie, status: 404 });

  const invite = await product(`${company}/invitations`, { cookie: adminCookie, body: { email: member.email, role: "member" }, status: 201 });
  await product(`${company}/invitations`, { cookie: adminCookie, body: { email: member.email, role: "admin" }, status: 409 });
  const token = new URLSearchParams(new URL(invite.data.url).hash.slice(1)).get("invite");
  assert.equal(await mailLink(member.email, "Invitación a TenantDesk"), invite.data.url);
  assert.equal((await product("/invitation", { body: { token } })).data.email, member.email);
  await product("/invitation/accept", { cookie: otherCookie, body: { token }, status: 403 });
  await product("/invitation/accept", { body: { token, name: member.name, password } });
  await product("/invitation/accept", { body: { token, name: member.name, password }, status: 404 });
  const memberCookie = await verify(member);
  await product(`${company}/history`, { cookie: memberCookie, status: 403 });
  await product(`${company}/history`, { cookie: otherCookie, status: 404 });
  const { data: details } = await product(company, { cookie: memberCookie });
  assert.equal(details.role, "member");
  assert.equal(details.members.length, 2);
  const adminId = details.members.find((person) => person.email === admin.email).id;
  const memberId = details.members.find((person) => person.email === member.email).id;
  const adminPath = `${company}/members/${adminId}`;
  const memberPath = `${company}/members/${memberId}`;
  await product(`${company}/invitations`, { cookie: adminCookie, body: { email: member.email, role: "admin" }, status: 409 });
  await product(`${company}/invitations`, { cookie: memberCookie, body: { email: other.email, role: "admin" }, status: 403 });
  await product(memberPath, { cookie: memberCookie, body: { action: "role", role: "admin" }, status: 403 });
  await product(memberPath, { cookie: otherCookie, body: { action: "remove" }, status: 404 });
  await product(`/companies/${b}/members/${memberId}`, { cookie: otherCookie, body: { action: "remove" }, status: 404 });
  await product(adminPath, { cookie: adminCookie, body: { action: "remove" }, status: 409 });
  await product(adminPath, { cookie: adminCookie, body: { action: "role", role: "member" }, status: 409 });
  await product(`${company}/billing`, { cookie: memberCookie, body: { action: "activate" }, status: 403 });
  await product(`${company}/tasks`, { cookie: adminCookie, body: { title: "Preparar cierre" }, status: 403 });
  await product(`${company}/billing`, { cookie: adminCookie, body: { action: "activate" } });
  assert.equal((await product(company, { cookie: adminCookie })).data.billing.status, "active");
  assert.equal((await product(`/companies/${b}`, { cookie: otherCookie })).data.billing.status, "inactive");
  const { data: task } = await product(`${company}/tasks`, { cookie: memberCookie,
    body: { title: "Preparar cierre 100%", assigneeId: memberId, dueDate: "2031-04-12", priority: "high" }, status: 201 });
  const taskPath = `${company}/tasks/${task.id}`;
  const otherId = (await product("/me", { cookie: otherCookie })).data.user.id;
  await product(taskPath, { cookie: adminCookie, body: { action: "edit", title: "Cruce", assigneeId: otherId }, status: 400 });
  await product(taskPath, { cookie: memberCookie, body: { action: "edit", title: "Preparar cierre 100%", detail: "Cierre del mes", assigneeId: memberId, dueDate: "2031-04-12", priority: "high" } });
  await product(taskPath, { cookie: memberCookie, body: { action: "state", state: "doing" } });
  const filtered = (await product(`${company}/tasks?q=%25&priority=high&assignee=${memberId}&state=doing`, { cookie: adminCookie })).data.tasks;
  assert.equal(filtered[0].id, task.id);
  assert.equal(filtered[0].dueDate, "2031-04-12");
  assert.equal((await product(`${company}/tasks?priority=low`, { cookie: adminCookie })).data.tasks.length, 0);
  await product(taskPath, { cookie: memberCookie, body: { action: "archive" }, status: 403 });
  await product(taskPath, { cookie: adminCookie, body: { action: "archive" } });
  assert.equal((await product(`${company}/tasks`, { cookie: adminCookie })).data.tasks.length, 0);
  assert.equal((await product(`${company}/tasks?archived=1`, { cookie: adminCookie })).data.tasks[0].id, task.id);
  await product(taskPath, { cookie: adminCookie, body: { action: "restore" } });
  assert.deepEqual((await product(`/companies/${b}/tasks`, { cookie: otherCookie })).data.tasks, []);
  await product(`${company}/tasks`, { cookie: otherCookie, status: 404 });
  await product(`${company}/billing`, { cookie: adminCookie, body: { action: "cancel" } });
  assert.equal((await product(company, { cookie: adminCookie })).data.billing.status, "canceled");
  assert.equal((await product(`${company}/tasks`, { cookie: adminCookie })).data.tasks[0].state, "doing");
  await product(taskPath, { cookie: adminCookie, body: { action: "state", state: "done" }, status: 403 });
  await product(memberPath, { cookie: adminCookie, body: { action: "role", role: "admin" }, status: 403 });
  await product(`${company}/billing`, { cookie: adminCookie, body: { action: "activate" } });
  await product(taskPath, { cookie: adminCookie, body: { action: "state", state: "done" } });
  if (process.argv.includes("--browser")) await browserCheck();
  await product(`${company}/billing`, { cookie: adminCookie, body: { action: "activate" } });
  const resetPath = "/api/auth/request-password-reset";
  const redirectTo = `${origin}/?account=reset`;
  const reset = await request(resetPath, { body: { email: admin.email, redirectTo } });
  for (let i = 0; i < 5; i++) {
    const unknown = await request(resetPath, { body: { email: `missing-${id}@example.test`, redirectTo } });
    assert.deepEqual(unknown.data, reset.data);
  }
  await request(resetPath, { body: { email: admin.email, redirectTo }, status: 429 });
  const resetLink = await mailLink(admin.email, "Restablece tu contraseña en TenantDesk");
  const resetResponse = await fetch(resetLink, { redirect: "manual" });
  const resetToken = new URL(resetResponse.headers.get("location"), origin).searchParams.get("token");
  assert.ok(resetToken);
  const newPassword = randomUUID();
  await request("/api/auth/reset-password", { body: { token: resetToken, newPassword } });
  await request("/api/auth/reset-password", { body: { token: resetToken, newPassword }, status: 400 });
  await product(company, { cookie: adminCookie, status: 401 });
  await login(admin, 401);
  adminCookie = await login(admin, 200, newPassword);
  const secondSession = await login(admin, 200, newPassword);
  const changedPassword = randomUUID();
  const changed = await request("/api/auth/change-password", { cookie: adminCookie,
    body: { currentPassword: newPassword, newPassword: changedPassword, revokeOtherSessions: true } });
  assert.ok(changed.cookie);
  adminCookie = changed.cookie;
  await product(company, { cookie: secondSession, status: 401 });
  await product(memberPath, { cookie: adminCookie, body: { action: "role", role: "admin" } });
  assert.equal((await product(company, { cookie: memberCookie })).data.role, "admin");
  const demote = (path, cookie) => fetch(`${origin}/api/product${path}`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
    body: JSON.stringify({ action: "role", role: "member" }), signal: AbortSignal.timeout(8000),
  });
  const results = await Promise.all([demote(adminPath, adminCookie), demote(memberPath, memberCookie)]);
  assert.deepEqual(results.map((result) => result.status).sort(), [200, 409]);
  const memberKeptAdmin = results[1].status === 409;
  const remainingAdmin = memberKeptAdmin ? memberCookie : adminCookie;
  const removedCookie = memberKeptAdmin ? adminCookie : memberCookie;
  await product(memberKeptAdmin ? adminPath : memberPath, { cookie: remainingAdmin, body: { action: "remove" } });
  await product(company, { cookie: removedCookie, status: 404 });
  assert.ok(!(await product("/me", { cookie: removedCookie })).data.companies.some((item) => item.id === a));
  assert.equal((await product(company, { cookie: remainingAdmin })).data.members.length, 1);
  const actions = (await product(`${company}/history`, { cookie: remainingAdmin })).data.events.map((event) => event.action);
  for (const action of ["company_created", "company_renamed", "invitation_created", "invitation_accepted", "role_changed", "member_removed"]) assert.ok(actions.includes(action));
  console.log("Registro, correo, recuperación, límite de intentos, roles, tareas, solo lectura y aislamiento: OK.");
} finally {
  child.kill();
  try {
    await db.query(`DELETE FROM companies AS c WHERE c.name = ANY($1::text[])
      AND EXISTS (SELECT 1 FROM memberships AS m JOIN "user" AS u ON u.id = m.user_id
        WHERE m.company_id = c.id AND u.email = ANY($2::text[]))`, [[admin.company, other.company, extraName, renamed], [admin.email, other.email, member.email]]);
    await db.query('DELETE FROM "user" WHERE email = ANY($1::text[])', [[admin.email, other.email, member.email]]);
    const limits = ["/api/auth/sign-in/email", "/api/auth/request-password-reset", "/api/auth/reset-password",
      "/api/auth/change-password", "/api/product/companies", "/api/product/register", "/api/product/invitation/accept"].map((path) =>
      createHmac("sha256", secret).update(`127.0.0.1:${path}`).digest("hex"));
    await db.query("DELETE FROM request_limits WHERE key = ANY($1::text[])", [limits]);
  } finally {
    await db.end();
    await Promise.allSettled([...messages].map((message) => fetch(`${smtpInbox}/api/v1/message/${message}`, { method: "DELETE", signal: AbortSignal.timeout(1500) })));
  }
}
