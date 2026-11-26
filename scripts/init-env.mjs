import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const template = await readFile(new URL("../.env.example", import.meta.url), "utf8");
const password = randomBytes(24).toString("hex");
const env = template
  .replace(/^POSTGRES_PASSWORD=.*$/m, `POSTGRES_PASSWORD=${password}`)
  .replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=postgresql://tenantdesk:${password}@127.0.0.1:5433/tenantdesk`)
  .replace(/^BETTER_AUTH_SECRET=.*$/m, `BETTER_AUTH_SECRET=${randomBytes(32).toString("hex")}`);

try {
  await writeFile(new URL("../.env", import.meta.url), env, { flag: "wx", mode: 0o600 });
  console.log("Se creó .env. No compartas este archivo.");
} catch (error) {
  if (error.code !== "EEXIST") throw error;
  console.log(".env ya existe; se dejó intacto.");
}
