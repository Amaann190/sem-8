// GET /api/dashboard/setup on its own database, from a fresh install to a finished setup.
// The tests build on each other and run in order.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import request from "supertest";
import { getTestDatabaseUrl, TEST_ADMIN_EMAIL, testDbEnv } from "../setup/test-env";

const DB_NAME = `setup_checklist_${process.pid}`;
const TEN_MINUTES = 10 * 60 * 1000;
const scratchUrl = (() => {
  const url = new URL(getTestDatabaseUrl());
  url.pathname = `/${DB_NAME}`;
  return url.href;
})();

async function onTestServer(sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: getTestDatabaseUrl(), ssl: false });
  await client.connect();
  await client.query(sql).finally(() => client.end());
}

const ORDER = ["company", "team", "salary", "holidays", "client", "quotation"];
const savedEnv = { ...process.env };
let app: any;
let pool: pg.Pool | undefined;
let helpers: typeof import("../security/helpers");
let rootToken: string;
let memberId: string;
let clientId: string;

const as = (token: string) => ({ Authorization: `Bearer ${token}` });
const send = (method: "post" | "put" | "patch" | "delete", path: string, body?: object) =>
  request(app)[method](path).set(as(rootToken)).send(body);
const getSetup = (token = rootToken) => request(app).get("/api/dashboard/setup").set(as(token));

/** The ids of the finished steps, after checking the rest of the answer. */
async function done(): Promise<string[]> {
  const res = await getSetup();
  expect(res.status, res.text).toBe(200);
  const ids = res.body.steps.filter((s: any) => s.done).map((s: any) => s.id);
  // Exact: nothing but step ids, yes/no answers and counts leaves the server.
  expect(res.body).toEqual({
    steps: ORDER.map((id) => ({ id, done: ids.includes(id) })), doneCount: ids.length, total: 6, complete: ids.length === 6,
  });
  return ids;
}

beforeAll(async () => {
  await onTestServer(`CREATE DATABASE ${DB_NAME}`);
  Object.assign(process.env, testDbEnv(scratchUrl));
  // The database module connects to whatever the environment says when it is first loaded.
  vi.resetModules();
  const { runMigrations } = await import("../../lib/db/src/migrate");
  await runMigrations({ connectionString: scratchUrl, log: () => {} });
  ({ pool } = (await import("@workspace/db")) as unknown as { pool: pg.Pool });
  const { bootstrapDatabase } = await import("../../artifacts/api-server/src/lib/bootstrap");
  await bootstrapDatabase();
  ({ default: app } = await import("../../artifacts/api-server/src/app"));
  helpers = await import("../security/helpers");
  const { signToken } = await import("../../artifacts/api-server/src/lib/jwt");
  const { rows } = await pool.query("SELECT id, token_version FROM users WHERE email = $1", [TEST_ADMIN_EMAIL.toLowerCase()]);
  rootToken = signToken(rows[0].id, rows[0].token_version);
}, TEN_MINUTES);

