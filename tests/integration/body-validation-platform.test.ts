// Request bodies of settings, attachments, delivery truth, daily ops, AI and crash reports are checked against
// openapi.yaml: a wrong type answers 400 and writes nothing, and what the web app sends is stored as sent.
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { eq, inArray, like } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  agencySettingsTable,
  aiActionBatchesTable,
  aiActionBatchItemsTable,
  aiSettingsTable,
  aiWorkflowRulesTable,
  auditLogsTable,
  clientsTable,
  dailyOpsRecipientsTable,
  dailyOpsReportsTable,
  dailyOpsSettingsTable,
  fileAttachmentsTable,
  monthlyDeliverySnapshotsTable,
  permissionsTable,
  tasksTable,
  userPermissionOverridesTable,
  usersTable,
  workflowOutboxTable,
} from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createRoot, createUser, type SeededUser } from "../security/helpers";

type Method = "POST" | "PUT" | "PATCH";

const ID = crypto.randomUUID();
const MONTH = "2031-05";
const DAY = "2031-05-14";

const outsideCall = vi.fn(async () => { throw new Error("no outside calls in this test"); });

let root: SeededUser;
/** Holds none of the permissions these routes ask for: the two that every employee has are taken away. */
let nobody: SeededUser;
let clientId = "";
const batchIds: string[] = [];
const addedPermissionIds: string[] = [];

/** The three settings rows as they were before this file, so they can be put back. */
const settingsRows = [
  { table: agencySettingsTable, before: undefined as Record<string, unknown> | undefined },
  { table: dailyOpsSettingsTable, before: undefined as Record<string, unknown> | undefined },
  { table: aiSettingsTable, before: undefined as Record<string, unknown> | undefined },
];
async function settingsNow(): Promise<Array<Record<string, unknown> | undefined>> {
  const rows = [];
  for (const { table } of settingsRows) rows.push((await db.select().from(table).where(eq(table.id, "default")))[0]);
  return rows;
}

function send(method: Method, address: string, body: object, token?: string) {
  const req = request(app)[method.toLowerCase() as Lowercase<Method>](`/api${address}`);
  return (token ? req.set(bearer(token)) : req).send(body);
}

async function sendOk(method: Method, address: string, body: object, status = 200) {
  const res = await send(method, address, body, root.token);
  expect(res.status, `${method} ${address}: ${res.text}`).toBe(status);
  return res.body;
}

beforeAll(async () => {
  vi.stubGlobal("fetch", outsideCall);
  // With these keys unset the delivery of a report cannot call out either.
  for (const key of ["TELEGRAM_BOT_TOKEN", "WHATSAPP_ACCESS_TOKEN", "OPENAI_API_KEY", "OPENROUTER_API_KEY"]) vi.stubEnv(key, "");
  root = await createRoot();
  nobody = await createUser({ systemRole: "EDITOR", role: "EDITOR", allowedModules: [], name: "Body Check Nobody" });
  for (const code of ["attachments.upload", "tasks.create"]) {
    const [module, action] = code.split(".");
    const [added] = await db.insert(permissionsTable).values({ code, name: code, module, action })
      .onConflictDoNothing({ target: permissionsTable.code }).returning({ id: permissionsTable.id });
    if (added) addedPermissionIds.push(added.id);
    const [permission] = await db.select({ id: permissionsTable.id }).from(permissionsTable).where(eq(permissionsTable.code, code));
    await db.insert(userPermissionOverridesTable).values({ userId: nobody.id, permissionId: permission.id, effect: "DENY" });
  }
  const [client] = await db.insert(clientsTable).values({ companyName: `Body check ${ID}`, status: "ACTIVE" }).returning();
  clientId = client.id;
  const before = await settingsNow();
  settingsRows.forEach((entry, i) => { entry.before = before[i]; });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const { table, before } of settingsRows) {
    await db.delete(table).where(eq(table.id, "default"));
    if (before) await db.insert(table).values(before);
  }
  await db.delete(monthlyDeliverySnapshotsTable).where(eq(monthlyDeliverySnapshotsTable.generatedBy, root.id));
  await db.delete(dailyOpsReportsTable).where(eq(dailyOpsReportsTable.generatedBy, root.id));
  await db.delete(dailyOpsRecipientsTable).where(eq(dailyOpsRecipientsTable.createdBy, root.id));
  await db.delete(aiWorkflowRulesTable).where(eq(aiWorkflowRulesTable.createdBy, root.id));
  await db.delete(fileAttachmentsTable).where(eq(fileAttachmentsTable.uploadedBy, root.id));
  for (const id of batchIds) await db.delete(workflowOutboxTable).where(like(workflowOutboxTable.idempotencyKey, `outbox-exec-${id}%`));
  if (batchIds.length) await db.delete(aiActionBatchesTable).where(inArray(aiActionBatchesTable.id, batchIds));
  await db.delete(tasksTable).where(eq(tasksTable.createdBy, root.id));
  await db.delete(clientsTable).where(eq(clientsTable.id, clientId));
  await db.delete(auditLogsTable).where(eq(auditLogsTable.adminUserId, root.id));
  await db.delete(usersTable).where(inArray(usersTable.id, [root.id, nobody.id])); // the overrides go with them
  if (addedPermissionIds.length) await db.delete(permissionsTable).where(inArray(permissionsTable.id, addedPermissionIds));
});

