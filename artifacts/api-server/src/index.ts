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

import { createServer } from "http";
import { pool } from "@workspace/db";
import app from "./app";
import { logger } from "./lib/logger";
import { assertJwtConfigured } from "./lib/jwt";
import { bootstrapDatabase } from "./lib/bootstrap";
import { runMigrations } from "@workspace/db/migrate";
import { startDailyOpsScheduler, stopDailyOpsScheduler } from "./services/dailyOpsScheduler";
import { startAttendanceScheduler, stopAttendanceScheduler } from "./services/attendanceScheduler";
import { startTelegramAiPolling, stopTelegramAiPolling } from "./modules/ai/telegramAiAdapter";
import { migrateDbFiles } from "./lib/dbFileMigration";
import { checkProductionSecrets } from "./lib/startupChecks";
import { flushErrorAlerts, installErrorAlerts } from "./lib/errorAlerts";
import { buildAlertChannels } from "./services/errorAlertChannels";
import { createShutdown, installCrashHandlers, installSignalHandlers, isDraining } from "./lib/shutdown";

// Error alerts start here and nowhere else, so tests and scripts that import the app never send one. Every exit with
// code 1 below first gives an alert that is on its way a moment to leave.
const ALERT_FLUSH_MS = 3000;
installErrorAlerts({ channels: buildAlertChannels(process.env) });
installCrashHandlers(logger, undefined, undefined, () => flushErrorAlerts(ALERT_FLUSH_MS));

// Refuse to start without a signing secret (only development/test may omit JWT_SECRET).
try {
  assertJwtConfigured();
} catch (err: any) {
  logger.error(`FATAL: ${err?.message || err}`);
  await flushErrorAlerts(ALERT_FLUSH_MS);
  process.exit(1);
}

// Refuse the example secrets from this repository, unless NODE_ENV is development or test.
const secretCheck = checkProductionSecrets(process.env);
for (const warning of secretCheck.warnings) logger.warn(`SECURITY WARNING: ${warning}`);
if (secretCheck.fatal.length > 0) {
  for (const reason of secretCheck.fatal) logger.error(`FATAL: ${reason} Refusing to start.`);
  await flushErrorAlerts(ALERT_FLUSH_MS);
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
  await flushErrorAlerts(ALERT_FLUSH_MS);
  process.exit(1);
}
if (process.argv.includes("--migrate")) {
  process.exit(0);
}

const port = parseInt(initialPort || process.env["PORT"] || "3000", 10);

const server = createServer(app);

server.on("error", (err) => {
  logger.error({ err }, "Error starting server");
  void flushErrorAlerts(ALERT_FLUSH_MS).finally(() => process.exit(1));
});

const { onSignal } = createShutdown({
  server,
  pool,
  stopFns: [stopAttendanceScheduler, stopDailyOpsScheduler, stopTelegramAiPolling],
  logger,
});
installSignalHandlers(onSignal);

// MIGRATE_DB_FILES=1: move files that are still stored as base64 in Postgres onto the upload disk (D-23). Default off;
// the same function is `npm run files:migrate`. It runs in the background, never blocks or fails the server, and is
// safe to leave on (a run with nothing to move does nothing).
function maybeMigrateDbFiles() {
  if (process.env.MIGRATE_DB_FILES !== "1") return;
  migrateDbFiles({ log: (message) => logger.info(message) }).catch((err) =>
    logger.error({ err }, "MIGRATE_DB_FILES: the file migration failed; files stay in the database"),
  );
}

function startServing() {
  // A shutdown signal that arrived during the bootstrap wins: do not open the port again.
  if (isDraining()) return;
  server.listen(port, "0.0.0.0", () => {
    logger.info({ port }, `Server listening on http://0.0.0.0:${port}`);
  });
  maybeMigrateDbFiles();
  startDailyOpsScheduler();
  startAttendanceScheduler();
  startTelegramAiPolling();
}

// Data seeding only (default admin, holidays, user/role sync). The schema is already migrated above. The port opens
// only after this has settled, so a deploy that is about to stop on a fatal configuration error never looks healthy.
bootstrapDatabase()
  .catch(async (err) => {
    if (err?.fatal) {
      logger.error({ err }, "Fatal startup configuration error; refusing to start.");
      // startServing is chained behind this callback, so the port stays closed during the wait.
      await flushErrorAlerts(ALERT_FLUSH_MS);
      process.exit(1);
    }
    logger.error({ err }, "Database bootstrap encountered an error, running server anyway...");
  })
  .then(startServing);
