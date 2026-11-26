import { spawn } from "node:child_process";
import { readFile, writeFile, access } from "node:fs/promises";
import { parseEnv } from "node:util";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const win = process.platform === "win32";
if (win) process.env.NODE_USE_SYSTEM_CA ??= "1";
const children = new Set();
let stopping = false;
const start = (exe, args, options = {}) => {
  const child = spawn(exe, args, { stdio: "inherit", ...options });
  children.add(child);
  child.once("close", () => children.delete(child));
  return child;
};
const wait = (child) => new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("close", (code) => resolve(code));
});
const run = async (exe, args, options) => {
  if (await wait(start(exe, args, options)) !== 0) throw Error(`Falló ${exe} ${args[0] ?? ""}.`);
};
function stop() {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (!child.pid) continue;
    if (win) spawn("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" }).on("error", () => child.kill());
    else child.kill("SIGTERM");
  }
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

const npm = (args) => win ? run("cmd.exe", ["/d", "/c", "npm.cmd", ...args]) : run("npm", args);
const initial = parseEnv(await readFile(".env", "utf8").catch(() => ""));
const origin = new URL(initial.BETTER_AUTH_URL || "http://127.0.0.1:5187").origin;
const responds = async (url, ready = false) => {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return r.ok && (!ready || (await r.json()).status === "ready");
  } catch { return false; }
};

async function stripeListener(config) {
  const key = config.STRIPE_SECRET_KEY;
  if (!key) return;
  if (!key.startsWith("sk_test_") || !config.STRIPE_PRICE_ID || !config.STRIPE_PORTAL_CONFIGURATION_ID) {
    throw Error("Revisa la clave de prueba, el precio y el portal de Stripe en .env.");
  }
  let exe = process.env.TENANTDESK_STRIPE_CLI || "stripe";
  if (win && !process.env.TENANTDESK_STRIPE_CLI && process.env.LOCALAPPDATA) {
    const candidate = join(process.env.LOCALAPPDATA, "Programs", "StripeCLI", "v1.55.15", "stripe.exe");
    if (await access(candidate).then(() => true, () => false)) exe = candidate;
  }
  const child = start(exe, ["listen", "--color", "off", "--events",
    "checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.paid,invoice.payment_failed",
    "--forward-to", `${origin}/api/product/stripe/webhook`],
  { env: { ...process.env, STRIPE_API_KEY: key }, stdio: ["ignore", "pipe", "pipe"] });
  const secret = await new Promise((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => reject(Error("Stripe CLI no quedó lista. Comprueba la conexión con Stripe.")), 22000);
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (data) => {
        buffer = (buffer + data.toString()).slice(-8000);
        const match = buffer.match(/whsec_[A-Za-z0-9_]+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
    }
    child.once("error", () => { clearTimeout(timer); reject(Error("Instala Stripe CLI o define TENANTDESK_STRIPE_CLI.")); });
    child.once("close", () => { clearTimeout(timer); reject(Error("Stripe CLI se detuvo antes de conectarse.")); });
  });
  if (secret !== config.STRIPE_WEBHOOK_SECRET) {
    const original = await readFile(".env", "utf8");
    const setting = /^STRIPE_WEBHOOK_SECRET=.*$/m;
    await writeFile(".env", setting.test(original) ? original.replace(setting, `STRIPE_WEBHOOK_SECRET=${secret}`) : `${original.trimEnd()}\nSTRIPE_WEBHOOK_SECRET=${secret}\n`);
  }
  console.log("Stripe Sandbox: reenvío de webhooks listo.");
  child.once("close", () => { if (!stopping) { console.error("Se desconectó Stripe CLI."); process.exitCode = 1; stop(); } });
}

try {
  if (await responds(`${origin}/api/ready`, true)) {
    console.log(`TenantDesk ya responde en ${origin}.`);
  } else {
    if (!Object.keys(initial).length) await npm(["run", "env:init"]);
    if (await wait(start("docker", ["info"], { stdio: "ignore" })) !== 0) {
      console.log("Iniciando Docker Desktop…");
      await run("docker", ["desktop", "start", "--timeout", "90"]);
    }
    await run("docker", ["compose", "up", "-d", "--wait", "db", "mail"]);
    await npm(["run", "db:migrate"]);
    await stripeListener(parseEnv(await readFile(".env", "utf8")));
    const dev = win ? start("cmd.exe", ["/d", "/c", "npm.cmd", "run", "dev"]) : start("npm", ["run", "dev"]);
    const ended = wait(dev);
    let ready = false;
    for (let i = 0; !stopping && i < 30; i++) {
      if (dev.exitCode !== null) throw Error("El servidor de desarrollo terminó antes de estar listo.");
      ready = await responds(`${origin}/api/ready`, true);
      if (ready) break;
      await delay(500);
    }
    if (!ready && !stopping) throw Error("La API no respondió. Revisa los mensajes de inicio.");
    if (ready) console.log(`TenantDesk listo: ${origin} · Correo de pruebas: http://127.0.0.1:8025`);
    const code = await ended;
    if (!stopping && code !== 0) throw Error("El proceso de desarrollo se detuvo.");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  stop();
}
