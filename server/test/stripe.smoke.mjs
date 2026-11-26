import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import Stripe from "stripe";
import { createProduct } from "../src/product.ts";
import { configureStripe } from "../src/stripe-billing.ts";

const origin = new URL(process.env.BETTER_AUTH_URL).origin;
const url = new URL(process.env.DATABASE_URL);
assert.ok(["127.0.0.1", "localhost"].includes(url.hostname), "Usa exclusivamente PostgreSQL local.");
assert.equal(configureStripe({}), null);
assert.throws(() => configureStripe({ STRIPE_SECRET_KEY: "sk_live_rejected" }));
const [a, b, admin, other, member] = Array.from({ length: 5 }, () => randomUUID());
const actorIds = new Set([admin, other, member]);
const priceId = "price_monthly";
const portalId = "bpc_test";
const webhookSecret = "whsec_local_test";
const customerA = `cus_${a}`;
const subscriptions = new Map();
const checkouts = new Map();
const customerRequests = [];
let portalRequests = 0;
let priceInterval = "year";
let portalAllowsUpdates = false;
const mock = createServer(async (req, res) => {
  try {
    assert.equal(req.headers.authorization, "Bearer sk_test_simulator");
    const path = new URL(req.url, "http://127.0.0.1");
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = new URLSearchParams(raw);
    let result;
    if (path.pathname === `/v1/prices/${priceId}`) {
      result = { id: priceId, livemode: false, active: true, type: "recurring", billing_scheme: "per_unit", unit_amount: 1000,
        recurring: { interval: priceInterval, interval_count: 1, usage_type: "licensed" } };
    } else if (path.pathname === "/v1/customers") {
      const company = body.get("metadata[companyId]");
      assert.equal(company, a);
      assert.equal(req.headers["idempotency-key"], `tenantdesk-customer-${a}`);
      customerRequests.push(company);
      result = { id: customerA };
    } else if (path.pathname === "/v1/subscriptions") {
      const customer = path.searchParams.get("customer");
      result = { object: "list", has_more: false, data: subscriptions.get(customer) ?? [] };
    } else if (path.pathname === "/v1/checkout/sessions") {
      assert.equal(body.get("customer"), customerA);
      assert.equal(body.get("mode"), "subscription");
      assert.equal(body.get("line_items[0][price]"), priceId);
      assert.equal(new URL(body.get("success_url")).searchParams.get("company"), a);
      assert.equal(new URL(body.get("cancel_url")).searchParams.get("billing"), "abandoned");
      const id = `cs_test_${checkouts.size}`;
      result = { id, status: "open", url: `https://checkout.stripe.com/test/${id}` };
      checkouts.set(id, result);
    } else if (path.pathname.startsWith("/v1/checkout/sessions/")) {
      result = checkouts.get(path.pathname.split("/").at(-1));
    } else if (path.pathname === `/v1/billing_portal/configurations/${portalId}`) {
      result = { id: portalId, active: true, livemode: false, features: {
        subscription_cancel: { enabled: true }, subscription_update: { enabled: portalAllowsUpdates },
      } };
    } else if (path.pathname === "/v1/billing_portal/sessions") {
      assert.equal(body.get("customer"), customerA);
      assert.equal(body.get("configuration"), portalId);
      assert.equal(new URL(body.get("return_url")).searchParams.get("billing"), "portal");
      portalRequests++;
      result = { url: "https://billing.stripe.com/test/portal" };
    }
    assert.ok(result, `Solicitud Stripe inesperada: ${path.pathname}`);
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
  } catch (error) {
    console.error(error);
    res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "Solicitud inesperada en la prueba" } }));
  }
});
const pool = new Pool({ connectionString: url.href });
await new Promise((resolve, reject) => { mock.once("error", reject); mock.listen(0, "127.0.0.1", resolve); });
const client = new Stripe("sk_test_simulator", { host: "127.0.0.1", port: mock.address().port, protocol: "http", maxNetworkRetries: 0, timeout: 4000 });
const app = createProduct(drizzle(pool), origin, async (headers) => {
  const id = headers.get("x-test-actor");
  return actorIds.has(id) ? { id, email: `${id}@example.test`, name: "Stripe smoke" } : null;
}, { client, priceId, portalId, webhookSecret });
async function send(path, { actor, body, status = 200 } = {}) {
  const response = await app.request(`${origin}/api/product${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json", Origin: origin, ...(actor ? { "x-test-actor": actor } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  assert.equal(response.status, status, path);
  return response.json();
}
const billing = (action, { actor = admin, company = a, status = 200 } = {}) => send(`/companies/${company}/billing`, { actor, body: { action }, status });
const state = async (actor = admin, company = a) => (await send(`/companies/${company}`, { actor })).billing;
function setSubscription(status, scheduled = false) {
  subscriptions.set(customerA, [{ id: "sub_test", status, cancel_at_period_end: scheduled, cancel_at: null, items: { data: [{ price: { id: priceId } }] } }]);
}
async function webhook({ type = "customer.subscription.updated", customer = customerA, id = randomUUID(), valid = true, live = false, status = 200 } = {}) {
  const body = JSON.stringify({ id, type, livemode: live, data: { object: { customer } } }, null, 1);
  const signature = client.webhooks.generateTestHeaderString({ payload: body, secret: valid ? webhookSecret : "different_secret" });
  const response = await app.request(`${origin}/api/product/stripe/webhook`, { method: "POST", headers: { "Stripe-Signature": signature }, body });
  assert.equal(response.status, status);
}

try {
  await pool.query('INSERT INTO "user" (id,name,email) SELECT id, $2, id || $3 FROM unnest($1::text[]) AS users(id)', [[admin, other, member], "Stripe smoke", "@example.test"]);
  await pool.query('INSERT INTO companies (id,name) VALUES ($1,$3),($2,$3)', [a, b, "Stripe smoke"]);
  await pool.query("INSERT INTO memberships (company_id,user_id,role) VALUES ($1,$3,'admin'),($2,$4,'admin'),($1,$5,'member')", [a, b, admin, other, member]);

  assert.equal((await state()).status, "inactive");
  await send(`/companies/${a}/tasks`, { actor: admin, body: { title: "Tarea con plan" }, status: 403 });
  await billing("activate", { actor: member, status: 403 });
  await billing("portal", { actor: member, status: 403 });
  await billing("activate", { actor: other, status: 404 });
  await billing("activate", { status: 503 });
  assert.equal(customerRequests.length, 0);
  priceInterval = "month";
  const [checkoutA, checkoutB] = await Promise.all([billing("activate"), billing("activate")]);
  assert.equal(checkoutA.url, checkoutB.url);
  assert.equal(checkouts.size, 1);
  assert.deepEqual(customerRequests, [a]);
  assert.equal((await state()).status, "inactive");
  setSubscription("active");
  await webhook({ valid: false, status: 400 });
  await webhook({ live: true, status: 400 });
  await webhook({ customer: "cus_not_registered" });
  assert.equal((await state()).status, "inactive");
  await webhook({ type: "checkout.session.completed" });
  assert.equal((await state()).status, "active");
  const task = await send(`/companies/${a}/tasks`, { actor: member, body: { title: "Tarea con plan" }, status: 201 });
  assert.equal((await state(member)).portalAvailable, false);
  assert.equal((await state(other, b)).status, "inactive");
  await billing("activate", { status: 409 });

  portalAllowsUpdates = true;
  await billing("portal", { status: 503 });
  portalAllowsUpdates = false;
  assert.equal((await billing("portal")).url, "https://billing.stripe.com/test/portal");
  assert.equal(portalRequests, 1);
  await billing("cancel", { status: 400 });
  setSubscription("past_due");
  await webhook();
  assert.equal((await state()).status, "past_due");
  await send(`/companies/${a}/tasks/${task.id}`, { actor: member, body: { action: "state", state: "doing" }, status: 403 });
  setSubscription("active", true);
  await webhook();
  assert.equal((await state()).status, "active");
  assert.equal((await state()).cancelScheduled, true);
  await send(`/companies/${a}/tasks/${task.id}`, { actor: member, body: { action: "state", state: "doing" } });
  setSubscription("canceled", true);
  await webhook({ type: "customer.subscription.deleted" });
  await webhook({ type: "checkout.session.completed" });
  assert.equal((await state()).status, "canceled");
  assert.equal((await state()).cancelScheduled, false);
  assert.equal((await send(`/companies/${a}/tasks`, { actor: member })).tasks[0].state, "doing");
  assert.equal((await state(other, b)).status, "inactive");
  checkouts.get("cs_test_0").status = "complete";
  assert.notEqual((await billing("activate")).url, checkoutA.url);
  console.log("Stripe simulado con SDK y PostgreSQL: Checkout, portal, firmas, estados y aislamiento OK.");
} finally {
  try {
    await pool.query("DELETE FROM companies WHERE id = ANY($1::uuid[])", [[a, b]]);
    await pool.query('DELETE FROM "user" WHERE id = ANY($1::text[])', [[admin, other, member]]);
  } finally {
    await pool.end();
    await new Promise((resolve) => mock.close(resolve));
  }
}
