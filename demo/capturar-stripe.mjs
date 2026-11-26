/* global process, console, URL */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "playwright-core";
import { Client } from "pg";
import Stripe from "stripe";
import { pathToFileURL } from "node:url";

const requireFromServer = createRequire(new URL("../server/package.json", import.meta.url));
const { hashPassword } = await import(pathToFileURL(requireFromServer.resolve("better-auth/crypto")).href);

const destination = resolve(process.argv[2] ?? join(import.meta.dirname, "material"));
await mkdir(join(destination, "capturas"), { recursive: true });
const base = new URL(process.env.BETTER_AUTH_URL).origin;
const dbUrl = new URL(process.env.DATABASE_URL);
assert.equal(new URL(base).hostname, "127.0.0.1");
assert.ok(["127.0.0.1", "localhost"].includes(dbUrl.hostname));
assert.ok(process.env.STRIPE_SECRET_KEY?.startsWith("sk_test_"));
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY, { timeout: 10000, maxNetworkRetries: 0 });
const db = new Client({ connectionString: dbUrl.href });
await db.connect();
const [company, user, account, password] = Array.from({ length: 4 }, () => randomUUID());
const email = `demo-stripe-${user.slice(0, 8)}@example.test`;
let browser, context, page, clock;
const chapters = [];
const chapter = (title, subtitle, voice) => chapters.push({ start: (Date.now() - clock) / 1000, title, subtitle, voice });
const capture = async (name) => {
  await page.screenshot({ path: join(destination, "capturas", `${name}.png`), fullPage: true });
  await delay(1800);
};
try {
  await db.query('INSERT INTO "user" (id,name,email,email_verified) VALUES ($1,$2,$3,true)', [user, "Ana Torres", email]);
  await db.query("INSERT INTO account (id,account_id,user_id,provider_id,password,updated_at) VALUES ($1,$2,$2,'credential',$3,now())", [account, user, await hashPassword(password)]);
  await db.query("INSERT INTO companies (id,name) VALUES ($1,$2)", [company, "Estudio Norte · Stripe Sandbox"]);
  await db.query("INSERT INTO memberships (company_id,user_id,role) VALUES ($1,$2,'admin')", [company, user]);
  browser = await chromium.launch({ channel: "chrome" });
  context = await browser.newContext({ locale: "es-MX", viewport: { width: 1440, height: 900 }, recordVideo: { dir: destination, size: { width: 1440, height: 900 } } });
  clock = Date.now();
  page = await context.newPage();
  page.setDefaultTimeout(16000);
  chapter("Checkout de Stripe", "Pago alojado · Tarjeta de prueba · Sin cobro real",
    "Ahora usamos el entorno de prueba de Stripe. El administrador abre Checkout y usa una tarjeta de prueba. Stripe confirma el pago y TenantDesk activa el plan.");
  await page.goto(base);
  const retry = page.getByRole("button", { name: "Reintentar" });
  await retry.or(page.locator("#email")).waitFor();
  if (await retry.isVisible()) await retry.click();
  await page.locator("#email").fill(email);
  await page.locator("#password").fill(password);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
  await page.getByRole("button", { name: "Abrir Checkout" }).click();
  await page.waitForURL("https://checkout.stripe.com/**");
  await page.getByText("Entorno de prueba", { exact: true }).waitFor();
  const frame = page.frameLocator('iframe[title*="seguro" i], iframe[title="Secure embedded form frame"]').first();
  const card = frame.locator('input[autocomplete="cc-number"],input[name="cardNumber"]').first();
  await card.waitFor();
  await capture("22-stripe-checkout-sandbox");
  await frame.locator('input[autocomplete="email"],input[type="email"]').first().fill(email);
  await card.fill("4242424242424242");
  await frame.locator('input[autocomplete="cc-exp"],input[name="cardExpiry"]').first().fill("1250");
  await frame.locator('input[autocomplete="cc-csc"],input[name="cardCvc"]').first().fill("123");
  await frame.locator('input[autocomplete="cc-name"],input[name="billingName"]').first().fill("Ana Torres");
  await delay(1500);
  await frame.getByRole("button", { name: /suscribirse|subscribe/i }).click();
  await page.waitForURL(`${base}/**`, { timeout: 40000 });
  await page.getByText("Activa", { exact: true }).waitFor({ timeout: 28000 });
  await page.getByText("Facturas recientes", { exact: true }).click();
  await page.getByText("Ver factura", { exact: false }).first().waitFor();
  await capture("23-stripe-plan-activo-y-factura");

  chapter("Portal y cancelación", "Estado sincronizado por webhooks de Stripe",
    "En el portal alojado se puede cancelar la suscripción. Al volver, TenantDesk muestra el estado cancelado, y las tareas permanecen disponibles en solo lectura.");
  await page.getByRole("button", { name: "Gestionar en Stripe" }).click();
  await page.waitForURL("https://billing.stripe.com/**");
  let action, actionFrame;
  for (let i = 0; !action && i < 45; i++) {
    for (const frame of page.frames()) {
      const cancel = frame.getByText(/cancelar (la )?suscripci.n|cancel subscription|cancel plan/i).filter({ visible: true }).first();
      if (await cancel.isVisible().catch(() => false)) { action = cancel; actionFrame = frame; break; }
    }
    if (!action) await delay(450);
  }
  assert.ok(action, "El portal no mostró la opción de cancelación.");
  await capture("24-stripe-portal");
  await action.click();
  const confirm = actionFrame.getByRole("button", { name: /cancelar.*suscripci.n|cancel subscription|cancel plan|confirmar/i }).filter({ visible: true }).last();
  await confirm.waitFor();
  await capture("25-stripe-confirmar-cancelacion");
  await confirm.click();
  await page.getByRole("link", { name: /volver a|return to/i }).first().click();
  await page.waitForURL(`${base}/**`);
  await page.getByText("Cancelada", { exact: true }).waitFor({ timeout: 25000 });
  await capture("26-stripe-plan-cancelado");
  const video = page.video();
  await context.close();
  context = undefined;
  await rename(await video.path(), join(destination, "stripe.webm"));
  await writeFile(join(destination, "capitulos-stripe.json"), `${JSON.stringify(chapters, null, 2)}\n`);
  console.log("Checkout, factura, portal y cancelación capturados en Stripe Sandbox.");
} catch (error) {
  console.error(error.message.replace(/https?:\/\/[^\s'"<>]+/g, "[URL]"));
  process.exitCode = 1;
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  try {
    const { rows: [row] } = await db.query("SELECT stripe_customer FROM companies WHERE id=$1", [company]);
    if (row?.stripe_customer) await stripe.customers.del(row.stripe_customer);
  } finally {
    try {
      await db.query("DELETE FROM companies WHERE id=$1", [company]);
      await db.query('DELETE FROM "user" WHERE id=$1', [user]);
    } finally { await db.end(); }
  }
}
