import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { FullConfig } from "@playwright/test";
import EmbeddedPostgres from "embedded-postgres";
import { OUTBOUND_VARIABLES } from "../../../artifacts/api-server/src/demo/isolation";
import { PEOPLE } from "../support/people";
import { baseUrl, e2eDbPort, e2ePort, RUN_VARIABLES } from "../support/run-info";
import { isPortInUse, requireBuild, requireFreePort } from "./checks";
import { detachFromLibrary, killPostgres, stopWindowsPostgres } from "./stop-postgres";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SEED_LIMIT_MS = 8 * 60_000;
const START_LIMIT_MS = 60_000;

/** Left to the app's own default. They are set to "" and not deleted, because a developer's .env fills a missing name. */
const BLANK_VARIABLES = [
  ...OUTBOUND_VARIABLES,
  "DEFAULT_ADMIN_PASSWORD", "ADMIN_PASSWORD", "ADMIN_EMAIL", "DEFAULT_ADMIN_NAME", "ADMIN_NAME",
  "ERROR_ALERT_TELEGRAM_CHAT_ID", "WHISPER_CLI_PATH", "WHISPER_MODEL_PATH",
  "ALLOWED_ORIGINS", "STORAGE_PROVIDER", "MAX_FILE_SIZE", "VERCEL", "MIGRATIONS_DIR",
  "JWT_EXPIRES_IN", "JWT_REFRESH_EXPIRES_IN", "PORTAL_TOKEN_TTL_DAYS",
];

/**
 * Starts everything the browser tests need: a new embedded Postgres, the demo data, and the built app on it.
 * Returns the clean-up, which Playwright runs after the last test.
 */
export default async function globalSetup(config: FullConfig): Promise<() => Promise<void>> {
  requireBuild(path.join(ROOT, "dist"));
  await requireFreePort(e2ePort(), "E2E_PORT", "the app");
  await requireFreePort(e2eDbPort(), "E2E_DB_PORT", "its database");

  const run = new Run();
  try {
    await run.start(config.projects[0].outputDir);
  } catch (err) {
    // Playwright does not call the clean-up of a setup that failed.
    await run.stop();
    throw err;
  }
  return () => run.stop();
}

class Run {
  private readonly temp = mkdtempSync(path.join(os.tmpdir(), "agencyos-e2e-"));
  private readonly dataDir = path.join(this.temp, "postgres");
  private postgres: EmbeddedPostgres | undefined;
  /** The seed first, then the server. */
  private child: ChildProcess | undefined;
  // The last resort when Playwright itself is ended early, by Ctrl+C or its time limit: only what this run started is
  // stopped. Nothing asynchronous runs any more at this point.
  private readonly onExit = () => {
    this.child?.kill();
    if (process.platform === "win32") stopWindowsPostgres(this.dataDir);
    else killPostgres(this.dataDir);
    this.removeTemp();
  };

  async start(outputDir: string): Promise<void> {
    process.once("exit", this.onExit);
    const databaseUrl = await this.startPostgres();
    const password = `E2e-${randomBytes(12).toString("hex")}`;
    const env = this.environment(databaseUrl, password);

    const seedOutput = await this.seed(env);
    const link = (label: string, pattern: RegExp): string => {
      const found = pattern.exec(seedOutput)?.[1];
      if (!found) throw new Error(`The demo seed did not print the ${label} link. Its output:\n${seedOutput}`);
      return found;
    };
    const portal = link("client portal", /^\s*Client portal\s+(\/portal\/\S+)\s*$/m);
    const calendar = link("content calendar", /^\s*Content calendar\s+(\/content-calendar\/share\/\S+)\s*$/m);

    await this.startServer(env, outputDir);
    process.env[RUN_VARIABLES.password] = password;
    process.env[RUN_VARIABLES.portal] = portal;
    process.env[RUN_VARIABLES.calendar] = calendar;
  }

  async stop(): Promise<void> {
    await this.stopChild();
    if (this.postgres) {
      if (process.platform === "win32") stopWindowsPostgres(this.dataDir);
      else await Promise.race([this.postgres.stop().catch(() => {}), delay(20_000)]);
      this.postgres = undefined;
      await this.reportHeldPort();
    }
    this.removeTemp();
    process.off("exit", this.onExit);
  }

  /** Says so in the run that caused it, and not only in the next one, which would refuse to start. */
  private async reportHeldPort(): Promise<void> {
    for (let attempt = 0; attempt < 20; attempt++) {
      if (!(await isPortInUse(e2eDbPort()))) return;
      await delay(250);
    }
    console.warn(
      `[e2e] The database was stopped, but port ${e2eDbPort()} is still in use. ` +
        "End the postgres process that is left over, or set E2E_DB_PORT to a free port for the next run.",
    );
  }

