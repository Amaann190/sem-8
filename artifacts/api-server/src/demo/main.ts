import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import pg from "pg";
import { loadDotEnv } from "../../../../lib/db/src/connection";
import type { Context, DemoUser } from "./context";
import { findExistingData, readUserEmails } from "./existing-data";
import { assertDatabaseEmpty, checkEnvironment, readDemoPassword } from "./guards";
import { blankOutboundVariables, restrictNetwork } from "./isolation";
import { createRandom, istDate } from "./values";

// Everything that opens a database connection or reads its settings at import time (the app, @workspace/db) is
// imported inside the functions below, after the checks have passed and the environment is safe.

const log = (message: string) => console.log(`[db:demo] ${message}`);

export async function runDemoSeed(options: { root: string; workDir: string }): Promise<number> {
  const started = Date.now();
  loadDotEnv();

  // 1. Checks that need no connection: production, database host, password length.
  let databaseUrl: string;
  let adminEmail: string;
  try {
    databaseUrl = checkEnvironment(process.env);
  } catch (err) {
    return refuse(err);
  }
  const configuredAdminEmail = process.env.DEFAULT_ADMIN_EMAIL || process.env.ADMIN_EMAIL;
  const configuredAdminPassword = process.env.DEFAULT_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;

  // 2. From here on this process can only reach the local database (and, later, its own API).
  prepareEnvironment(options, databaseUrl);
  const network = restrictNetwork([Number(new URL(databaseUrl).port || 5432)]);

  // 3. The database must be empty. This only reads, and runs before the migrations.
  let hasAdmin: boolean;
  try {
    ({ adminEmail, hasAdmin } = await checkDatabase(databaseUrl, configuredAdminEmail));
  } catch (err) {
    return refuse(err);
  }

  const givenPassword = readDemoPassword(process.env);
  const password = givenPassword ?? generatePassword();
  const adminUsesDemoPassword = !hasAdmin && !configuredAdminPassword;
  process.env.DEFAULT_ADMIN_EMAIL = adminEmail;
  if (adminUsesDemoPassword) process.env.DEFAULT_ADMIN_PASSWORD = password;

  let server: Server | undefined;
  let closePool: (() => Promise<void>) | undefined;
  try {
    log("Applying the database migrations...");
    const { runMigrations } = await import("@workspace/db/migrate");
    await runMigrations({ connectionString: databaseUrl, log: () => {} });
    const { pool } = await import("@workspace/db");
    closePool = () => pool.end();
    const { bootstrapDatabase } = await import("../lib/bootstrap");
    await bootstrapDatabase();

    const { default: app } = await import("../app");
    server = await new Promise<Server>((resolve, reject) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
      s.once("error", reject);
    });
    const port = (server.address() as AddressInfo).port;
    network.allow(port);

    const context = await createContext(`http://127.0.0.1:${port}/api`, pool as unknown as pg.Pool);
    await seedEverything(context, adminEmail, password);
    await printSummary(context, { adminEmail, password: givenPassword ? null : password, adminUsesDemoPassword, hasAdmin });
    log(`Finished in ${Math.round((Date.now() - started) / 1000)} seconds.`);
    return 0;
  } catch (err) {
    console.error(`[db:demo] FAILED: ${err instanceof Error ? err.message : String(err)}`);
    if (process.env.DEMO_DEBUG && err instanceof Error) console.error(err.stack);
    console.error(
      "[db:demo] The database may now hold part of the demo data. To start over: stop the local database, delete .local/pgdata, start it again and re-run this command.",
    );
    return 1;
  } finally {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    await closePool?.().catch(() => {});
    network.restore();
  }
}

function refuse(err: unknown): number {
  const message = err instanceof Error ? err.message || (err as { code?: string }).code || err.name : String(err);
  console.error(`[db:demo] REFUSED: ${message}`);
  console.error("[db:demo] Nothing was changed.");
  return 1;
}

