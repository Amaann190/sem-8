// Phase 4 QA fix batch: S3 overtime approvers, S4 legacy overtime migration, S5 finalize includes everyone who
// was in the month, M1 company state warning, M2 typed invoice numbers, M4 GST dates with a time part,
// M5/M6 migration helpers, M7 approve-vs-finalize race, M8 re-receiving a PO, M9 payslip hourly rate,
// M10 finalizing an empty month, billed vs collected.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { attendanceTable, clientsTable, payrollRunsTable, payslipsTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { getTestAdmin } from "../test-helper";
import { bearer, createRoot, createUser, type SeededUser } from "../security/helpers";
import { ensurePayrollSchema, LEGACY_OVERTIME_MIGRATION, migrateLegacyOvertime } from "../../artifacts/api-server/src/lib/payroll-bootstrap";
import { convertFloatColumnToNumeric, ensureForeignKeyAction } from "../../artifacts/api-server/src/lib/financeSchema";

const createdUserIds: string[] = [];
const createdClientIds: string[] = [];
const runMonths: string[] = [];

async function seedUser(opts: { systemRole?: string; salary?: number; name?: string; modules?: string[]; active?: boolean } = {}): Promise<SeededUser> {
  const u = await createUser({
    systemRole: opts.systemRole ?? "EMPLOYEE",
    role: opts.systemRole ?? "EMPLOYEE",
    name: opts.name ?? "Fix Batch User",
    allowedModules: opts.modules ?? [],
    isActive: opts.active ?? true,
  });
  createdUserIds.push(u.id);
  await db.update(usersTable).set({ createdAt: new Date("2020-01-01T00:00:00Z"), monthlySalary: opts.salary ?? 0 }).where(eq(usersTable.id, u.id));
  return u;
}

async function otRow(userId: string, date: string, overtimeMin = 90, status: string | null = "PENDING") {
  const [row] = await db
    .insert(attendanceTable)
    .values({
      userId, date, status: "PRESENT",
      checkInAt: new Date(`${date}T04:00:00Z`), checkOutAt: new Date(`${date}T14:00:00Z`),
      overtimeMin, overtimeStatus: status,
    } as any)
    .returning();
  return row;
}

afterAll(async () => {
  for (const m of runMonths) {
    await db.execute(sql`DELETE FROM payslips WHERE month = ${m}`).catch(() => {});
    await db.delete(payrollRunsTable).where(eq(payrollRunsTable.month, m)).catch(() => {});
  }
  if (createdUserIds.length > 0) {
    await db.delete(payslipsTable).where(inArray(payslipsTable.userId, createdUserIds)).catch(() => {});
    await db.delete(usersTable).where(inArray(usersTable.id, createdUserIds)).catch(() => {});
  }
});

