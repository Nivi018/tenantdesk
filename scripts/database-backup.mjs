import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { open, unlink } from "node:fs/promises";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const production = args.includes("--production");
const [mode, path] = args.filter((arg) => arg !== "--production");
if (!path || !["backup", "verify"].includes(mode)) {
  throw new Error("Uso: npm run db:backup -- copia.dump [--production] o npm run db:restore-check -- copia.dump [--production]");
}
const compose = production ? ["--env-file", ".env.production", "-f", "compose.production.yaml"] : [];
const file = resolve(path);

function pg(command, extra = [], { input = "ignore", output = "inherit" } = {}) {
  return new Promise((done, fail) => {
    const child = spawn("docker", ["compose", ...compose, "exec", "-T", "db", "sh", "-c", command, "tenantdesk", ...extra],
      { stdio: [input, output, "inherit"] });
    child.once("error", fail);
    child.once("close", (code) => code === 0 ? done() : fail(new Error(`Falló PostgreSQL/Docker (código ${code}).`)));
  });
}
if (mode === "backup") {
  const handle = await open(file, "wx", 0o600);
  try {
    await pg('exec pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-owner --no-privileges', [], { output: handle.fd });
  } catch (error) {
    await handle.close();
    await unlink(file);
    throw error;
  }
  await handle.close();
  console.log(`Copia creada: ${file}. Contiene datos privados; guárdala cifrada.`);
} else {
  const handle = await open(file, "r");
  const scratch = `tenantdesk_restore_${randomBytes(12).toString("hex")}`;
  let created = false;
  try {
    await pg('exec createdb -U "$POSTGRES_USER" "$1"', [scratch]);
    created = true;
    await pg('exec pg_restore -U "$POSTGRES_USER" -d "$1" --exit-on-error --no-owner --no-privileges', [scratch], { input: handle.fd });
    await pg('exec psql -X -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -c "$2"', [scratch,
      'SELECT (SELECT count(*) FROM companies) AS empresas, (SELECT count(*) FROM memberships) AS membresias, ' +
      '(SELECT count(*) FROM tasks) AS tareas, (SELECT count(*) FROM access_history) AS historial, ' +
      '(SELECT count(*) FROM drizzle.__drizzle_migrations) AS migraciones']);
    console.log("Restauración verificada en una base temporal; la base en uso no se modificó.");
  } finally {
    await handle.close();
    if (created) await pg('exec dropdb -U "$POSTGRES_USER" "$1"', [scratch]);
  }
}
