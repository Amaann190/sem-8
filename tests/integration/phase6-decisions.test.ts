// Phase 6 batch 2 (product-owner decisions): D-23 base64-in-Postgres file migration, B-57 Telegram offset in the
// settings row, B-28 payroll note, 5.7-7 admin password reset, 5.8-3 lean lists and bounded attendance,
// 5.8-4 invoice template images read once.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { and, eq, inArray } from "drizzle-orm";
import { db, pool } from "@workspace/db";
import {
  agencySettingsTable,
  attendanceTable,
  auditLogsTable,
  clientsTable,
  contentPostsTable,
  storedFilesTable,
  usersTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { UPLOADS_DIR } from "../../artifacts/api-server/src/routes/uploads";
import { migrateDbFiles } from "../../artifacts/api-server/src/lib/dbFileMigration";
import { extensionForMime } from "../../artifacts/api-server/src/lib/uploadPolicy";
import { readTelegramOffset, writeTelegramOffset } from "../../artifacts/api-server/src/modules/ai/telegramOffsetStore";
import { generateTemporaryPassword } from "../../artifacts/api-server/src/routes/users";
import { PAYROLL_NOTES } from "../../artifacts/api-server/src/lib/payroll-calc";
import { bearer, createRoot, createUser, API_ORIGIN_HEADERS, type SeededUser } from "../security/helpers";

const sha = (b: Buffer) => crypto.createHash("sha256").update(b).digest("hex");
const quiet = () => {};

// A real (tiny) PNG, and some other bytes that are not text, so the round trip is a true byte comparison.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);
const PDF = Buffer.concat([Buffer.from("%PDF-1.4\n"), crypto.randomBytes(3000), Buffer.from("\n%%EOF")]);

const clientIds: string[] = [];
const storedIds: string[] = [];
const userIds: string[] = [];
const postIds: string[] = [];
const scratchDirs: string[] = [];
const uploadedNames: string[] = [];

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "files-migrate-"));
  scratchDirs.push(dir);
  return dir;
}

async function newClient(values: Record<string, unknown> = {}): Promise<string> {
  const [c] = await db
    .insert(clientsTable)
    .values({ companyName: `D23 ${crypto.randomBytes(3).toString("hex")}`, ...values } as any)
    .returning({ id: clientsTable.id });
  clientIds.push(c.id);
  return c.id;
}

async function newStored(filename: string, data: Buffer | string, extra: Record<string, unknown> = {}): Promise<string> {
  const text = typeof data === "string" ? data : data.toString("base64");
  const size = typeof data === "string" ? Buffer.from(data, "base64").length : data.length;
  const [r] = await db
    .insert(storedFilesTable)
    .values({ filename, originalName: filename, mimeType: "application/octet-stream", size, data: text, ...extra } as any)
    .returning({ id: storedFilesTable.id });
  storedIds.push(r.id);
  return r.id;
}

async function clientLogo(id: string): Promise<string | null> {
  const [r] = await db.select({ logoUrl: clientsTable.logoUrl }).from(clientsTable).where(eq(clientsTable.id, id));
  return r?.logoUrl ?? null;
}

afterAll(async () => {
  if (postIds.length) await db.delete(contentPostsTable).where(inArray(contentPostsTable.id, postIds)).catch(() => {});
  if (clientIds.length) await db.delete(clientsTable).where(inArray(clientsTable.id, clientIds)).catch(() => {});
  if (storedIds.length) await db.delete(storedFilesTable).where(inArray(storedFilesTable.id, storedIds)).catch(() => {});
  if (uploadedNames.length) await db.delete(storedFilesTable).where(inArray(storedFilesTable.filename, uploadedNames)).catch(() => {});
  if (userIds.length) {
    await db.delete(auditLogsTable).where(inArray(auditLogsTable.targetUserId, userIds)).catch(() => {});
    await db.delete(usersTable).where(inArray(usersTable.id, userIds)).catch(() => {});
  }
  for (const d of scratchDirs) fs.rmSync(d, { recursive: true, force: true });
});

