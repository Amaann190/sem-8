import dotenv from "dotenv";
import path from "path";
import fs from "fs";

// Preserve initial PORT from process.env before dotenv loads
const initialPort = process.env["PORT"];

// Load .env from workspace root and override default environment variables
let currentDir = process.cwd();
let envLoaded = false;
while (currentDir && currentDir !== "/") {
  const envPath = path.resolve(currentDir, ".env");
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: false });
    envLoaded = true;
    break;
  }
  const parent = path.dirname(currentDir);
  if (!parent || parent === currentDir) break;
  currentDir = parent;
}
if (!envLoaded && fs.existsSync("/.env")) {
  dotenv.config({ path: "/.env", override: false });
}

import app from "./app";
import { logger } from "./lib/logger";
import { assertJwtConfigured } from "./lib/jwt";
import { bootstrapDatabase } from "./lib/bootstrap";
import { runMigrations } from "@workspace/db/migrate";
import { startDailyOpsScheduler } from "./services/dailyOpsScheduler";
import { startAttendanceScheduler } from "./services/attendanceScheduler";
import { startTelegramAiPolling } from "./modules/ai/telegramAiAdapter";
import { migrateDbFiles } from "./lib/dbFileMigration";

// Refuse to start without a signing secret (only development/test may omit JWT_SECRET).
try {
  assertJwtConfigured();
} catch (err: any) {
  logger.error(`FATAL: ${err?.message || err}`);
  process.exit(1);
}

// Schema migrations run BEFORE the server listens, under a Postgres advisory lock (one instance at a time). If a
// migration fails the process exits with code 1: serving traffic on a half-migrated schema is worse than not starting.
// `node dist/index.mjs --migrate` applies the migrations and exits (release step), without starting the server.
try {
  await runMigrations({ log: (message) => logger.info(message) });
} catch (err: any) {
  console.error(`FATAL: database migration failed; refusing to start. ${err?.message || err}`);
  logger.error({ err }, "FATAL: database migration failed; refusing to start.");
  process.exit(1);
}
if (process.argv.includes("--migrate")) {
  process.exit(0);
}

const port = parseInt(initialPort || process.env["PORT"] || "3000", 10);

const server = app.listen(port, "0.0.0.0", () => {
  logger.info({ port }, `Server listening on http://0.0.0.0:${port}`);
});

server.on("error", (err) => {
  logger.error({ err }, "Error starting server");
  process.exit(1);
});

// MIGRATE_DB_FILES=1: move files that are still stored as base64 in Postgres onto the upload disk (D-23). Default off;
// the same function is `npm run files:migrate`. It runs in the background, never blocks or fails the server, and is
// safe to leave on (a run with nothing to move does nothing).
function maybeMigrateDbFiles() {
  if (process.env.MIGRATE_DB_FILES !== "1") return;
  migrateDbFiles({ log: (message) => logger.info(message) }).catch((err) =>
    logger.error({ err }, "MIGRATE_DB_FILES: the file migration failed; files stay in the database"),
  );
}

// Data seeding only (default admin, holidays, user/role sync). The schema is already migrated above.
bootstrapDatabase()
  .then(() => {
    maybeMigrateDbFiles();
    startDailyOpsScheduler();
    startAttendanceScheduler();
    startTelegramAiPolling();
  })
  .catch((err) => {
    if (err?.fatal) {
      logger.error({ err }, "Fatal startup configuration error; refusing to start.");
      process.exit(1);
    }
    logger.error({ err }, "Database bootstrap encountered an error, running server anyway...");
    maybeMigrateDbFiles();
    startDailyOpsScheduler();
    startAttendanceScheduler();
    startTelegramAiPolling();
  });