// ---------------------------------------------------------------------------------------------
describe("S3: overtime approvers", () => {
  let root: SeededUser;
  let worker: SeededUser;

  beforeAll(async () => {
    root = await createRoot();
    createdUserIds.push(root.id);
    worker = await seedUser({ salary: 30000, name: "OT Worker S3" });
  });

  const approveAs = async (u: SeededUser, rowId: string) =>
    request(app).post(`/api/attendance/overtime/${rowId}/approve`).set(bearer(u.token)).send({});

  it("manager-class roles can approve WITHOUT the attendance module; the access endpoint agrees", async () => {
    for (const role of ["MANAGER", "ADMIN", "HR", "FOUNDER", "DIRECTOR"]) {
      const approver = await seedUser({ systemRole: role, name: `${role} approver` });
      const access = await request(app).get("/api/attendance/overtime/access").set(bearer(approver.token));
      expect(access.status, role).toBe(200);
      expect(access.body, role).toEqual({ canApprove: true });
      const row = await otRow(worker.id, `2025-08-${String(10 + createdUserIds.length % 15).padStart(2, "0")}`);
      const res = await approveAs(approver, row.id);
      expect(res.status, role).toBe(200);
      expect(res.body.approvedBy).toBe(approver.id);
      await db.delete(attendanceTable).where(eq(attendanceTable.id, row.id));
    }
  });

  it("an employee holding the attendance module can approve; a plain employee cannot and the UI gets false", async () => {
    const withModule = await seedUser({ systemRole: "EMPLOYEE", modules: ["attendance"], name: "Module holder" });
    const plain = await seedUser({ systemRole: "EMPLOYEE", name: "Plain employee S3" });
    expect((await request(app).get("/api/attendance/overtime/access").set(bearer(withModule.token))).body).toEqual({ canApprove: true });
    expect((await request(app).get("/api/attendance/overtime/access").set(bearer(plain.token))).body).toEqual({ canApprove: false });
    expect((await request(app).get("/api/attendance/overtime/access").set(bearer(root.token))).body).toEqual({ canApprove: true });

    const row = await otRow(worker.id, "2025-08-04");
    expect((await approveAs(plain, row.id)).status).toBe(403);
    expect((await approveAs(withModule, row.id)).status).toBe(200);
  });

  it("nobody approves their own overtime, whatever their role", async () => {
    const manager = await seedUser({ systemRole: "MANAGER", name: "Self approver" });
    const own = await otRow(manager.id, "2025-08-05");
    expect((await approveAs(manager, own.id)).status).toBe(403);
    expect((await approveAs(root, own.id)).status).toBe(200);
  });

  it("the list shows every row to an approver and only their own rows to everyone else", async () => {
    const manager = await seedUser({ systemRole: "MANAGER", name: "Lister" });
    const plain = await seedUser({ systemRole: "EMPLOYEE", name: "Plain lister" });
    await otRow(worker.id, "2025-09-02");
    await otRow(plain.id, "2025-09-03");
    const asManager = await request(app).get("/api/attendance/overtime").query({ month: "2025-09" }).set(bearer(manager.token));
    expect(new Set(asManager.body.map((r: any) => r.userId))).toEqual(new Set([worker.id, plain.id]));
    const asPlain = await request(app).get("/api/attendance/overtime").query({ month: "2025-09" }).set(bearer(plain.token));
    expect(asPlain.body.every((r: any) => r.userId === plain.id)).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------
describe("S4: legacy overtime becomes APPROVED by migration (idempotent, fixes the first version too)", () => {
  let u: SeededUser;
  let approver: SeededUser;

  beforeAll(async () => {
    u = await seedUser({ salary: 30000, name: "Legacy OT" });
    approver = await seedUser({ systemRole: "MANAGER", name: "Legacy approver" });
  });

  const statusOf = async (id: string) => (await db.select().from(attendanceTable).where(eq(attendanceTable.id, id)))[0];

  it("marks old rows APPROVED with the note, leaves reviewed and newer rows alone, and a second run changes nothing", async () => {
    // The state a database is in after the FIRST version of the migration: legacy rows are PENDING, no approver.
    const legacyNull = await otRow(u.id, "2025-01-10", 120, null);
    const legacyPending = await otRow(u.id, "2025-01-13", 60, "PENDING");
    const [reviewed] = await db
      .insert(attendanceTable)
      .values({
        userId: u.id, date: "2025-01-14", status: "PRESENT", checkInAt: new Date("2025-01-14T04:00:00Z"),
        checkOutAt: new Date("2025-01-14T14:00:00Z"), overtimeMin: 30, overtimeStatus: "REJECTED",
        overtimeApprovedBy: approver.id, overtimeApprovedAt: new Date("2025-01-15T04:00:00Z"), overtimeReviewNote: "no",
      } as any)
      .returning();
    const newer = await otRow(u.id, "2099-01-10", 45, "PENDING");

    // Pretend the new migration has never run, at a moment after the legacy rows and before "newer".
    await db.execute(sql`DELETE FROM app_migrations WHERE name = ${LEGACY_OVERTIME_MIGRATION}`);
    const first = await migrateLegacyOvertime({ now: new Date("2026-12-16T10:00:00Z") });
    expect(first.firstRun).toBe(true);
    expect(first.approvedByMigration).toBeGreaterThanOrEqual(2);

    for (const id of [legacyNull.id, legacyPending.id]) {
      const r = await statusOf(id);
      expect(r.overtimeStatus).toBe("APPROVED");
      expect(r.overtimeApprovedMin).toBe(r.overtimeMin);
      expect(r.overtimeApprovedBy).toBeNull();
      expect(r.overtimeReviewNote).toBe("approved by migration");
      expect(r.overtimeApprovedAt).toBeTruthy();
    }
    expect((await statusOf(reviewed.id)).overtimeStatus).toBe("REJECTED");
    expect((await statusOf(reviewed.id)).overtimeApprovedBy).toBe(approver.id);
    const n = await statusOf(newer.id);
    expect(n.overtimeStatus).toBe("PENDING");
    expect(n.overtimeApprovedBy).toBeNull();

    const snapshot = JSON.stringify(await db.select().from(attendanceTable).where(inArray(attendanceTable.id, [legacyNull.id, legacyPending.id, reviewed.id, newer.id])));
    const second = await migrateLegacyOvertime({ now: new Date("2030-01-01T00:00:00Z") });
    expect(second.firstRun).toBe(false);
    expect(second.approvedByMigration).toBe(0);
    expect(second.marker).toBe(first.marker);
    expect(JSON.stringify(await db.select().from(attendanceTable).where(inArray(attendanceTable.id, [legacyNull.id, legacyPending.id, reviewed.id, newer.id])))).toBe(snapshot);

    // Overtime recorded after the marker is not swept up on a later boot, and ensurePayrollSchema is re-runnable.
    const fresh = await otRow(u.id, "2099-02-10", 45, "PENDING");
    await ensurePayrollSchema();
    expect((await statusOf(fresh.id)).overtimeStatus).toBe("PENDING");
  });

  it("legacy overtime pays in payroll after the migration (past months keep their overtime pay)", async () => {
    // 2025-01: legacy rows above are APPROVED: 120 + 60 min = 3 h.
    const root = await getTestAdmin();
    const res = await request(app).get("/api/payroll/summary").query({ month: "2025-01" }).set(bearer(root.token));
    const row = res.body.employees.find((e: any) => e.userId === u.id);
    expect(row.overtimeHours).toBe(3);
    expect(row.overtimePay).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("S5, M7, M9, M10: finalizing a month", () => {
  const MONTH = "2024-09"; // Sep 2024: Sep 1 is a Sunday, 21 Mon-Fri working days
  const DAYS = Array.from({ length: 30 }, (_, i) => `2024-09-${String(i + 1).padStart(2, "0")}`).filter((d) => {
    const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
    return dow >= 1 && dow <= 5;
  });
  let root: SeededUser;
  let gone: SeededUser;
  let ghost: SeededUser;
  let active: SeededUser;

  beforeAll(async () => {
    root = await createRoot();
    createdUserIds.push(root.id);
    runMonths.push(MONTH);
    gone = await seedUser({ salary: 40000, name: "Left After Month" });
    ghost = await seedUser({ salary: 40000, name: "Never Worked" });
    active = await seedUser({ salary: 40000, name: "Still Active" });
    for (const d of DAYS) {
      await db.insert(attendanceTable).values({ userId: gone.id, date: d, status: "PRESENT", checkInAt: new Date(`${d}T04:00:00Z`) } as any);
      await db.insert(attendanceTable).values({ userId: active.id, date: d, status: "PRESENT", checkInAt: new Date(`${d}T04:00:00Z`) } as any);
    }
    // Deactivated after the month ended, before payroll was finalized.
    await db.update(usersTable).set({ isActive: false }).where(eq(usersTable.id, gone.id));
    await db.update(usersTable).set({ isActive: false }).where(eq(usersTable.id, ghost.id));
  });

  it("the live month and the finalized payslips include the employee who worked in it but is inactive now", async () => {
    const live = await request(app).get("/api/payroll/summary").query({ month: MONTH }).set(bearer(root.token));
    const ids = live.body.employees.map((e: any) => e.userId);
    expect(ids).toContain(gone.id);
    expect(ids).toContain(active.id);
    expect(ids).not.toContain(ghost.id); // inactive with no check-in or leave in the month: not part of it

    const goneRow = live.body.employees.find((e: any) => e.userId === gone.id);
    expect(goneRow.absentDays).toBe(0);
    expect(goneRow.net).toBe(40000);
  });

  it("M7: an approval racing the finalize is either in the snapshot or refused, never lost", async () => {
    const [row] = await db
      .update(attendanceTable)
      .set({ overtimeMin: 120, overtimeStatus: "PENDING" })
      .where(sql`${attendanceTable.userId} = ${active.id} AND ${attendanceTable.date} = ${DAYS[3]}`)
      .returning();
    const [approveRes, finalizeRes] = await Promise.all([
      request(app).post(`/api/attendance/overtime/${row.id}/approve`).set(bearer(root.token)).send({}),
      request(app).post(`/api/payroll/runs/${MONTH}/finalize`).set(bearer(root.token)),
    ]);
    expect(finalizeRes.status).toBe(200);
    expect([200, 409]).toContain(approveRes.status);
    const [slip] = await db.select().from(payslipsTable).where(eq(payslipsTable.userId, active.id));
    // 40000 / (21 x 8) hourly; 2 h approved at 1.5x = 714.29. If the approval was accepted it MUST be paid in the snapshot.
    if (approveRes.status === 200) expect(slip.overtimePay).toBeGreaterThan(0);
    else expect(slip.overtimePay).toBe(0);

    const goneSlip = await db.select().from(payslipsTable).where(eq(payslipsTable.userId, gone.id));
    expect(goneSlip).toHaveLength(1);
    expect(goneSlip[0].net).toBe(40000);
    const ghostSlip = await db.select().from(payslipsTable).where(eq(payslipsTable.userId, ghost.id));
    expect(ghostSlip).toHaveLength(0);
  });

  it("M9: the payslip shows the exact overtime hourly rate, not the rounded one", async () => {
    // 40000 / (21 x 8) = 238.095238...: the rounded 238.10 x 1.5 x 2 would not give the payslip's pay.
    const html = await request(app).get(`/api/payroll/${active.id}/payslip-pdf`).query({ month: MONTH }).set(bearer(root.token));
    expect(html.status).toBe(200);
    expect(html.text).toContain("238.095");
  });

  it("M10: a month with nobody to pay cannot be finalized (and leaves no run behind)", async () => {
    const res = await request(app).post("/api/payroll/runs/2000-01/finalize").set(bearer(root.token));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe("NO_PAYROLL_ROWS");
    const runs = await db.select().from(payrollRunsTable).where(eq(payrollRunsTable.month, "2000-01"));
    expect(runs).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------------------------
describe("finance fixes: M1, M2, M4, M6, M5, M8 and billed vs collected", () => {
  let token: string;
  let originalCompany: Record<string, string> = {};
  let karnatakaClient: string;
  const api = {
    get: (url: string) => request(app).get(url).set(bearer(token)),
    post: (url: string, body: any = {}) => request(app).post(url).set(bearer(token)).send(body),
    put: (url: string, body: any = {}) => request(app).put(url).set(bearer(token)).send(body),
    patch: (url: string, body: any = {}) => request(app).patch(url).set(bearer(token)).send(body),
  };
  const line = { description: "Fix batch", qty: 1, unitPrice: 1000, taxPercent: 18 };

  beforeAll(async () => {
    token = (await getTestAdmin()).token;
    originalCompany = (await api.get("/api/settings/company")).body;
    const [c] = await db.insert(clientsTable).values({ companyName: `Fix Batch ${crypto.randomUUID().slice(0, 6)}`, state: "Karnataka", status: "ACTIVE" } as any).returning({ id: clientsTable.id });
    karnatakaClient = c.id;
    createdClientIds.push(c.id);
  });

  afterAll(async () => {
    await api.put("/api/settings/company", originalCompany);
  });

  it("M1: with no company state the invoice response carries a warning (and a known state does not)", async () => {
    await api.put("/api/settings/company", { state: "", stateCode: "", gstin: "" });
    const unset = await api.post("/api/invoices", { clientId: karnatakaClient, invoiceDate: "2038-05-10", lineItems: [line] });
    expect(unset.status).toBe(201);
    expect(unset.body.warnings.map((w: any) => w.code)).toContain("COMPANY_STATE_NOT_SET");
    expect(unset.body.gstType).toBe("CGST_SGST");

    await api.put("/api/settings/company", { state: "Maharashtra", stateCode: "27" });
    const known = await api.post("/api/invoices", { clientId: karnatakaClient, invoiceDate: "2038-05-11", lineItems: [line] });
    expect(known.body.warnings).toEqual([]);
    expect(known.body.gstType).toBe("IGST");
  });

  it("M2: a typed number must be in the standard format, unused, and never moves the sequence ahead", async () => {
    await api.put("/api/settings/company", { state: "Maharashtra", stateCode: "27" });
    const date = "2039-05-10"; // a financial year nothing else uses
    const make = (body: Record<string, any> = {}) => api.post("/api/invoices", { clientId: karnatakaClient, invoiceDate: date, lineItems: [line], ...body });

    expect((await make({ number: "ABC" })).status).toBe(400);
    expect((await make({ number: "5" })).status).toBe(400); // not the canonical 0005
    const ahead = await make({ number: "9999" });
    expect(ahead.status).toBe(201);
    expect(ahead.body.number).toBe("9999");
    expect((await make({ number: "9999" })).status).toBe(409);

    const auto1 = await make();
    expect(auto1.body.number).toBe("0001"); // 9999 did not push the counter
    const typedNext = await make({ number: "0002" }); // exactly the next number: allowed, moves the counter
    expect(typedNext.body.number).toBe("0002");
    const auto2 = await make();
    expect(auto2.body.number).toBe("0003");
  });

  it("M4: GST periods include invoices whose stored date has a time part on the last day", async () => {
    await api.put("/api/settings/company", { state: "Maharashtra", stateCode: "27" });
    const inv = await api.post("/api/invoices", { clientId: karnatakaClient, status: "SENT", invoiceDate: "2041-03-31", lineItems: [line] });
    expect(inv.status).toBe(201);
    await db.execute(sql`UPDATE invoices SET invoice_date = '2041-03-31T00:00:00.000Z' WHERE id = ${inv.body.id}`);
    const res = await api.get("/api/gst/summary?period=2041-03");
    expect(res.status).toBe(200);
    expect(res.body.output.count).toBe(1);
    expect(res.body.output.igst).toBe(180);
    const quarter = await api.get("/api/gst/summary?period=2040-Q4");
    expect(quarter.body.output.count).toBe(1);
  });

  it("M8: a purchase order that is already received cannot be received again", async () => {
    const po = await api.post("/api/purchase-orders", { orderDate: "2042-06-05", vendorGstin: "29BBBBB1111B1Z5", lineItems: [line] });
    expect(po.status).toBe(201);
    expect((await api.patch(`/api/purchase-orders/${po.body.id}`, { status: "ORDERED" })).status).toBe(200);
    expect((await api.patch(`/api/purchase-orders/${po.body.id}/receipt`, { receiptDate: "2042-06-15", itcEligible: true })).status).toBe(200);
    const again = await api.patch(`/api/purchase-orders/${po.body.id}/receipt`, { receiptDate: "2042-09-15", itcEligible: false });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe("ALREADY_RECEIVED");
    const itc = await api.get("/api/gst/summary?period=2042-06");
    expect(itc.body.itc.count).toBe(1);
  });

  it("billed and collected are two different numbers", async () => {
    await api.put("/api/settings/company", { state: "Maharashtra", stateCode: "27" });
    const before = (await api.get("/api/invoices/financial-summary")).body;
    const inv = await api.post("/api/invoices", { clientId: karnatakaClient, status: "SENT", invoiceDate: "2043-05-10", lineItems: [line] });
    expect(inv.body.total).toBe(1180);
    const pay = await api.post(`/api/invoices/${inv.body.id}/payments`, { amount: 500 });
    expect(pay.status).toBe(201);
    const after = (await api.get("/api/invoices/financial-summary")).body;
    expect(Math.round((after.totalBilled - before.totalBilled) * 100)).toBe(118000);
    expect(Math.round((after.totalCollected - before.totalCollected) * 100)).toBe(50000);
    expect(after.totalRevenue).toBe(after.totalCollected);
    // an invoice with a payment cannot be cancelled: the API says so (the UI shows "Reverse the payments first")
    const cancel = await api.post(`/api/invoices/${inv.body.id}/cancel`, { reason: "should be refused" });
    expect(cancel.status).toBe(409);
    expect(cancel.body.code).toBe("HAS_PAYMENTS");
  });

  it("M6: the float to numeric cast keeps the number users saw (1234567.9 stays 1234567.90)", async () => {
    await db.execute(sql`DROP TABLE IF EXISTS fix_cast_scratch`);
    await db.execute(sql`CREATE TABLE fix_cast_scratch (id serial primary key, amount real)`);
    await db.execute(sql`INSERT INTO fix_cast_scratch (amount) VALUES (1234567.9), (1180.12), (30000.55)`);
    expect(await convertFloatColumnToNumeric("fix_cast_scratch", "amount")).toBe(true);
    const rows = await db.execute(sql`SELECT amount::text AS a FROM fix_cast_scratch ORDER BY id`);
    expect((rows.rows as any[]).map((r) => r.a)).toEqual(["1234567.90", "1180.12", "30000.55"]);
    await db.execute(sql`DROP TABLE fix_cast_scratch`);
  });

  it("M5: changing a foreign key's delete action is one atomic statement and re-runnable", async () => {
    await db.execute(sql`DROP TABLE IF EXISTS fix_fk_child`);
    await db.execute(sql`DROP TABLE IF EXISTS fix_fk_parent`);
    await db.execute(sql`CREATE TABLE fix_fk_parent (id text primary key)`);
    await db.execute(sql`CREATE TABLE fix_fk_child (id text primary key, parent_id text, CONSTRAINT fix_fk_child_parent_fk FOREIGN KEY (parent_id) REFERENCES fix_fk_parent(id) ON DELETE CASCADE)`);
    expect(await ensureForeignKeyAction("fix_fk_child", "parent_id", "fix_fk_parent", "RESTRICT")).toBe(true);
    expect(await ensureForeignKeyAction("fix_fk_child", "parent_id", "fix_fk_parent", "RESTRICT")).toBe(false);
    const res = await db.execute(sql`SELECT confdeltype FROM pg_constraint WHERE conname = 'fix_fk_child_parent_fk'`);
    expect((res.rows as any[]).map((r) => r.confdeltype)).toEqual(["r"]);
    await db.execute(sql`DROP TABLE fix_fk_child`);
    await db.execute(sql`DROP TABLE fix_fk_parent`);
  });
});
