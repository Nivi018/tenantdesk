import assert from "node:assert/strict";
import { test } from "node:test";
import { hc } from "hono/client";
import type { TenantRole } from "@tenantdesk/domain";
import { createApi } from "../src/api";
import type { AppType } from "../src/contract";

const companyA = "b6cc624e-70d9-466d-9dcd-04f97a10771a";
const companyB = "f448492a-6312-4ae7-9ae6-45c426e24dad";
const companyC = "82b46496-8f2f-4f41-91ba-2f0d323a707f";

function fixture(databaseAvailable = true) {
  const roles = new Map<string, TenantRole>([
    [`${companyA}:alice`, "admin"],
    [`${companyB}:alice`, "member"],
    [`${companyC}:bob`, "admin"],
  ]);
  const app = createApi({
    checkDatabase: async () => { if (!databaseAvailable) throw new Error("unavailable"); },
    getSessionUserId: async (headers) => headers.get("x-test-user"),
    findRole: async (companyId, userId) => roles.get(`${companyId}:${userId}`) ?? null,
    handleAuth: () => new Response(null, { status: 204 }),
  });
  const fetchFromApp: typeof fetch = async (input, init) => app.request(input, init);
  return hc<AppType>("http://localhost", { fetch: fetchFromApp });
}

test("el cliente RPC comparte el contrato de salud y de disponibilidad", async () => {
  const client = fixture();
  assert.deepEqual(await (await client.api.health.$get()).json(), { status: "ok" });
  const ready = await client.api.ready.$get();
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ready" });
  const unavailable = await fixture(false).api.ready.$get();
  assert.equal(unavailable.status, 503);
  assert.deepEqual(await unavailable.json(), { status: "unavailable" });
});

test("requiere sesión y un ID de empresa válido", async () => {
  const access = fixture().api.companies[":companyId"].access;
  assert.equal((await access.$get({ param: { companyId: companyA } })).status, 401);
  const invalid = await access.$get({ param: { companyId: "invalid" } }, { headers: { "x-test-user": "alice" } });
  assert.equal(invalid.status, 404);
});

test("los roles no se heredan entre empresas; no se distingue una empresa ajena de una inexistente", async () => {
  const access = fixture().api.companies[":companyId"].access;
  const options = { headers: { "x-test-user": "alice" } };
  const lookup = (companyId: string) => access.$get({ param: { companyId } }, options);
  const admin = await lookup(companyA);
  const member = await lookup(companyB);
  assert.equal(admin.status, 200);
  assert.equal(admin.headers.get("cache-control"), "no-store");
  assert.deepEqual(await admin.json(), { role: "admin", canManageCompany: true });
  assert.equal(member.status, 200);
  assert.deepEqual(await member.json(), { role: "member", canManageCompany: false });
  for (const id of [companyC, "054c5dc2-d578-4135-8e97-04bd3db9ed3a"]) {
    const denied = await lookup(id);
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), { error: "not_found" });
  }
});
