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
import { startDailyOpsScheduler } from "./services/dailyOpsScheduler";
import { startTelegramAiPolling } from "./modules/ai/telegramAiAdapter";

// Refuse to start without a signing secret (only development/test may omit JWT_SECRET).
try {
  assertJwtConfigured();
} catch (err: any) {
  logger.error(`FATAL: ${err?.message || err}`);
  process.exit(1);
}

const port = parseInt(initialPort || process.env["PORT"] || "3000", 10);

const server = app.listen(port, "0.0.0.0", () => {
  logger.info({ port }, `Server listening on http://0.0.0.0:${port}`);
});

server.on("error", (err) => {
  logger.error({ err }, "Error starting server");
  process.exit(1);
});

bootstrapDatabase()
  .then(() => {
    startDailyOpsScheduler();
    startTelegramAiPolling();
  })
  .catch((err) => {
    if (err?.fatal) {
      logger.error({ err }, "Fatal startup configuration error; refusing to start.");
      process.exit(1);
    }
    logger.error({ err }, "Database bootstrap encountered an error, running server anyway...");
    startDailyOpsScheduler();
    startTelegramAiPolling();
  });