  private removeTemp(): void {
    try {
      rmSync(this.temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      console.warn(`[e2e] Could not remove ${this.temp}: ${messageOf(err)}`);
    }
  }

  private async startPostgres(): Promise<string> {
    const user = "agency";
    const password = randomBytes(12).toString("hex");
    const database = "agencyos_e2e";
    const output: string[] = [];
    const postgres = new EmbeddedPostgres({
      databaseDir: this.dataDir,
      user,
      password,
      port: e2eDbPort(),
      persistent: false,
      initdbFlags: ["--encoding=UTF8", "--locale=C"],
      // UTC as on a hosted database, whatever the time zone of this machine is.
      postgresFlags: ["-c", "timezone=UTC"],
      onLog: (message) => void output.push(String(message)),
      onError: (message) => void output.push(String(message)),
    });
    try {
      await postgres.initialise();
      await postgres.start();
      this.postgres = postgres; // only a started one can be stopped
      await postgres.createDatabase(database);
      if (process.platform === "win32") detachFromLibrary(postgres);
    } catch (err) {
      throw new Error(`The database of the browser tests did not start: ${messageOf(err)}\n${output.join("").slice(-3000)}`);
    }
    return `postgres://${user}:${password}@127.0.0.1:${e2eDbPort()}/${database}`;
  }

  /** The same environment for the seed and the server. */
  private environment(databaseUrl: string, password: string): NodeJS.ProcessEnv {
    const folder = (name: string): string => {
      const full = path.join(this.temp, name);
      mkdirSync(full);
      return full;
    };
    const tmp = folder("tmp");
    return {
      ...process.env,
      ...Object.fromEntries(BLANK_VARIABLES.map((name) => [name, ""])),
      DATABASE_URL: databaseUrl,
      NEON_DATABASE_URL: databaseUrl,
      SUPABASE_DATABASE_URL: databaseUrl,
      MIGRATION_DATABASE_URL: databaseUrl,
      DB_SSL: "false",
      // Not "production": that needs https for the sign-in cookie, and the seed refuses it.
      NODE_ENV: "development",
      TZ: "Asia/Kolkata",
      PORT: String(e2ePort()),
      JWT_SECRET: randomBytes(32).toString("hex"),
      DEFAULT_ADMIN_EMAIL: PEOPLE.root.email,
      DEMO_PASSWORD: password,
      UPLOADS_DIR: folder("uploads"),
      LOG_DIRECTORY: folder("logs"),
      LOG_LEVEL: "info",
      TEMP: tmp,
      TMP: tmp,
      TMPDIR: tmp,
      ERROR_ALERTS: "off",
      RATE_LIMIT_MAX_REQUESTS: "1000000",
      PUBLIC_RATE_LIMIT_MAX: "1000000",
      AUTH_RATE_LIMIT_MAX: "1000000",
      AUTH_RATE_LIMIT_IP_MAX: "1000000",
      AUTH_SENSITIVE_RATE_LIMIT_MAX: "1000000",
    };
  }

  /** Fills the database (1 to 2 minutes) and returns what the seed printed. */
  private async seed(env: NodeJS.ProcessEnv): Promise<string> {
    console.log("[e2e] Filling a new database with the demo data. This takes 1 to 2 minutes.");
    const child = spawn(process.execPath, [path.join("scripts", "demo-seed.mjs")], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    let tooSlow = false;
    const timer = setTimeout(() => {
      tooSlow = true;
      child.kill();
    }, SEED_LIMIT_MS);
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    }).finally(() => clearTimeout(timer));
    this.child = undefined;
    if (code !== 0) {
      const reason = tooSlow ? `was stopped after ${SEED_LIMIT_MS / 60_000} minutes` : `failed with exit code ${code}`;
      throw new Error(`The demo seed (scripts/demo-seed.mjs) ${reason}. Its output:\n${output}`);
    }
    return output;
  }

  private async startServer(env: NodeJS.ProcessEnv, outputDir: string): Promise<void> {
    // Next to the traces, so a 500 can be looked up after the run. The temporary folder is gone by then.
    mkdirSync(outputDir, { recursive: true });
    const logFile = path.join(outputDir, "server.log");
    const log = openSync(logFile, "w");
    // Not through npm, so the child process is the server itself and can be stopped.
    const child = spawn(process.execPath, [path.join("scripts", "start.mjs")], { cwd: ROOT, env, stdio: ["ignore", log, log], windowsHide: true });
    closeSync(log);
    this.child = child;
    let failure = "";
    child.once("error", (err) => (failure = err.message));
    child.once("exit", (code, signal) => (failure ||= `it stopped by itself (${signal ?? `exit code ${code}`})`));

    const deadline = Date.now() + START_LIMIT_MS;
    while (!failure) {
      const ready = await fetch(`${baseUrl()}/api/readyz`, { signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false);
      if (ready && !failure) return;
      if (Date.now() > deadline) failure = `${baseUrl()}/api/readyz did not answer "ready" within ${START_LIMIT_MS / 1000} seconds`;
      else await delay(250);
    }
    throw new Error(`The app did not start: ${failure}. Its output:\n${readFileSync(logFile, "utf8").slice(-6000)}`);
  }

  private async stopChild(): Promise<void> {
    const child = this.child;
    this.child = undefined;
    if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
    child.kill();
    const hardStop = setTimeout(() => child.kill("SIGKILL"), 15_000);
    await exited;
    clearTimeout(hardStop);
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms).unref());

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err ?? "it stopped by itself"));