function prepareEnvironment(options: { root: string; workDir: string }, databaseUrl: string): void {
  const env = process.env;
  blankOutboundVariables(env);
  // "test" would silence notifications; anything else would ask for production settings.
  env.NODE_ENV = "development";
  // Date checks in the API use the server's own time zone.
  env.TZ = "Asia/Kolkata";
  for (const name of ["DATABASE_URL", "NEON_DATABASE_URL", "SUPABASE_DATABASE_URL", "MIGRATION_DATABASE_URL"]) env[name] = databaseUrl;
  env.MIGRATIONS_DIR = join(options.root, "lib", "db", "drizzle");
  // Tokens are signed and checked inside this process only.
  env.JWT_SECRET ||= randomBytes(32).toString("hex");
  // Uploaded pictures must stay where the app will look for them. The app creates the folder, after all checks.
  env.UPLOADS_DIR = resolve(options.root, env.UPLOADS_DIR || "uploads");
  // Log files of this run go to its temporary folder.
  env.LOG_DIRECTORY = join(options.workDir, "logs");
  mkdirSync(env.LOG_DIRECTORY, { recursive: true });
  env.LOG_LEVEL = env.DEMO_DEBUG ? "warn" : "fatal";
  // Hundreds of calls from one address in a minute are normal here.
  for (const name of ["RATE_LIMIT_MAX_REQUESTS", "PUBLIC_RATE_LIMIT_MAX", "AUTH_RATE_LIMIT_MAX", "AUTH_RATE_LIMIT_IP_MAX"]) env[name] = "1000000";
}

/** Refuses unless the database is empty. Reads only (enforced by the transaction); a table hidden by row security is an error. */
async function checkDatabase(connectionString: string, configuredAdminEmail: string | undefined): Promise<{ adminEmail: string; hasAdmin: boolean }> {
  const client = new pg.Client({ connectionString, ssl: false, connectionTimeoutMillis: 10_000 });
  await client.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await client.query("SET LOCAL row_security = off");
    const emails = await readUserEmails(client);
    // The app's own default address is used when nothing is configured; without an admin a reserved one is better.
    const adminEmail = configuredAdminEmail?.trim() || emails[0] || "admin@agencyos.test";
    assertDatabaseEmpty(await findExistingData(client, adminEmail));
    await client.query("ROLLBACK");
    return { adminEmail, hasAdmin: emails.length > 0 };
  } finally {
    await client.end();
  }
}

function generatePassword(): string {
  const words = ["mango", "kettle", "lantern", "pebble", "ribbon", "saffron", "teapot", "walnut", "comet", "harbor", "violet", "cactus", "marble", "pickle", "rocket", "sunset"];
  const word = () => {
    const w = words[randomInt(words.length)];
    return w[0].toUpperCase() + w.slice(1);
  };
  return `${word()}-${word()}-${word()}-${randomInt(1000, 10000)}`;
}

async function createContext(baseUrl: string, pool: pg.Pool): Promise<Context> {
  const { signToken } = await import("../lib/jwt");
  const { createApi } = await import("./context");
  const users = new Map<string, DemoUser>();
  const user = (key: string) => {
    const found = users.get(key);
    if (!found) throw new Error(`Unknown demo user "${key}"`);
    return found;
  };
  return {
    pool,
    random: createRandom(20260401),
    today: istDate(),
    users,
    clients: [],
    projects: new Map(),
    vendors: new Map(),
    links: {},
    as: (key) => createApi(baseUrl, () => signToken(user(key).id, user(key).tokenVersion)),
    anonymous: createApi(baseUrl, () => null),
    id: (key) => user(key).id,
  };
}