/** One body of the wrong type for each operation, and the field the answer must name. */
const WRONG: Array<[method: Method, address: string, body: object, field: string, message?: string]> = [
  ["PATCH", "/settings", { taxPercent: "18" }, "taxPercent"],
  ["PUT", "/settings/company", { legalName: { name: "Acme" } }, "legalName"],
  ["POST", "/attachments", { entityType: "task", entityId: ID, url: "https://example.com/a.png" }, "filename", "filename is required"],
  ["POST", "/delivery-truth/snapshots", { month: 203105 }, "month"],
  ["POST", "/daily-ops/reports/generate", { reportingDate: DAY, deliverNow: "yes" }, "deliverNow"],
  ["PATCH", "/daily-ops/settings", { schedulerEnabled: "off" }, "schedulerEnabled"],
  ["POST", "/daily-ops/recipients", { name: ["Asha"], telegramChatId: "123456" }, "name"],
  ["PATCH", `/daily-ops/recipients/${ID}`, { isActive: 1 }, "isActive"],
  ["POST", "/daily-ops/test-telegram", { chatId: 123456 }, "chatId", "Valid Telegram chatId is required"],
  ["POST", "/ai/fill-form", { prompt: "A reel", context: ["task"] }, "context"],
  ["POST", "/ai/generate", { prompt: { text: "A reel" } }, "prompt"],
  ["POST", "/ai/generate-template", { prompt: "Acme" }, "type", "type is required"],
  ["POST", "/ai/generate-clause", { prompt: "Late fees", existingContent: 5 }, "existingContent"],
  ["POST", "/ai/generate-calendar", { clientId: ID, reelCount: "8" }, "reelCount"],
  ["PATCH", "/ai-ops/settings", { killSwitchEnabled: "true" }, "killSwitchEnabled"],
  ["POST", "/ai-ops/chat", { message: 5 }, "message"],
  ["POST", `/ai-ops/batches/${ID}/approve`, { itemOverrides: "all" }, "itemOverrides"],
  ["POST", `/ai-ops/batches/${ID}/reject`, { reason: 5 }, "reason"],
  ["POST", `/ai-ops/batches/${ID}/rollback`, { reason: ["x"] }, "reason"],
  ["POST", "/ai-ops/rules", { name: "Late", conditionText: 5, actionText: "Tell the manager" }, "conditionText"],
  ["PATCH", `/ai-ops/rules/${ID}`, { isActive: "true" }, "isActive"],
];

