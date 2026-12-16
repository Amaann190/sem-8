import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildListUrl,
  clampPage,
  pageCount,
  pageRange,
  paginate,
  parseTotalCount,
  PAGE_SIZE,
} from "../../artifacts/agency-os/src/lib/paging";
import { payrollNotes, STATUTORY_DEDUCTIONS_NOTE } from "../../artifacts/agency-os/src/lib/payroll-notes";
import { canResetPassword, isRootAccount } from "../../artifacts/agency-os/src/lib/user-reset";

describe("buildListUrl", () => {
  it("adds only the parameters that have a value", () => {
    expect(buildListUrl("/api/clients", { search: "a b", category: undefined, limit: 50, offset: 0 })).toBe(
      "/api/clients?search=a+b&limit=50&offset=0",
    );
    expect(buildListUrl("/api/clients", { search: "", status: null })).toBe("/api/clients");
  });
  it("appends to a path that already has a query", () => {
    expect(buildListUrl("/api/tasks?projectId=1", { limit: 10 })).toBe("/api/tasks?projectId=1&limit=10");
  });
});

describe("paging maths", () => {
  it("reads X-Total-Count and falls back when it is missing or not a whole number", () => {
    expect(parseTotalCount("120", 0)).toBe(120);
    expect(parseTotalCount(null, 7)).toBe(7);
    expect(parseTotalCount("abc", 7)).toBe(7);
    expect(parseTotalCount("-1", 7)).toBe(7);
    expect(parseTotalCount("", 7)).toBe(7);
  });
  it("counts pages (at least one)", () => {
    expect(pageCount(0)).toBe(1);
    expect(pageCount(50)).toBe(1);
    expect(pageCount(51)).toBe(2);
    expect(pageCount(120, 50)).toBe(3);
  });
  it("keeps the page inside the range", () => {
    expect(clampPage(0, 120)).toBe(1);
    expect(clampPage(9, 120)).toBe(3);
    expect(clampPage(2, 120)).toBe(2);
    expect(clampPage(Number.NaN, 120)).toBe(1);
  });
  it("slices client-side pages", () => {
    const rows = Array.from({ length: 120 }, (_, i) => i);
    expect(paginate(rows, 1)).toHaveLength(PAGE_SIZE);
    expect(paginate(rows, 3)).toEqual(rows.slice(100));
    // a page past the end (rows were deleted) shows the last page, not an empty one
    expect(paginate(rows, 9)).toEqual(rows.slice(100));
    expect(paginate([], 1)).toEqual([]);
  });
  it("describes the visible range", () => {
    expect(pageRange(1, 120)).toEqual({ from: 1, to: 50 });
    expect(pageRange(3, 120)).toEqual({ from: 101, to: 120 });
    expect(pageRange(1, 0)).toEqual({ from: 0, to: 0 });
  });
});

describe("fetchAllPages", () => {
  afterEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    vi.doUnmock("@/lib/api-fetch");
  });

  it("loads every page of 200 until the reported total", async () => {
    const calls: string[] = [];
    vi.doMock("@/lib/api-fetch", () => ({
      apiFetch: async (url: string) => {
        calls.push(url);
        const offset = Number(new URL(url, "http://x").searchParams.get("offset"));
        const size = Math.min(200, 450 - offset);
        const body = Array.from({ length: size }, (_, i) => ({ id: offset + i }));
        return new Response(JSON.stringify(body), { status: 200, headers: { "X-Total-Count": "450" } });
      },
      errorFromResponse: async () => new Error("failed"),
    }));
    const { fetchAllPages } = await import("../../artifacts/agency-os/src/hooks/use-paged-list");
    const result = await fetchAllPages<{ id: number }>("/api/clients", { search: "x" });
    expect(result.items).toHaveLength(450);
    expect(result.total).toBe(450);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain("limit=200");
    expect(calls[0]).toContain("search=x");
    expect(calls[2]).toContain("offset=400");
  });

  it("stops after a short page when the server sends no total", async () => {
    const calls: string[] = [];
    vi.doMock("@/lib/api-fetch", () => ({
      apiFetch: async (url: string) => {
        calls.push(url);
        return new Response(JSON.stringify([{ id: 1 }, { id: 2 }]), { status: 200 });
      },
      errorFromResponse: async () => new Error("failed"),
    }));
    const { fetchAllPages } = await import("../../artifacts/agency-os/src/hooks/use-paged-list");
    const result = await fetchAllPages("/api/leads");
    expect(result.items).toHaveLength(2);
    expect(calls).toHaveLength(1);
  });

  it("throws the server's error for a failed page", async () => {
    vi.doMock("@/lib/api-fetch", () => ({
      apiFetch: async () => new Response("{}", { status: 500 }),
      errorFromResponse: async () => new Error("Server exploded"),
    }));
    const { fetchAllPages } = await import("../../artifacts/agency-os/src/hooks/use-paged-list");
    await expect(fetchAllPages("/api/leads")).rejects.toThrow("Server exploded");
  });
});

describe("payrollNotes", () => {
  it("uses the notes the server sent", () => {
    expect(payrollNotes([" Note A ", "", "Note B"])).toEqual(["Note A", "Note B"]);
  });
  it("falls back to the statutory deductions note", () => {
    expect(payrollNotes(undefined)).toEqual([STATUTORY_DEDUCTIONS_NOTE]);
    expect(payrollNotes([])).toEqual([STATUTORY_DEDUCTIONS_NOTE]);
    expect(payrollNotes([1, null])).toEqual([STATUTORY_DEDUCTIONS_NOTE]);
    expect(STATUTORY_DEDUCTIONS_NOTE).toBe("Statutory deductions (PF/ESI/PT/TDS) are not calculated by this app.");
  });
});

describe("canResetPassword", () => {
  const root = { id: "r1", systemRole: "SUPER_ADMIN" };
  const staff = { id: "s1", systemRole: "EMPLOYEE" };
  const delegated = { id: "d1", systemRole: "EMPLOYEE", isDelegatedAdmin: true };

  it("recognises root accounts by systemRole or legacy role", () => {
    expect(isRootAccount(root)).toBe(true);
    expect(isRootAccount({ role: "SUPER_ADMIN" })).toBe(true);
    expect(isRootAccount(staff)).toBe(false);
    expect(isRootAccount(null)).toBe(false);
  });
  it("lets a root account reset anyone but itself", () => {
    expect(canResetPassword(root, staff)).toBe(true);
    expect(canResetPassword(root, { id: "r2", systemRole: "SUPER_ADMIN" })).toBe(true);
    expect(canResetPassword(root, root)).toBe(false);
  });
  it("hides the action for root accounts unless the viewer is root", () => {
    expect(canResetPassword(delegated, root)).toBe(false);
    expect(canResetPassword(delegated, { id: "d2", systemRole: "EMPLOYEE", isDelegatedAdmin: true })).toBe(false);
    expect(canResetPassword(delegated, { id: "m1", systemRole: "ADMIN" })).toBe(false);
    expect(canResetPassword(delegated, staff)).toBe(true);
  });
  it("offers nothing to an ordinary employee", () => {
    expect(canResetPassword(staff, { id: "s2", systemRole: "EMPLOYEE" })).toBe(false);
    expect(canResetPassword(null, staff)).toBe(false);
  });
});