async function seedEverything(ctx: Context, adminEmail: string, password: string): Promise<void> {
  const people = await import("./people");
  const sales = await import("./sales");
  const work = await import("./work");
  const content = await import("./content");
  const finance = await import("./finance");
  const hr = await import("./hr");

  const { rows } = await ctx.pool.query("SELECT id, name, email, token_version FROM users WHERE lower(email) = lower($1)", [adminEmail]);
  if (!rows[0]) throw new Error("The first admin account was not created.");
  const admin: DemoUser = { key: "root", id: rows[0].id, email: rows[0].email, name: rows[0].name, role: "SUPER_ADMIN", tokenVersion: rows[0].token_version };

  const steps: Array<[string, () => Promise<void>]> = [
    ["People", () => people.seedPeople(ctx, admin, password)],
    ["Company settings", () => finance.seedCompany(ctx)],
    ["Clients", () => sales.seedClients(ctx)],
    ["Leads", () => sales.seedLeads(ctx)],
    ["Projects", () => work.seedProjects(ctx)],
    ["Tasks", () => work.seedTasks(ctx)],
    ["Time, meetings and shoots", () => work.seedTimeMeetingsAndShoots(ctx)],
    ["Content", () => content.seedContent(ctx)],
    ["Ideas", () => content.seedIdeation(ctx)],
    ["Purchases and expenses", () => finance.seedPurchasesAndExpenses(ctx)],
    ["Invoices and payments", () => finance.seedInvoices(ctx)],
    ["Won leads", () => sales.seedConversions(ctx)],
    ["Quotations", () => finance.seedQuotations(ctx)],
    ["Holidays", () => hr.seedHolidays(ctx)],
    ["Leaves", () => hr.seedLeaves(ctx)],
    ["Attendance and overtime", () => hr.seedAttendance(ctx)],
    ["Payroll", () => hr.seedPayroll(ctx)],
    ["Work reports", () => hr.seedWorkReports(ctx)],
    ["Notifications", () => hr.tidyNotifications(ctx)],
  ];
  for (const [name, run] of steps) {
    const at = Date.now();
    await run();
    log(`${name}: done (${((Date.now() - at) / 1000).toFixed(1)}s)`);
  }
}

async function printSummary(
  ctx: Context,
  account: { adminEmail: string; password: string | null; adminUsesDemoPassword: boolean; hasAdmin: boolean },
): Promise<void> {
  const tables: Array<[string, string]> = [
    ["Users", "users"], ["Clients", "clients"], ["Leads", "leads"], ["Projects", "projects"], ["Subprojects", "subprojects"], ["Milestones", "project_milestones"],
    ["Tasks", "tasks"], ["Content posts", "content_posts"], ["Uploaded files", "stored_files"], ["Content ideas", "content_ideas"], ["Shoots", "shoots"], ["Meetings", "meetings"],
    ["Quotations", "quotations"], ["Invoices", "invoices"], ["Payments", "payments"], ["Vendors", "vendors"], ["Purchase orders", "purchase_orders"],
    ["Expenses", "employee_expenses"], ["Attendance rows", "attendance"], ["Corrections", "attendance_corrections"], ["Leave requests", "leave_requests"], ["Holidays", "holidays"],
    ["Payslips", "payslips"], ["Work reports", "work_reports"], ["Time entries", "time_entries"], ["Approval requests", "approval_requests"], ["Notifications", "notifications"],
  ];
  const lines: string[] = ["", `Demo data created for ${ctx.today} (India).`, "", "Records:"];
  for (const [label, table] of tables) {
    const { rows } = await ctx.pool.query(`SELECT count(*)::int AS n FROM "${table}"`);
    lines.push(`  ${label.padEnd(20)}${rows[0].n}`);
  }
  const { rows: files } = await ctx.pool.query("SELECT filename FROM stored_files");
  const folder = process.env.UPLOADS_DIR!;
  const bytes = files.reduce((sum, f) => sum + statSync(join(folder, f.filename)).size, 0);
  lines.push("", `The uploaded files (${(bytes / 1024 / 1024).toFixed(1)} MB) are in ${folder}`);
  lines.push("", "Sign-in emails by role:");
  for (const u of ctx.users.values()) lines.push(`  ${u.role.padEnd(24)}${u.email}`);
  lines.push("", "Links that need no sign-in (add them to the address of the web app):", `  Client portal     ${ctx.links.portal}`, `  Content calendar  ${ctx.links.calendar}`, "");
  lines.push(
    account.password
      ? `Password for all demo accounts: ${account.password}  (generated now and shown only this once)`
      : "Password for all demo accounts: the value of DEMO_PASSWORD.",
  );
  if (account.adminUsesDemoPassword) lines.push(`The first admin (${account.adminEmail}) did not exist and DEFAULT_ADMIN_PASSWORD is not set, so it was created with the demo password too.`);
  else if (account.hasAdmin) lines.push(`The first admin (${account.adminEmail}) already existed; its password was not changed.`);
  else lines.push(`The first admin (${account.adminEmail}) was created with DEFAULT_ADMIN_PASSWORD.`);
  lines.push("");
  console.log(lines.join("\n"));
}