describe("a body of the wrong type", () => {
  it.each(WRONG)("%s %s answers 400 and names the field", async (method, address, body, field, message) => {
    const res = await send(method, address, body, root.token);
    expect(res.status, res.text).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", field, details: [{ in: "body", path: field }] });
    if (message) expect(res.body.error.message).toBe(message);
    else expect(res.body.error.message).toContain(`${field}: `);
    // The AI limiter counts bad requests too: it runs before the check.
    if (address.startsWith("/ai/")) expect(res.headers["ratelimit-limit"]).toBeDefined();
  });

  it("changes nothing in the three settings rows", async () => {
    expect(await settingsNow()).toEqual(settingsRows.map(({ before }) => before));
  });

  it.each(WRONG)("%s %s still answers 403 to a user without the permission", async (method, address, body) => {
    const res = await send(method, address, body, nobody.token);
    expect(res.status, res.text).toBe(403);
    expect(res.body.error.code).not.toBe("VALIDATION_ERROR");
  });

  it.each(WRONG)("%s %s still answers 401 without a login", async (method, address, body) => {
    expect((await send(method, address, body)).status).toBe(401);
  });

  it("filling a form still needs the permission of that form, for a good body", async () => {
    const employee = await createUser({ systemRole: "EDITOR", role: "EDITOR", allowedModules: [], name: "Body Check Employee" });
    const res = await send("POST", "/ai/fill-form", { prompt: "An invoice for Acme", context: "invoice" }, employee.token);
    await db.delete(usersTable).where(eq(usersTable.id, employee.id));
    expect([res.status, res.body.error.message]).toEqual([403, "Forbidden: Missing required permission invoices.create"]);
  });
});

describe("crash reports", () => {
  // The body lib/report-client-error.ts sends, with everything and with nothing but the id.
  it.each([
    { errorId: "ERR-BODY01", name: "TypeError", message: "x is not a function", stack: "at App", componentStack: "in App", path: "/dashboard" },
    { errorId: "ERR-BODY01", path: "/" },
  ])("are taken without a login: %o", async (body) => {
    const res = await send("POST", "/client-errors", body);
    expect([res.status, res.text]).toEqual([204, ""]);
  });

  it("without an id answer 400", async () => {
    const res = await send("POST", "/client-errors", { message: "x is not a function" });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR", field: "errorId", message: "errorId must look like ERR-ABC123" });
  });
});

describe("what the web app sends is stored as sent: settings", () => {
  const form = {
    agencyName: "Acme Agency", email: "asha@example.com", phone: "9876543210", address: "1 Hill Road", website: "https://example.com", primaryColor: "#112233",
    currency: "INR", taxLabel: "GST", taxPercent: 12.5, workDayStart: "10:00", workDayEnd: "19:00", gracePeriodMin: 15, halfDayCutoffTime: "13:00",
    absentCutoffTime: "11:30", workingDays: "1,2,3,4,5,6",
  };

  it("agency settings, with every field and with the optional ones cleared", async () => {
    await sendOk("PATCH", "/settings", form);
    expect((await settingsNow())[0]).toMatchObject(form);

    // The form leaves out an empty tax percent or grace period: they stay as they are.
    const { taxPercent: _tax, gracePeriodMin: _grace, ...rest } = form;
    await sendOk("PATCH", "/settings", { ...rest, email: "", phone: "", address: "", website: "" });
    expect((await settingsNow())[0]).toMatchObject({ ...form, email: null, phone: null, address: null, website: null });

    // Null clears a field too.
    await sendOk("PATCH", "/settings", { ...form, logoUrl: "https://example.com/logo.png" });
    const cleared = { email: null, phone: null, address: null, website: null, logoUrl: null };
    await sendOk("PATCH", "/settings", cleared);
    expect((await settingsNow())[0]).toMatchObject({ ...form, ...cleared });
  });

  it("the Telegram poller's offset and the time of the change cannot be sent", async () => {
    await db.update(agencySettingsTable).set({ telegramUpdateOffset: 41 }).where(eq(agencySettingsTable.id, "default"));
    const start = Date.now();
    await sendOk("PATCH", "/settings", { agencyName: "Acme Two", telegramUpdateOffset: 999, updatedAt: "2001-01-01T00:00:00.000Z" });
    const [row] = await settingsNow();
    expect(row).toMatchObject({ agencyName: "Acme Two", telegramUpdateOffset: 41 });
    expect((row?.updatedAt as Date).getTime()).toBeGreaterThanOrEqual(start - 1000);
  });

  it("company details, with every field and with all of them empty", async () => {
    const company = {
      legalName: "Acme Private Limited", address: "1 Hill Road", city: "Mumbai", state: "Maharashtra", stateCode: "27", pincode: "400001",
      gstin: "27ABCDE1234F1Z5", pan: "ABCDE1234F", email: "accounts@example.com", phone: "9876543210", website: "https://example.com",
      logoUrl: "https://example.com/logo.png", bankName: "Example Bank", bankAccountName: "Acme", bankAccountNumber: "123456789012",
      ifsc: "ABCD0123456", upiId: "acme@example",
    };
    expect(await sendOk("PUT", "/settings/company", company)).toEqual(company);
    const { city, state, stateCode, pincode, pan, ifsc, ...sameName } = company;
    expect((await settingsNow())[0]).toMatchObject({
      ...sameName, companyCity: city, companyState: state, companyStateCode: stateCode, companyPincode: pincode, businessPan: pan, bankIfsc: ifsc,
    });

    const empty = Object.fromEntries(Object.keys(company).map((key) => [key, ""]));
    expect(await sendOk("PUT", "/settings/company", empty)).toEqual(empty);
    expect((await settingsNow())[0]).toMatchObject({ legalName: null, gstin: null, bankAccountNumber: null, businessPan: null });
  });
});

