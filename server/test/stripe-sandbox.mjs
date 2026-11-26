import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { hashPassword } from "better-auth/crypto";
import { Client } from "pg";
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY;
const origin = new URL(process.env.BETTER_AUTH_URL).origin;
const database = new URL(process.env.DATABASE_URL);
assert.ok(key?.startsWith("sk_test_"), "Usa exclusivamente Stripe Sandbox.");
assert.equal(new URL(origin).hostname, "127.0.0.1");
assert.ok(["127.0.0.1", "localhost"].includes(database.hostname));
const stripe = new Stripe(key, { timeout: 12000, maxNetworkRetries: 1 });
const db = new Client({ connectionString: database.href });
const [company, other, admin, member] = Array.from({ length: 4 }, () => randomUUID());
const password = randomUUID();
const email = (id) => `tenantdesk-renewal-${id}@example.test`;
let clock;
async function waitFor(read, expected, description) {
  for (let i = 0; i < 75; i++) {
    if (await read() === expected) return;
    await delay(1000);
  }
  throw Error(`No se confirmó ${description}. Comprueba Webhooks / Stripe CLI.`);
}
const request = async (path, body, cookie) => fetch(origin + path, {
  method: body ? "POST" : "GET", headers: { Origin: origin, ...(body ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}) },
  body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(16000),
});
const login = async (id) => {
  const response = await request("/api/auth/sign-in/email", { email: email(id), password });
  assert.equal(response.status, 200);
  const cookie = response.headers.getSetCookie().find((value) => value.includes("session_token="))?.split(";")[0];
  assert.ok(cookie);
  return cookie;
};
const endpoint = `/api/product/companies/${company}`;
const details = async (cookie, path = "") => {
  const response = await request(endpoint + path, null, cookie);
  assert.equal(response.status, 200);
  return response.json();
};
const state = async (expected) => {
  await waitFor(async () => {
    const { rows } = await db.query("SELECT stripe_status FROM companies WHERE id=$1", [company]);
    return rows[0]?.stripe_status;
  }, expected, expected);
};
async function advance(time) {
  await stripe.testHelpers.testClocks.advance(clock.id, { frozen_time: time });
  await waitFor(async () => (await stripe.testHelpers.testClocks.retrieve(clock.id)).status, "ready", "el avance del reloj");
}

await db.connect();
try {
  assert.equal((await request("/api/ready")).status, 200);
  const price = await stripe.prices.retrieve(process.env.STRIPE_PRICE_ID);
  assert.equal(price.livemode, false);
  await assert.rejects(stripe.paymentIntents.create({
    amount: price.unit_amount, currency: price.currency, payment_method: "pm_card_visa_chargeDeclined",
    automatic_payment_methods: { enabled: true, allow_redirects: "never" }, confirm: true,
  }), { code: "card_declined" });
  console.log("Stripe Sandbox rechazó una tarjeta de prueba.");
  clock = await stripe.testHelpers.testClocks.create({ frozen_time: Math.floor(Date.now() / 1000), name: "TenantDesk renewal smoke" });
  assert.equal(clock.livemode, false);
  const customer = await stripe.customers.create({ name: "TenantDesk renewal smoke", test_clock: clock.id });
  const good = await stripe.paymentMethods.attach("pm_card_visa", { customer: customer.id });
  const bad = await stripe.paymentMethods.attach("pm_card_chargeCustomerFail", { customer: customer.id });
  await db.query("INSERT INTO companies (id,name,stripe_customer) VALUES ($1,$3,$4),($2,$3,NULL)", [company, other, "Stripe temporary renewal", customer.id]);
  const hash = await hashPassword(password);
  for (const actor of [admin, member]) {
    await db.query('INSERT INTO "user" (id,name,email,email_verified) VALUES ($1,$2,$3,true)', [actor, "Stripe check", email(actor)]);
    await db.query("INSERT INTO account (id,account_id,provider_id,user_id,password,updated_at) VALUES ($1,$2,'credential',$2,$3,now())", [randomUUID(), actor, hash]);
    await db.query("INSERT INTO memberships (company_id,user_id,role) VALUES ($1,$2,$3)", [company, actor, actor === admin ? "admin" : "member"]);
  }
  const adminCookie = await login(admin), memberCookie = await login(member);
  const subscription = await stripe.subscriptions.create({
    customer: customer.id, items: [{ price: price.id }], default_payment_method: good.id, payment_behavior: "error_if_incomplete",
  });
  await state("active");
  const before = await details(adminCookie, "/billing");
  assert.equal(before.price.amount, price.unit_amount);
  assert.ok(before.nextBilling);
  assert.ok(before.invoices.some((invoice) => invoice.status === "paid" && invoice.url?.startsWith("https://invoice.stripe.com/")));
  assert.deepEqual((await details(memberCookie, "/billing")).invoices, []);
  assert.equal((await request(`${endpoint}/tasks`, { title: "Validación de Stripe" }, memberCookie)).status, 201);
  await stripe.subscriptions.update(subscription.id, { default_payment_method: bad.id });
  const renewal = subscription.items.data[0].current_period_end;
  await advance(renewal + 120);
  await advance(renewal + 7200);
  await state("past_due");
  const overdue = await details(adminCookie);
  assert.equal(overdue.permissions.tasksWritable, false);
  assert.equal(overdue.billing.portalAvailable, true);
  assert.equal((await request(`${endpoint}/tasks`, { title: "No se puede escribir" }, memberCookie)).status, 403);
  assert.equal((await details(memberCookie, "/tasks")).tasks.length, 1);
  const invoices = await stripe.invoices.list({ customer: customer.id, status: "open" });
  assert.equal(invoices.data.length, 1);
  await stripe.subscriptions.update(subscription.id, { default_payment_method: good.id });
  await stripe.invoices.pay(invoices.data[0].id, { payment_method: good.id });
  await state("active");
  assert.equal((await details(memberCookie)).permissions.tasksWritable, true);
  assert.equal((await request(`${endpoint}/tasks`, { title: "Acceso restaurado" }, memberCookie)).status, 201);
  assert.equal((await db.query("SELECT stripe_status FROM companies WHERE id=$1", [other])).rows[0].stripe_status, null);
  console.log("Stripe Sandbox: renovación fallida, solo lectura y reactivación por pago verificadas con webhooks reales.");
} catch (error) {
  if (error.type?.startsWith("Stripe")) {
    console.error("Error de Stripe Sandbox:", error.type, error.code ?? "");
    process.exitCode = 1;
  } else throw error;
} finally {
  if (clock) await stripe.testHelpers.testClocks.del(clock.id).catch(() => console.error("No se pudo retirar el reloj temporal."));
  try {
    await db.query("DELETE FROM companies WHERE id = ANY($1::uuid[])", [[company, other]]);
    await db.query('DELETE FROM "user" WHERE id = ANY($1::text[])', [[admin, member]]);
  } finally { await db.end(); }
}
