import { describe, it, expect } from "vitest";
import { isProjectOverdue, validateProjectDates, projectProgress } from "../../artifacts/agency-os/src/components/projects/project-logic";
import { summarizeQuotas, postMonth, postKind } from "../../artifacts/agency-os/src/components/clients/deliverable-quotas";
import { callBucket, leadFormToPayload, leadToForm, EMPTY_LEAD_FORM, validateLeadValue } from "../../artifacts/agency-os/src/components/sales/lead-logic";
import { toggleModule, hasSelectedModule, moduleLabel, grantableModules } from "../../artifacts/agency-os/src/lib/module-registry";
import { serverMessage } from "../../artifacts/agency-os/src/lib/server-error";

describe("project logic", () => {
  it("a project due today is not overdue, due yesterday is", () => {
    expect(isProjectOverdue({ dueDate: "2026-12-16T00:00:00.000Z", status: "IN_PROGRESS" }, "2026-12-16")).toBe(false);
    expect(isProjectOverdue({ dueDate: "2026-12-15", status: "IN_PROGRESS" }, "2026-12-16")).toBe(true);
  });
  it("finished or undated projects are never overdue", () => {
    expect(isProjectOverdue({ dueDate: "2026-01-01", status: "COMPLETED" }, "2026-12-16")).toBe(false);
    expect(isProjectOverdue({ dueDate: "2026-01-01", status: "CANCELLED" }, "2026-12-16")).toBe(false);
    expect(isProjectOverdue({ status: "IN_PROGRESS" }, "2026-12-16")).toBe(false);
  });
  it("rejects a due date before the start date", () => {
    expect(validateProjectDates("2026-12-10", "2026-12-09")).toMatch(/before the start/);
    expect(validateProjectDates("2026-12-10", "2026-12-10")).toBeNull();
    expect(validateProjectDates("", "2026-12-09")).toBeNull();
  });
  it("progress is the saved value, 100 when completed, else 0 (never a guess)", () => {
    expect(projectProgress({ status: "IN_PROGRESS" })).toBe(0);
    expect(projectProgress({ status: "COMPLETED" })).toBe(100);
    expect(projectProgress({ status: "IN_PROGRESS", completionPercentage: 140 })).toBe(100);
    expect(projectProgress({ status: "IN_PROGRESS", completionPercentage: 40 })).toBe(40);
  });
});

describe("client deliverable quotas", () => {
  const posts = [
    { format: "REEL", status: "PUBLISHED", scheduledAt: "2026-12-03" },
    { format: "REEL", status: "DRAFT", scheduledAt: "2026-12-04" },
    { contentType: "CAROUSEL", approvalStatus: "APPROVED", shootDate: "2026-12-05" },
    { format: "REEL", status: "PUBLISHED", scheduledAt: "2026-11-30" },
  ];
  it("uses only the quotas configured on the client", () => {
    const s = summarizeQuotas(posts, [{ type: "REEL", label: "Reels", monthlyQuota: 4 }], "2026-12");
    expect(s.configured).toBe(true);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]).toMatchObject({ approved: 1, planned: 2, target: 4, percent: 25 });
    expect(s.totalTarget).toBe(4);
  });
  it("shows counts with no invented targets when no quota is configured", () => {
    const s = summarizeQuotas(posts, [], "2026-12");
    expect(s.configured).toBe(false);
    expect(s.totalTarget).toBeNull();
    expect(s.rows.every((r) => r.target === null && r.percent === null)).toBe(true);
    expect(s.rows.find((r) => r.kind === "REEL")?.approved).toBe(1);
  });
  it("reads a zoned instant in IST for the month", () => {
    expect(postMonth({ scheduledAt: "2026-11-30T20:00:00.000Z" })).toBe("2026-12");
    expect(postMonth({ scheduledAt: "2026-12-03" })).toBe("2026-12");
    expect(postKind({ format: "story" })).toBe("STORY");
  });
});

describe("sales lead logic", () => {
  it("buckets next-call dates by calendar day", () => {
    expect(callBucket(null, "2026-12-16")).toBeNull();
    expect(callBucket("2026-12-15T00:00:00.000Z", "2026-12-16")).toBe("OVERDUE");
    expect(callBucket("2026-12-16", "2026-12-16")).toBe("TODAY");
    expect(callBucket("2026-12-17", "2026-12-16")).toBe("UPCOMING");
  });
  it("sends null for cleared fields when editing and omits them when creating", () => {
    const form = { ...EMPTY_LEAD_FORM, title: " Deal ", value: "" };
    expect(leadFormToPayload(form, "edit")).toMatchObject({ title: "Deal", value: null, companyName: null, nextCallDate: null });
    expect(leadFormToPayload(form, "create")).toMatchObject({ title: "Deal", value: undefined, companyName: undefined });
  });
  it("round-trips a lead into form values", () => {
    const f = leadToForm({ title: "A", value: 5000, nextCallDate: "2026-12-20T00:00:00.000Z", stage: null });
    expect(f).toMatchObject({ title: "A", value: "5000", nextCallDate: "2026-12-20", stage: "LEAD" });
  });
  it("validates the value", () => {
    expect(validateLeadValue("")).toBeNull();
    expect(validateLeadValue("-1")).not.toBeNull();
    expect(validateLeadValue("abc")).not.toBeNull();
    expect(validateLeadValue("1200.5")).toBeNull();
  });
});

describe("module registry helpers", () => {
  it("toggles a module and treats legacy spellings as the same module", () => {
    expect(hasSelectedModule(["purchase_orders"], "purchaseOrders")).toBe(true);
    expect(toggleModule(["purchase_orders", "clients"], "purchaseOrders")).toEqual(["clients"]);
    expect(toggleModule(["clients"], "leave")).toEqual(["clients", "leaves"]);
    expect(toggleModule(undefined, "clients")).toEqual(["clients"]);
  });
  it("hides proposals unless the flag is on", () => {
    expect(grantableModules(false).some((m) => m.id === "proposals")).toBe(false);
    expect(grantableModules(true).some((m) => m.id === "proposals")).toBe(true);
    expect(moduleLabel("unknown_module")).toBe("unknown_module");
  });
});

describe("serverMessage", () => {
  it("prefers the server body, strips the HTTP prefix, and falls back", () => {
    expect(serverMessage({ data: { error: "Email already in use" }, message: "HTTP 409 Conflict: x" }, "f")).toBe("Email already in use");
    expect(serverMessage(new Error("HTTP 400 Bad Request: Name required"), "f")).toBe("Name required");
    expect(serverMessage({ data: "<html>", message: "" }, "fallback")).toBe("fallback");
    expect(serverMessage(null, "fallback")).toBe("fallback");
  });
});