describe("what the web app sends is stored as sent: files, snapshots and daily ops", () => {
  it("an attachment by address", async () => {
    const [task] = await db.insert(tasksTable).values({ title: "Body check", createdBy: root.id }).returning();
    const body = { entityType: "task", entityId: task.id, filename: "logo.png", url: "https://example.com/logo.png" };
    const { id } = await sendOk("POST", "/attachments", body, 201);
    const [row] = await db.select().from(fileAttachmentsTable).where(eq(fileAttachmentsTable.id, id));
    expect(row).toMatchObject({ ...body, uploadedBy: root.id });
  });

  it.each(["one client", "the whole agency"])("a delivery snapshot of %s", async (what) => {
    const expected = { month: MONTH, clientId: what === "one client" ? clientId : null };
    const { id } = await sendOk("POST", "/delivery-truth/snapshots", what === "one client" ? { month: MONTH, clientId } : { month: MONTH }, 201);
    const [row] = await db.select().from(monthlyDeliverySnapshotsTable).where(eq(monthlyDeliverySnapshotsTable.id, id));
    expect(row).toMatchObject({ ...expected, generatedBy: root.id });
  });

  it("a daily report: a plain one for today, and a correction that is sent at once", async () => {
    // Nobody is on the list of recipients yet, so sending the report calls nobody.
    expect(await db.select().from(dailyOpsRecipientsTable).where(eq(dailyOpsRecipientsTable.isActive, true))).toEqual([]);

    const plain = await sendOk("POST", "/daily-ops/reports/generate", { reportingDate: "", deliverNow: false }, 201);
    expect(plain).toMatchObject({ report: { triggerType: "MANUAL", correctionReason: null, generatedBy: root.id }, deliveryResult: null });

    const { report, deliveryResult } = await sendOk(
      "POST", "/daily-ops/reports/generate", { reportingDate: DAY, deliverNow: true, correctionReason: "Late entry" }, 201,
    );
    expect(deliveryResult).toEqual({ sent: 0, failed: 0, skipped: 1 });
    const [row] = await db.select().from(dailyOpsReportsTable).where(eq(dailyOpsReportsTable.id, report.id));
    expect(row).toMatchObject({ reportingDate: DAY, triggerType: "CORRECTION", correctionReason: "Late entry", generatedBy: root.id });
  });

  it("the daily ops settings, one switch at a time and all together", async () => {
    for (const key of ["schedulerEnabled", "telegramEnabled", "whatsappEnabled", "aiSummaryEnabled"]) {
      for (const value of [true, false]) {
        await sendOk("PATCH", "/daily-ops/settings", { [key]: value });
        expect((await settingsNow())[1]).toMatchObject({ [key]: value });
      }
    }
    const all = {
      timezone: "Asia/Dubai", cutoffTime: "18:30", schedulerEnabled: false, whatsappEnabled: true, telegramEnabled: false,
      sendIndividualToEmployees: true, aiSummaryEnabled: false, whatsappTemplateName: "daily", whatsappTemplateLang: "hi",
    };
    await sendOk("PATCH", "/daily-ops/settings", all);
    expect((await settingsNow())[1]).toMatchObject(all);
  });

  it("a recipient: added with every field or only a chat, then changed and cleared", async () => {
    const stored = async (id: string) => (await db.select().from(dailyOpsRecipientsTable).where(eq(dailyOpsRecipientsTable.id, id)))[0];

    // The form always sends both address fields, the unused one as "".
    const chatOnly = { name: "Asha", roleLabel: "MANAGER", channel: "TELEGRAM", telegramChatId: "123456", whatsappPhone: "" };
    const first = await sendOk("POST", "/daily-ops/recipients", chatOnly, 201);
    expect(await stored(first.id)).toMatchObject({ ...chatOnly, whatsappPhone: null, receiveConsolidated: true, receiveEmployeeReports: true, isActive: true });

    const full = {
      name: "Ravi", roleLabel: "OWNER", channel: "BOTH", telegramChatId: "-1001234567", whatsappPhone: "+919876543210",
      receiveConsolidated: false, receiveEmployeeReports: false, userId: root.id,
    };
    const second = await sendOk("POST", "/daily-ops/recipients", full, 201);
    expect(await stored(second.id)).toMatchObject(full);

    const change = { isActive: false, receiveConsolidated: true, receiveEmployeeReports: true, channel: "WHATSAPP", telegramChatId: "654321", whatsappPhone: "+14155550100" };
    await sendOk("PATCH", `/daily-ops/recipients/${second.id}`, change);
    expect(await stored(second.id)).toMatchObject({ ...change, name: "Ravi" });
    await sendOk("PATCH", `/daily-ops/recipients/${second.id}`, { telegramChatId: null, whatsappPhone: "" });
    expect(await stored(second.id)).toMatchObject({ telegramChatId: null, whatsappPhone: null, channel: "WHATSAPP", isActive: false });
  });
});