describe("D-23: files stored as base64 in Postgres move to the upload disk", () => {
  it("maps data URL types through the upload policy", () => {
    expect(extensionForMime("image/png")).toBe("png");
    expect(extensionForMime("image/jpeg")).toBe("jpg");
    expect(extensionForMime("application/pdf")).toBe("pdf");
    expect(extensionForMime("text/csv")).toBe("csv");
    expect(extensionForMime("image/svg+xml")).toBeNull();
    expect(extensionForMime("text/html")).toBeNull();
    expect(extensionForMime("application/x-unknown")).toBeNull();
  });

  it("dry run reports and changes nothing; the real run moves files byte for byte; a second run does nothing", async () => {
    const dir = scratch();
    const goodName = `${crypto.randomUUID()}.pdf`;
    const svgName = `${crypto.randomUUID()}.svg`;
    const badB64Name = `${crypto.randomUUID()}.png`;
    const wrongSizeName = `${crypto.randomUUID()}.png`;
    const conflictName = `${crypto.randomUUID()}.png`;
    const sameName = `${crypto.randomUUID()}.png`;

    const goodId = await newStored(goodName, PDF);
    const svgId = await newStored(svgName, Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"));
    const badId = await newStored(badB64Name, "!!!not base64!!!", { size: 5 });
    const wrongSizeId = await newStored(wrongSizeName, PNG, { size: PNG.length + 1 });
    const conflictId = await newStored(conflictName, PNG);
    fs.writeFileSync(path.join(dir, conflictName), Buffer.from("a different file already on disk"));
    const sameId = await newStored(sameName, PNG);
    fs.writeFileSync(path.join(dir, sameName), PNG); // same bytes already on disk: row can be finalized

    const pngUrl = `data:image/png;base64,${PNG.toString("base64")}`;
    const logoClient = await newClient({ logoUrl: pngUrl });
    const svgClient = await newClient({ logoUrl: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}` });
    const plainClient = await newClient({ logoUrl: "https://example.com/logo.png" });
    // A JSON column holding a list of media: one data URL, one normal URL.
    const postClient = await newClient();
    const [post] = await db
      .insert(contentPostsTable)
      .values({ clientId: postClient, title: "D23 post", mediaUrls: [pngUrl, "/api/uploads/existing.png"] } as any)
      .returning({ id: contentPostsTable.id });
    postIds.push(post.id);

    const before = await db.select().from(storedFilesTable).where(inArray(storedFilesTable.id, storedIds));

    // Dry run
    const dry = await migrateDbFiles({ dryRun: true, uploadsDir: dir, log: quiet });
    expect(dry.dryRun).toBe(true);
    expect(dry.storedFiles.found).toBeGreaterThanOrEqual(6);
    expect(dry.totals.bytes).toBeGreaterThan(PDF.length);
    expect(dry.totals.migrated).toBe(0);
    expect(fs.existsSync(path.join(dir, goodName))).toBe(false);
    expect(await clientLogo(logoClient)).toBe(pngUrl);
    const afterDry = await db.select().from(storedFilesTable).where(inArray(storedFilesTable.id, storedIds));
    expect(afterDry.map((r) => r.data).sort()).toEqual(before.map((r) => r.data).sort());

    // Real run
    const run = await migrateDbFiles({ uploadsDir: dir, log: quiet });
    expect(run.locked).toBe(false);
    expect(run.totals.failed).toBe(0);

    // stored_files: the good row moved, with verified content
    const [good] = await db.select().from(storedFilesTable).where(eq(storedFilesTable.id, goodId));
    expect(good.data).toBeNull();
    expect(good.url).toBe(`/api/uploads/${goodName}`);
    expect(good.sha256).toBe(sha(PDF));
    expect(good.migratedAt).not.toBeNull();
    const onDisk = fs.readFileSync(path.join(dir, goodName));
    expect(onDisk.equals(PDF)).toBe(true);

    // the same-bytes-on-disk row is finalized without rewriting
    const [same] = await db.select().from(storedFilesTable).where(eq(storedFilesTable.id, sameId));
    expect(same.data).toBeNull();

    // rows that must stay: disallowed type, invalid base64, wrong size, conflicting file on disk
    for (const id of [svgId, badId, wrongSizeId, conflictId]) {
      const [r] = await db.select().from(storedFilesTable).where(eq(storedFilesTable.id, id));
      expect(r.data, id).not.toBeNull();
      expect(r.url).toBeNull();
    }
    expect(fs.existsSync(path.join(dir, svgName))).toBe(false);
    expect(fs.readFileSync(path.join(dir, conflictName)).toString()).toBe("a different file already on disk");
    expect(run.leftInPlace.some((l) => l.includes(svgName) && /not allowed/.test(l))).toBe(true);
    expect(run.leftInPlace.some((l) => l.includes(conflictName))).toBe(true);

    // a data URL in a text column -> a random-named file with the same bytes
    const logo = await clientLogo(logoClient);
    expect(logo).toMatch(/^\/api\/uploads\/[0-9a-f-]{36}\.png$/);
    expect(fs.readFileSync(path.join(dir, path.basename(logo!))).equals(PNG)).toBe(true);
    // an SVG data URL and a normal URL stay as they were
    expect(await clientLogo(svgClient)).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(await clientLogo(plainClient)).toBe("https://example.com/logo.png");

    // a data URL inside a JSON array column
    const [p] = await db.select({ mediaUrls: contentPostsTable.mediaUrls }).from(contentPostsTable).where(eq(contentPostsTable.id, post.id));
    const media = p.mediaUrls as string[];
    expect(media[0]).toMatch(/^\/api\/uploads\/[0-9a-f-]{36}\.png$/);
    expect(media[1]).toBe("/api/uploads/existing.png");
    expect(fs.readFileSync(path.join(dir, path.basename(media[0]))).equals(PNG)).toBe(true);

    // Idempotent: nothing left to move, nothing new on disk
    const filesBefore = fs.readdirSync(dir).sort();
    const again = await migrateDbFiles({ uploadsDir: dir, log: quiet });
    expect(again.totals.migrated).toBe(0);
    expect(again.totals.failed).toBe(0);
    expect(fs.readdirSync(dir).sort()).toEqual(filesBefore);
    expect(await clientLogo(logoClient)).toBe(logo);
    expect(fs.readdirSync(dir).some((f) => f.includes(".tmp-"))).toBe(false);
  });

  it("old (base64) and new (URL) rows are both served during the transition", async () => {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    const oldName = `${crypto.randomUUID()}.pdf`;
    const newName = `${crypto.randomUUID()}.pdf`;
    const gone = path.join(UPLOADS_DIR, oldName);
    await newStored(oldName, PDF); // only in the database
    await newStored(newName, PDF); // will be migrated
    fs.rmSync(gone, { force: true });

    const old = await request(app).get(`/api/uploads/${oldName}`);
    expect(old.status).toBe(200);
    expect(Buffer.from(old.body).equals(PDF)).toBe(true);
    fs.rmSync(gone, { force: true }); // the handler restored it to disk; remove again so the next step is meaningful

    // migrate only what is in the database into the real upload folder
    const run = await migrateDbFiles({ uploadsDir: UPLOADS_DIR, log: quiet });
    expect(run.totals.failed).toBe(0);
    const [row] = await db.select().from(storedFilesTable).where(eq(storedFilesTable.filename, newName));
    expect(row.data).toBeNull();

    for (const name of [oldName, newName]) {
      const res = await request(app).get(`/api/uploads/${name}`);
      expect(res.status, name).toBe(200);
      expect(Buffer.from(res.body).equals(PDF)).toBe(true);
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      fs.rmSync(path.join(UPLOADS_DIR, name), { force: true });
    }
    // a migrated row whose disk file is gone is a clean 404, not a crash
    const missing = await request(app).get(`/api/uploads/${newName}`);
    expect(missing.status).toBe(404);
  });

  it("new uploads keep their bytes on disk only (no base64 copy in Postgres)", async () => {
    const user = await createUser({ systemRole: "SUPER_ADMIN", role: "SUPER_ADMIN" });
    userIds.push(user.id);
    const up = await request(app)
      .post("/api/uploads")
      .set(bearer(user.token))
      .attach("file", PNG, { filename: "pixel.png", contentType: "image/png" });
    expect(up.status).toBe(201);
    uploadedNames.push(up.body.filename);
    const [row] = await db.select().from(storedFilesTable).where(eq(storedFilesTable.filename, up.body.filename));
    expect(row.data).toBeNull();
    expect(row.url).toBe(up.body.url);
    expect(fs.readFileSync(path.join(UPLOADS_DIR, up.body.filename)).equals(PNG)).toBe(true);
    const served = await request(app).get(up.body.url);
    expect(served.status).toBe(200);
    expect(Buffer.from(served.body).equals(PNG)).toBe(true);
    fs.rmSync(path.join(UPLOADS_DIR, up.body.filename), { force: true });
  });

  it("a second run while one is in progress does nothing, and a broken upload folder never touches the database", async () => {
    const holder = await pool.connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [7_302_023_001]);
      const blocked = await migrateDbFiles({ uploadsDir: scratch(), log: quiet });
      expect(blocked.locked).toBe(true);
      expect(blocked.totals.found).toBe(0);
    } finally {
      await holder.query("SELECT pg_advisory_unlock($1)", [7_302_023_001]);
      holder.release();
    }

    const id = await newStored(`${crypto.randomUUID()}.pdf`, PDF);
    const notADir = path.join(scratch(), "file");
    fs.writeFileSync(notADir, "x");
    await expect(migrateDbFiles({ uploadsDir: notADir, log: quiet })).rejects.toThrow();
    const [r] = await db.select().from(storedFilesTable).where(eq(storedFilesTable.id, id));
    expect(r.data).not.toBeNull();
  });
});

describe("B-57: the Telegram polling offset lives in the settings row", () => {
  it("is saved, read back after a restart, and only ever moves forward", async () => {
    await db
      .insert(agencySettingsTable)
      .values({ id: "default" })
      .onConflictDoNothing();
    await db.update(agencySettingsTable).set({ telegramUpdateOffset: null }).where(eq(agencySettingsTable.id, "default"));
    expect(await readTelegramOffset()).toBe(0);
    await writeTelegramOffset(1001);
    expect(await readTelegramOffset()).toBe(1001);
    await writeTelegramOffset(990); // a late write cannot move it back
    expect(await readTelegramOffset()).toBe(1001);
    await writeTelegramOffset(1002);
    expect(await readTelegramOffset()).toBe(1002);
    await writeTelegramOffset(0);
    await writeTelegramOffset(Number.NaN);
    expect(await readTelegramOffset()).toBe(1002);
    await db.update(agencySettingsTable).set({ telegramUpdateOffset: null }).where(eq(agencySettingsTable.id, "default"));
  });
});

describe("B-28: payroll shows that statutory deductions are not calculated", () => {
  let root: SeededUser;
  let emp: SeededUser;
  beforeAll(async () => {
    root = await createRoot();
    emp = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "Notes Employee" });
    userIds.push(root.id, emp.id);
    await db.update(usersTable).set({ monthlySalary: 30000 }).where(eq(usersTable.id, emp.id));
  });

  it("the note text is the one the product owner approved", () => {
    expect(PAYROLL_NOTES).toEqual(["Statutory deductions (PF/ESI/PT/TDS) are not calculated by this app."]);
  });

  it("the payroll month response, the payslip JSON and the payslip HTML carry the note", async () => {
    const summary = await request(app).get("/api/payroll/summary").query({ month: "2025-02" }).set(bearer(root.token));
    expect(summary.status).toBe(200);
    expect(summary.body.notes).toEqual([...PAYROLL_NOTES]);

    const slip = await request(app).get(`/api/payroll/${emp.id}/payslip`).query({ month: "2025-02" }).set(bearer(emp.token));
    expect(slip.status).toBe(200);
    expect(slip.body.notes).toEqual([...PAYROLL_NOTES]);

    const html = await request(app).get(`/api/payroll/${emp.id}/payslip-pdf`).query({ month: "2025-02" }).set(bearer(emp.token));
    expect(html.status).toBe(200);
    expect(html.text).toContain("Statutory deductions (PF/ESI/PT/TDS) are not calculated by this app.");
  });
});

describe("5.7-7: administrator password reset", () => {
  let root: SeededUser;
  let manager: SeededUser;
  let plain: SeededUser;
  let noManage: SeededUser;

  beforeAll(async () => {
    root = await createRoot();
    manager = await createUser({ systemRole: "MANAGER", role: "MANAGER", allowedModules: ["team"] });
    plain = await createUser({ systemRole: "EDITOR", role: "EDITOR", name: "Reset Target" });
    noManage = await createUser({ systemRole: "EDITOR", role: "EDITOR" });
    userIds.push(root.id, manager.id, plain.id, noManage.id);
  });

  const reset = (actor: SeededUser, id: string) =>
    request(app).post(`/api/users/${id}/reset-password`).set(bearer(actor.token)).set(API_ORIGIN_HEADERS).send({});

  it("generates strong random temporary passwords", () => {
    const a = generateTemporaryPassword();
    const b = generateTemporaryPassword();
    expect(a).toHaveLength(14);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-HJ-NP-Za-km-z2-9]+$/);
  });

  it("a manager resets a plain user: one-time password, old password and old tokens stop working, change is forced", async () => {
    const before = await request(app).get("/api/auth/me").set(bearer(plain.token));
    expect(before.status).toBe(200);

    const res = await reset(manager, plain.id);
    expect(res.status).toBe(200);
    expect(res.headers["cache-control"]).toMatch(/no-store/);
    expect(res.body).toMatchObject({ userId: plain.id, mustChangePassword: true });
    const temp = res.body.temporaryPassword as string;
    expect(temp).toHaveLength(14);

    const [afterReset] = await db.select({ sessions: usersTable.refreshSessions }).from(usersTable).where(eq(usersTable.id, plain.id));
    expect(afterReset.sessions).toEqual([]); // every refresh session was revoked

    // the old access token is dead (tokenVersion bumped), the old password no longer logs in, the temporary one does
    expect((await request(app).get("/api/auth/me").set(bearer(plain.token))).status).toBe(401);
    const oldLogin = await request(app).post("/api/auth/login").set(API_ORIGIN_HEADERS).send({ email: plain.email, password: plain.password });
    expect(oldLogin.status).toBe(401);
    const login = await request(app).post("/api/auth/login").set(API_ORIGIN_HEADERS).send({ email: plain.email, password: temp });
    expect(login.status).toBe(200);
    expect(login.body.mustChangePassword).toBe(true);

    // the password is stored hashed, never shown again, and never written to the audit log
    const [row] = await db.select().from(usersTable).where(eq(usersTable.id, plain.id));
    expect(row.password).not.toBe(temp);
    expect(row.mustChangePassword).toBe(true);
    const audits = await db
      .select()
      .from(auditLogsTable)
      .where(and(eq(auditLogsTable.targetUserId, plain.id), eq(auditLogsTable.action, "USER_PASSWORD_RESET")));
    expect(audits).toHaveLength(1);
    expect(audits[0].adminUserId).toBe(manager.id);
    expect(JSON.stringify(audits[0])).not.toContain(temp);
  });

  it("is refused for yourself, for people without users.manage, for admin accounts unless root, and for bad ids", async () => {
    expect((await reset(manager, manager.id)).status).toBe(400);
    expect((await reset(noManage, plain.id)).status).toBe(403);
    expect((await reset(manager, root.id)).status).toBe(403);
    const otherManager = await createUser({ systemRole: "MANAGER", role: "MANAGER" });
    userIds.push(otherManager.id);
    expect((await reset(manager, otherManager.id)).status).toBe(403);
    expect((await reset(root, "not-a-uuid")).status).toBe(400);
    expect((await reset(root, crypto.randomUUID())).status).toBe(404);
    const [stillRoot] = await db.select().from(usersTable).where(eq(usersTable.id, root.id));
    expect(stillRoot.mustChangePassword).toBeFalsy();
  });

  it("a root may reset an admin-class account, and unauthenticated calls are 401", async () => {
    const admin = await createUser({ systemRole: "ADMIN", role: "ADMIN" });
    userIds.push(admin.id);
    const res = await reset(root, admin.id);
    expect(res.status).toBe(200);
    expect(res.body.temporaryPassword).toBeTruthy();
    const anon = await request(app).post(`/api/users/${admin.id}/reset-password`).set(API_ORIGIN_HEADERS).send({});
    expect(anon.status).toBe(401);
  });
});

describe("5.8-3: lean lists and bounded attendance", () => {
  let root: SeededUser;
  let worker: SeededUser;
  beforeAll(async () => {
    root = await createRoot();
    worker = await createUser({ systemRole: "EMPLOYEE", role: "EMPLOYEE", name: "Att Worker" });
    userIds.push(root.id, worker.id);
    const dates = ["2031-05-01", "2031-05-02", "2031-05-03", "2031-05-04", "2031-05-05"];
    for (const d of dates) {
      await db.insert(attendanceTable).values({ userId: worker.id, date: d, status: "PRESENT", checkInAt: new Date(`${d}T04:00:00Z`) } as any);
    }
  });
  afterAll(async () => {
    await db.delete(attendanceTable).where(eq(attendanceTable.userId, worker.id)).catch(() => {});
  });

  it("?fields= keeps only the named keys (and id) on the client list; default is unchanged", async () => {
    const id = await newClient({ email: "lean@example.com" });
    const full = await request(app).get("/api/clients").set(bearer(root.token));
    const row = full.body.find((c: any) => c.id === id);
    expect(Object.keys(row).length).toBeGreaterThan(5);
    const lean = await request(app).get("/api/clients").query({ fields: "companyName,status,notAColumn,bad key!" }).set(bearer(root.token));
    expect(lean.status).toBe(200);
    const leanRow = lean.body.find((c: any) => c.id === id);
    expect(Object.keys(leanRow).sort()).toEqual(["companyName", "id", "status"]);
    for (const path_ of ["/api/projects", "/api/tasks", "/api/invoices"]) {
      const res = await request(app).get(path_).query({ fields: "id" }).set(bearer(root.token));
      expect(res.status, path_).toBe(200);
      for (const r of res.body) expect(Object.keys(r), path_).toEqual(["id"]);
    }
  });

  it("attendance: same default response, optional paging with a total, a date window and the user name from a join", async () => {
    const all = await request(app).get("/api/attendance").query({ userId: worker.id }).set(bearer(root.token));
    expect(all.status).toBe(200);
    expect(all.body).toHaveLength(5);
    expect(all.body[0]).toMatchObject({ userName: "Att Worker", date: "2031-05-05" });
    expect(all.headers["x-total-count"]).toBe("5");

    const page = await request(app).get("/api/attendance").query({ userId: worker.id, limit: 2, offset: 1 }).set(bearer(root.token));
    expect(page.body.map((r: any) => r.date)).toEqual(["2031-05-04", "2031-05-03"]);
    expect(page.headers["x-total-count"]).toBe("5");

    const win = await request(app).get("/api/attendance").query({ userId: worker.id, from: "2031-05-02", to: "2031-05-03" }).set(bearer(root.token));
    expect(win.body.map((r: any) => r.date)).toEqual(["2031-05-03", "2031-05-02"]);

    expect((await request(app).get("/api/attendance").query({ from: "yesterday" }).set(bearer(root.token))).status).toBe(400);
    expect((await request(app).get("/api/attendance").query({ limit: "abc" }).set(bearer(root.token))).status).toBe(400);
  });
});

describe("5.8-2: pagination stays opt-in", () => {
  it("lists answer in full without paging parameters and page with them", async () => {
    const root = await createRoot();
    userIds.push(root.id);
    for (let i = 0; i < 3; i++) await newClient();
    const full = await request(app).get("/api/clients").set(bearer(root.token));
    const paged = await request(app).get("/api/clients").query({ limit: 2 }).set(bearer(root.token));
    expect(full.body.length).toBeGreaterThanOrEqual(3);
    expect(paged.body).toHaveLength(2);
    expect(Number(paged.headers["x-total-count"])).toBe(full.body.length);
  });
});

describe("B-30 / D-09 / I-20: the docs carry the single-instance limits and the rotation checklist", () => {
  const doc = (name: string) => fs.readFileSync(path.resolve(__dirname, "../../docs", name), "utf8");
  it("has a Scaling section naming what breaks with 2+ instances", () => {
    const deployment = doc("deployment.md");
    expect(deployment).toMatch(/^## Scaling: one server/m);
    for (const word of ["Rate limits", "Uploads", "Telegram", "Schedulers"]) expect(deployment).toContain(word);
  });
  it("has the security checklist for the repo owner", () => {
    const security = doc("security.md");
    expect(security).toMatch(/^## Security checklist for the repo owner/m);
    for (const word of ["database password", "every** admin password", "DEFAULT_ADMIN_PASSWORD", "JWT_SECRET", "CRON_SECRET", "ALLOWED_ORIGINS", "Never commit `.env`", "public git history"]) {
      expect(security, word).toContain(word);
    }
  });
});