afterAll(async () => {
  await pool?.end();
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
  vi.resetModules();
  await onTestServer(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`);
}, 60_000);

describe("GET /api/dashboard/setup", () => {
  it("has nothing done on a fresh install, and only reads", async () => {
    const { rows } = await pool!.query(
      "SELECT current_database() AS name, (SELECT count(*)::int FROM users) AS users, (SELECT count(*)::int FROM holidays) AS holidays",
    );
    // The built-in holidays of two years are there and must not tick the step.
    expect(rows[0]).toEqual({ name: DB_NAME, users: 1, holidays: 8 });
    await pool!.query("DELETE FROM agency_settings");
    expect(await done()).toEqual([]);
    expect((await pool!.query("SELECT id FROM agency_settings")).rows).toEqual([]);
  });

  it("does not count a public sign-up that waits for approval", async () => {
    const res = await request(app).post("/api/auth/register")
      .send({ name: "Stranger", email: "stranger@agencyos.test", password: "Stranger-Pass-1!" });
    expect(res.status, res.text).toBe(201);
    // Even with a salary, a pending account is not staff.
    await pool!.query("UPDATE users SET monthly_salary = 100 WHERE email = 'stranger@agencyos.test'");
    expect(await done()).toEqual([]);
  });

  // Each case changes the fresh install, checks which steps are done, and puts it back.
  const user = (role: string, extra: { active?: boolean; by?: string; deleted?: boolean; salary?: number } = {}) =>
    `INSERT INTO users (id, name, email, role, system_role, is_active, created_by, deleted_at, monthly_salary)
     VALUES ('case', 'Case', 'case@agencyos.test', '${role}', '${role}', ${extra.active ?? true}, ${extra.by ? `'${extra.by}'` : "NULL"},
             ${extra.deleted ? "now()" : "NULL"}, ${extra.salary ?? 0})`;
  const settings = (columns: string, values: string) => `INSERT INTO agency_settings (id, ${columns}) VALUES ('default', ${values})`;
  const holiday = (name: string, date: string) => `INSERT INTO holidays (id, name, date) VALUES ('case', '${name}', '${date}')`;
  const noUser = "DELETE FROM users WHERE id = 'case'";
  const noSettings = "DELETE FROM agency_settings";
  const noHoliday = "DELETE FROM holidays WHERE id = 'case'";
  it.each<[string, string, string, string[]]>([
    ["an approved sign-up is on the team", user("TEAM_MEMBER"), noUser, ["team"]],
    ["a person who was added and then deactivated still counts", user("TEAM_MEMBER", { active: false, by: "root" }), noUser, ["team"]],
    ["a deleted person still counts, with the salary", user("TEAM_MEMBER", { active: false, by: "root", deleted: true, salary: 1 }), noUser, ["team", "salary"]],
    ["a second Super Admin on a salary is not the team", user("SUPER_ADMIN", { by: "root", salary: 100 }), noUser, []],
    ["a client login is not the team", user("CLIENT", { by: "root", salary: 100 }), noUser, []],
    ["a legal name without a state is not enough", settings("legal_name", "'Acme LLP'"), noSettings, []],
    ["a state without a legal name is not enough", settings("legal_name, company_state", "'  ', 'Kerala'"), noSettings, []],
    ["an unknown state is not enough", settings("legal_name, company_state", "'Acme LLP', 'Atlantis'"), noSettings, []],
    ["the state code gives the state", settings("legal_name, company_state_code", "'Acme LLP', '32'"), noSettings, ["company"]],
    ["the GSTIN gives the state", settings("legal_name, gstin", "'Acme LLP', '27ABCDE1234F1Z5'"), noSettings, ["company"]],
    ["a built-in holiday of another year is not the agency's own", holiday("Republic Day", "2020-01-26"), noHoliday, []],
    ["a built-in name on another day is the agency's own", holiday("Republic Day", "2020-01-27"), noHoliday, ["holidays"]],
    ["an own name on a built-in day is the agency's own", holiday("Founders Day", "2020-01-26"), noHoliday, ["holidays"]],
    ["an invoice counts like a quotation", "INSERT INTO invoices (id) VALUES ('case')", "DELETE FROM invoices", ["quotation"]],
  ])("%s", async (_name, change, undo, expected) => {
    await pool!.query(change);
    try {
      expect(await done()).toEqual(expected);
    } finally {
      await pool!.query(undo);
    }
  });

  it("finishes one step at a time through the real screens' requests", async () => {
    expect(await done()).toEqual([]);

    const company = await send("put", "/api/settings/company", { legalName: "Acme Media LLP", state: "Maharashtra" });
    expect(company.status, company.text).toBe(200);
    expect(company.body.gstin).toBe("");
    expect(await done()).toEqual(["company"]);

    const member = await send("post", "/api/users", { name: "First Member", email: "first@agencyos.test", systemRole: "TEAM_MEMBER" });
    expect(member.status, member.text).toBe(201);
    memberId = member.body.id;
    expect(await done()).toEqual(["company", "team"]);

    const salary = await send("patch", `/api/payroll/${memberId}/pay-details`, { monthlySalary: 30000 });
    expect(salary.status, salary.text).toBe(200);
    expect(await done()).toEqual(["company", "team", "salary"]);

    const festival = await send("post", "/api/holidays", { name: "Local festival", date: `${new Date().getUTCFullYear()}-11-05`, type: "FESTIVAL" });
    expect(festival.status, festival.text).toBe(201);
    expect(await done()).toEqual(["company", "team", "salary", "holidays"]);

    const client = await send("post", "/api/clients", { companyName: "First Client" });
    expect(client.status, client.text).toBe(201);
    clientId = client.body.id;
    expect(await done()).toEqual(["company", "team", "salary", "holidays", "client"]);

    const quotation = await send("post", "/api/quotations", { clientId, lineItems: [{ itemName: "Reels", qty: 1, unitPrice: 1000, taxRate: 18 }] });
    expect(quotation.status, quotation.text).toBe(201);
    expect(await done()).toEqual(ORDER);
  });

  it("stays complete after the client is deleted", async () => {
    expect((await send("delete", `/api/clients/${clientId}`)).status).toBe(204);
    expect(await done()).toEqual(ORDER);
  });

  it("answers a Super Admin only", async () => {
    expect((await request(app).get("/api/dashboard/setup")).status).toBe(401);
    for (const systemRole of ["TEAM_MEMBER", "MANAGER"]) {
      const { token } = await helpers.createUser({ systemRole });
      const res = await getSetup(token);
      expect(res.status, systemRole).toBe(403);
      expect(res.body).not.toHaveProperty("steps");
    }
    expect((await getSetup()).status).toBe(200);
  });
});
