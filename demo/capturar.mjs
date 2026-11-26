/* global process, console, fetch, URL, setTimeout, clearTimeout, document, addEventListener */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseEnv } from "node:util";
import { chromium } from "playwright-core";

const root = resolve(import.meta.dirname, "..");
const destination = resolve(process.argv[2] ?? join(import.meta.dirname, "material"));
const captures = join(destination, "capturas");
await mkdir(captures, { recursive: true });
const env = { ...process.env, ...parseEnv(await readFile(join(root, ".env"), "utf8")) };
for (const field of Object.keys(env)) if (field.startsWith("STRIPE_")) delete env[field];
const port = 31977;
const base = `http://127.0.0.1:${port}`;
const inbox = "http://127.0.0.1:8025";
const seed = randomUUID().slice(0, 7);
const admin = `ana-demo-${seed}@example.test`;
const member = `leo-demo-${seed}@example.test`;
const password = randomUUID();
const recovered = randomUUID();
const companyName = `Estudio Norte`;
const companyTwo = `Taller Sur`;
const { Client } = await import("pg");
const dbUri = new URL(env.DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(dbUri.hostname));
const db = new Client({ connectionString: dbUri.href });
await db.connect();
const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
  cwd: join(root, "server"), env: { ...env, NODE_ENV: "development", API_HOST: "127.0.0.1", API_PORT: String(port),
    BETTER_AUTH_URL: base, BETTER_AUTH_SECRET: randomUUID() + randomUUID(), SERVE_LOCAL_BUILD: "1",
    SMTP_HOST: "127.0.0.1", SMTP_PORT: "1025", SMTP_USER: "", SMTP_PASSWORD: "" }, stdio: ["ignore", "pipe", "inherit"],
});
const mailIds = new Set();
let browser, context, page;
const chapters = [];
let timeOrigin;
const enc = (q) => encodeURIComponent(q);
async function linkFor(email, subject) {
  for (let i = 0; i < 24; i++) {
    const data = await fetch(`${inbox}/api/v1/search?query=${enc(`to:${email}`)}`).then((r) => r.json());
    const found = data.messages.find((item) => item.Subject === subject);
    if (found) {
      mailIds.add(found.ID);
      const raw = await fetch(`${inbox}/api/v1/message/${found.ID}`).then((r) => r.json());
      const url = new URL(raw.Text.match(/https?:\/\/\S+/)?.[0]);
      assert.equal(url.origin, base);
      return url.href;
    }
    await delay(180);
  }
  throw Error(`No llegó el correo: ${subject}`);
}
const chapter = (title, subtitle, voice) => chapters.push({ start: Math.max(0, (Date.now() - timeOrigin) / 1000), title, subtitle, voice });
const pause = delay;
const btn = (name) => page.getByRole("button", { name, exact: true });
const fill = (id, value) => page.locator(`#${id}`).fill(value);
const view = async (name) => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(captures, `${name}.png`), animations: "disabled", fullPage: true });
  await pause(1100);
};
async function login(email, pass) {
  await fill("email", email);
  await fill("password", pass);
  await btn("Entrar").click();
}
async function task(title, detail, priority, assignee = "Ana Torres") {
  await fill("new-title", title);
  await fill("new-detail", detail);
  await fill("new-date", "2030-06-14");
  await page.locator("#new-priority").selectOption(priority);
  await page.locator("#new-assignee").selectOption({ label: assignee });
  await btn("Crear tarea").click();
  await page.getByText(title, { exact: true }).waitFor();
}
async function invitation(email) {
  await fill("invite-email", email);
  await btn("Generar enlace").click();
  await page.getByText("Comparte este enlace de forma privada").waitFor();
}
try {
  await new Promise((done, fail) => {
    const timeout = setTimeout(() => fail(Error("La app de captura no arrancó.")), 15000);
    child.once("error", fail);
    child.once("exit", (code) => { clearTimeout(timeout); fail(Error(`API: ${code}`)); });
    child.stdout.on("data", (data) => {
      if (data.toString().includes("API escuchando")) { clearTimeout(timeout); done(); }
    });
  });
  browser = await chromium.launch({ channel: "chrome" });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, recordVideo: { dir: destination, size: { width: 1440, height: 900 } } });
  await context.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "#share-invite{color:transparent!important;text-shadow:0 0 8px #514664;user-select:none}";
      document.head.append(style);
      const pointer = document.createElement("div");
      pointer.setAttribute("aria-hidden", "true");
      Object.assign(pointer.style, { position: "fixed", top: "0", left: "0", pointerEvents: "none", zIndex: "2147483647",
        width: "18px", height: "18px", borderRadius: "50%", border: "2px solid #6240db", background: "#ffffffa0",
        opacity: "0", transform: "translate(-30px,-30px)" });
      document.body.append(pointer);
      addEventListener("pointermove", (event) => {
        pointer.style.opacity = "1"; pointer.style.transform = `translate(${event.clientX - 9}px,${event.clientY - 9}px)`;
      });
      addEventListener("pointerdown", () => { pointer.style.background = "#6240dba0"; });
      addEventListener("pointerup", () => { pointer.style.background = "#ffffffa0"; });
    }, { once: true });
  });
  timeOrigin = Date.now();
  page = await context.newPage();
  page.setDefaultTimeout(12000);
  chapter("Acceso y alta de empresa", "Registro, correo y primer administrador", "TenantDesk organiza el trabajo de un equipo sin mezclar los datos entre empresas. Creamos un espacio y verificamos el correo de su administrador.");
  await page.goto(base);
  await page.getByRole("heading", { name: "Inicia sesión" }).waitFor();
  await view("01-inicio-de-sesion");
  await btn("Registrar mi empresa").click();
  await page.getByRole("heading", { name: "Registra tu empresa" }).waitFor();
  await view("02-registro-de-empresa");
  await fill("name", "Ana Torres");
  await fill("company", companyName);
  await fill("email", admin);
  await fill("password", password);
  await btn("Crear empresa").click();
  await page.getByText("Abre el enlace que enviamos", { exact: false }).waitFor();
  await view("03-verificacion-pendiente");
  await page.goto(await linkFor(admin, "Verifica tu correo en TenantDesk"));
  await page.getByText("Correo verificado", { exact: false }).waitFor();
  await view("04-correo-verificado");
  await login(admin, password);
  await page.getByRole("heading", { name: companyName, exact: true }).waitFor();
  await view("05-panel-administrador");

  chapter("Plan y tablero", "Activa la demo y organiza el trabajo", "Activamos el plan en modo demo, sin tarjeta ni cobros. El equipo puede crear tareas, asignar responsables y fijar prioridades y fechas.");
  await btn("Activar plan demo").click();
  await btn("Crear tarea").waitFor();
  await view("06-plan-activo");
  await task("Preparar cierre mensual", "Consolidar los entregables y revisar pendientes.", "high");
  await page.getByRole("combobox", { name: "Estado de Preparar cierre mensual" }).selectOption("doing");
  await task("Validar accesos del equipo", "Comprobar quién puede editar y archivar.", "normal");
  await page.getByRole("combobox", { name: "Estado de Validar accesos del equipo" }).selectOption("done");
  await task("Planificar la próxima entrega", "Definir alcance y fechas con el equipo.", "low");
  await page.locator("#tasks-heading").scrollIntoViewIfNeeded();
  await view("07-tablero-de-tareas");
  chapter("Editar, filtrar y archivar", "Las tareas archivadas se pueden restaurar", "Aquí editamos una tarea, buscamos las de alta prioridad y archivamos la que ya no necesitamos. El archivo permite restaurarla sin perder información.");
  await page.getByRole("button", { name: "Editar tarea Preparar cierre mensual" }).click();
  await page.locator(".task-card form").waitFor();
  await view("08-edicion-de-tarea");
  await page.locator(".task-card form input[name$='-detail']").fill("Revisar entregables y compartir el resumen.");
  await btn("Guardar cambios").click();
  await page.getByText("Revisar entregables y compartir el resumen.").waitFor();
  await page.locator("#filter-priority").selectOption("high");
  await btn("Filtrar").click();
  await page.getByText("Planificar la próxima entrega", { exact: true }).waitFor({ state:"hidden" });
  await view("09-tablero-filtrado");
  await page.getByRole("button", { name: "Archivar tarea Preparar cierre mensual" }).click();
  await btn("Archivadas").click();
  await page.getByRole("button", { name: "Restaurar tarea Preparar cierre mensual" }).waitFor();
  await view("10-tareas-archivadas");
  await page.getByRole("button", { name: "Restaurar tarea Preparar cierre mensual" }).click();
  await btn("Tareas activas").click();
  await btn("Limpiar filtros").click();

  chapter("Invitación y rol de miembro", "Mismo equipo, permisos distintos", "La administradora genera una invitación de un solo uso. El nuevo miembro confirma su cuenta y ve el tablero, pero no puede gestionar la facturación ni los accesos.");
  await invitation(member);
  await view("11-invitacion-generada");
  const invite = await linkFor(member, "Invitación a TenantDesk");
  await btn("Cerrar sesión").click();
  await page.getByRole("heading", { name: "Inicia sesión" }).waitFor();
  await page.goto(invite);
  await btn("Aceptar invitación").waitFor();
  await view("12-aceptar-invitacion");
  await fill("name", "Leo Rivera");
  await fill("password", password);
  await btn("Aceptar invitación").click();
  await page.getByRole("heading", { name: "Inicia sesión" }).waitFor();
  await page.goto(await linkFor(member, "Verifica tu correo en TenantDesk"));
  await login(member, password);
  await page.getByText("Solo un administrador puede cambiar el plan.").waitFor();
  await view("13-panel-miembro");
  await btn("Cerrar sesión").click();
  await page.getByRole("heading", { name: "Inicia sesión" }).waitFor();
  await login(admin, password);
  await page.getByRole("button", { name: "Gestionar acceso de Leo Rivera" }).click();
  await page.getByText("Nuevo rol", { exact: true }).waitFor();
  await view("14-gestion-de-acceso");
  await page.getByRole("button", { name: "Gestionar acceso de Leo Rivera" }).click();

  chapter("Cuenta, empresas e historial", "Aislamiento con una sola cuenta", "La misma cuenta puede crear otro espacio independiente. Los cambios de acceso quedan en el historial de cada empresa, no en una lista compartida.");
  await page.getByText("Mi cuenta y empresas", { exact: true }).click();
  await page.locator("#profile-name").waitFor();
  await view("15-cuenta-y-empresas");
  await fill("new-company", companyTwo);
  await btn("Crear otra empresa").click();
  await page.getByRole("heading", { name: companyTwo, exact: true }).waitFor();
  await view("16-segunda-empresa-aislada");
  await page.getByRole("combobox", { name: "Empresa activa" }).selectOption({ label: companyName });
  await page.getByRole("heading", { name: companyName, exact: true }).waitFor();
  await page.getByText("Ajustes de empresa", { exact: true }).click();
  await page.getByText("Historial de accesos", { exact: true }).click();
  await page.getByText("Aceptó una invitación", { exact: true }).waitFor();
  await view("17-ajustes-e-historial");
  await page.getByText("Ajustes de empresa", { exact: true }).click();
  await page.getByText("Mi cuenta y empresas", { exact: true }).click();

  chapter("Cancelar y recuperar acceso", "Los datos permanecen en solo lectura", "Al cancelar el plan, las tareas siguen visibles en solo lectura. Para recuperar la cuenta, el enlace de correo permite definir una nueva contraseña y cerrar las sesiones anteriores.");
  await btn("Cancelar plan demo").click();
  await page.getByText("Cancelada", { exact: true }).first().waitFor();
  await view("18-plan-cancelado-y-solo-lectura");
  await btn("Cerrar sesión").click();
  await btn("Olvidé mi contraseña").click();
  await page.getByRole("heading", { name: "Recupera tu acceso" }).waitFor();
  await view("19-solicitud-de-recuperacion");
  await fill("email", admin);
  await btn("Enviar enlace").click();
  await page.getByText("Si existe una cuenta", { exact: false }).waitFor();
  await page.goto(await linkFor(admin, "Restablece tu contraseña en TenantDesk"));
  await btn("Guardar contraseña").waitFor();
  await view("20-cambio-de-contrasena");
  await fill("password", recovered);
  await fill("confirm-password", recovered);
  await btn("Guardar contraseña").click();
  await page.getByText("Contraseña actualizada", { exact: false }).waitFor();
  await view("21-contrasena-actualizada");
  await pause(1300);

  const video = page.video();
  await context.close();
  context = undefined;
  await rename(await video.path(), join(destination, "grabacion.webm"));
  await writeFile(join(destination, "capitulos.json"), `${JSON.stringify(chapters, null, 2)}\n`);
  console.log(`Grabación continua y capturas guardadas en ${destination}.`);
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  child.kill();
  try {
    await db.query(`DELETE FROM companies c WHERE c.name = ANY($1::text[]) AND EXISTS
      (SELECT 1 FROM memberships m JOIN "user" u ON m.user_id=u.id WHERE m.company_id=c.id AND u.email=$2)`, [[companyName, companyTwo], admin]);
    await db.query('DELETE FROM "user" WHERE email = ANY($1::text[])', [[admin, member]]);
  } finally {
    await db.end();
    for (const id of mailIds) await fetch(`${inbox}/api/v1/message/${id}`, { method: "DELETE" }).catch(() => {});
  }
}