describe("what the web app sends is stored as sent: AI command centre", () => {
  async function newBatch(titles: string[]) {
    const [batch] = await db.insert(aiActionBatchesTable).values({ batchCode: "BODY", title: "Body check" }).returning();
    batchIds.push(batch.id);
    const items = titles.length
      ? await db.insert(aiActionBatchItemsTable).values(titles.map((title) => ({ batchId: batch.id, title }))).returning()
      : [];
    return { id: batch.id, items };
  }
  const batchRow = async (id: string) => (await db.select().from(aiActionBatchesTable).where(eq(aiActionBatchesTable.id, id)))[0];

  it("approving a batch with every kind of override, then rolling it back", async () => {
    const { id, items: [given, open, left] } = await newBatch(["Edit the reel", "Design the poster", "Not needed"]);
    const { createdTaskIds } = await sendOk("POST", `/ai-ops/batches/${id}/approve`, {
      itemOverrides: [
        { itemId: given.id, assigneeId: root.id, status: "APPROVED" },
        { itemId: open.id, assigneeId: null },
        { itemId: left.id, status: "REJECTED" },
      ],
    });
    expect(createdTaskIds).toHaveLength(2);
    const rows = await db.select().from(aiActionBatchItemsTable).where(eq(aiActionBatchItemsTable.batchId, id));
    const item = (itemId: string) => rows.find((row) => row.id === itemId);
    expect(item(given.id)).toMatchObject({ status: "EXECUTED", approvedAssigneeId: root.id });
    expect(item(open.id)).toMatchObject({ status: "EXECUTED", approvedAssigneeId: null });
    expect(item(left.id)).toMatchObject({ status: "REJECTED", createdTaskId: null });

    await sendOk("POST", `/ai-ops/batches/${id}/rollback`, { reason: "Rolled back by manager" });
    expect(await batchRow(id)).toMatchObject({ status: "ROLLED_BACK", rejectedReason: "Rolled back by manager" });
  });

  it.each([[{}], [{ itemOverrides: [] }]])("approving a batch without overrides: %o", async (body) => {
    const { id } = await newBatch(["Edit the reel"]);
    await sendOk("POST", `/ai-ops/batches/${id}/approve`, body);
    expect((await batchRow(id)).status).toBe("EXECUTED");
  });

  it("rejecting a batch, with a reason and without a body", async () => {
    const { id } = await newBatch([]);
    await sendOk("POST", `/ai-ops/batches/${id}/reject`, { reason: "Not this week" });
    expect(await batchRow(id)).toMatchObject({ status: "REJECTED", rejectedReason: "Not this week" });

    const { id: second } = await newBatch([]);
    const res = await request(app).post(`/api/ai-ops/batches/${second}/reject`).set(bearer(root.token));
    expect(res.status, res.text).toBe(200);
    expect(await batchRow(second)).toMatchObject({ status: "REJECTED", rejectedReason: "Rejected by manager" });
  });

  it("a rule, added and switched", async () => {
    const rule = { name: "Late posts", triggerEvent: "DAILY_CUTOFF", conditionText: "Post is late", actionText: "Tell the manager" };
    const { id } = await sendOk("POST", "/ai-ops/rules", rule, 201);
    const stored = async () => (await db.select().from(aiWorkflowRulesTable).where(eq(aiWorkflowRulesTable.id, id)))[0];
    expect(await stored()).toMatchObject({ ...rule, isActive: true, createdBy: root.id });
    for (const isActive of [false, true]) {
      await sendOk("PATCH", `/ai-ops/rules/${id}`, { isActive });
      expect((await stored()).isActive).toBe(isActive);
    }
  });

  it("the AI settings, one switch at a time and all together", async () => {
    for (const body of [{ killSwitchEnabled: true }, { killSwitchEnabled: false }, { shadowModeEnabled: true }, { shadowModeEnabled: false }]) {
      await sendOk("PATCH", "/ai-ops/settings", body);
      expect((await settingsNow())[2]).toMatchObject(body);
    }
    const all = {
      killSwitchEnabled: false, shadowModeEnabled: false, activeModel: "model-a", fastModel: "model-b",
      weightStyle: 20, weightWorkload: 20, weightQuality: 20, weightReliability: 20, weightFamiliarity: 20,
    };
    await sendOk("PATCH", "/ai-ops/settings", all);
    expect((await settingsNow())[2]).toMatchObject(all);
  });
});

describe("a request without a body", () => {
  const sendNothing = (method: Method, address: string) =>
    request(app)[method.toLowerCase() as Lowercase<Method>](`/api${address}`).set(bearer(root.token));

  it("to the agency settings answers 200 and changes only the time of the change", async () => {
    await sendOk("PATCH", "/settings", { agencyName: "Acme Three" });
    const [before] = await settingsNow();
    const res = await sendNothing("PATCH", "/settings");
    expect(res.status, res.text).toBe(200);
    const [after] = await settingsNow();
    expect(after).toEqual({ ...before, updatedAt: expect.any(Date) });
    expect(res.body).toMatchObject({ agencyName: "Acme Three", updatedAt: (after?.updatedAt as Date).toISOString() });
  });

  it.each(WRONG)("%s %s never answers with a server error", async (method, address) => {
    const res = await sendNothing(method, address);
    expect(res.status, res.text).toBeLessThan(500);
  });
});

it("nothing here called an outside service", () => {
  expect(outsideCall).not.toHaveBeenCalled();
});
