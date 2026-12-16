// Local development Postgres (embedded-postgres, real Postgres binaries from npm; no Docker needed).
// Usage: npm run db:dev      Data persists in .local/pgdata (gitignored). Ctrl+C stops it.
// First run creates the data dir, the user and the database; later runs reuse them.
import EmbeddedPostgres from "embedded-postgres";
import { existsSync, mkdirSync } from "node:fs";
import net from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dataDir = resolve(root, ".local", "pgdata");
const port = Number(process.env.DEV_DB_PORT || 55433);
const user = "agency";
const password = "agency_dev_pw";
const database = "agencyos_dev";
const url = `postgres://${user}:${password}@127.0.0.1:${port}/${database}`;

function isListening() {
  return new Promise((done) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    sock.setTimeout(1500, () => { sock.destroy(); done(false); });
    sock.once("connect", () => { sock.destroy(); done(true); });
    sock.once("error", () => done(false));
  });
}

if (await isListening()) {
  console.error(`Something is already listening on 127.0.0.1:${port}. Stop it or set DEV_DB_PORT.`);
  process.exit(1);
}

const fresh = !existsSync(resolve(dataDir, "PG_VERSION"));
mkdirSync(dirname(dataDir), { recursive: true });

const pg = new EmbeddedPostgres({
  databaseDir: dataDir,
  user,
  password,
  port,
  persistent: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
});

if (fresh) await pg.initialise();
await pg.start();
if (fresh) await pg.createDatabase(database);

console.log(`\nDev Postgres is running (data: ${dataDir}).`);
console.log(`\n  DATABASE_URL=${url}\n`);
console.log("Put that in .env (SSL off for local: DB_SSL=false), then in another terminal:");
console.log("  npm run db:migrate   # create or upgrade the tables (the same code the API runs at startup)");
console.log("  npm run dev");
console.log("Press Ctrl+C to stop.\n");

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try { await pg.stop(); } catch (err) { console.error(err); }
  process.exit(0);
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
setInterval(() => {}, 1 << 30); // keep the process alive
