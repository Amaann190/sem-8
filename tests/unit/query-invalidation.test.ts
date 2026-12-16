import { describe, it, expect, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  invalidateResources,
  keyMatches,
  resourceFromOperation,
  resourceFromUrl,
  tokensFor,
} from "../../artifacts/agency-os/src/lib/query-invalidation";
import { clickable, clickableRow } from "../../artifacts/agency-os/src/lib/a11y";
import { isValidPhone } from "../../artifacts/agency-os/src/lib/phone";

describe("resourceFromUrl", () => {
  it("takes the first path segment after /api", () => {
    expect(resourceFromUrl("/api/invoices/abc/payments?x=1")).toBe("invoices");
    expect(resourceFromUrl("/api/v1/clients")).toBe("clients");
    expect(resourceFromUrl("/api/purchase-orders/1/receive")).toBe("purchase-orders");
  });
  it("returns null for a non-api url", () => {
    expect(resourceFromUrl("/dashboard")).toBeNull();
  });
});

describe("resourceFromOperation", () => {
  it("strips the verb and keeps the noun, then its first word", () => {
    expect(resourceFromOperation("createClient")).toEqual(["client"]);
    expect(resourceFromOperation("recordInvoicePayment")).toEqual(["invoice-payment", "invoice"]);
    expect(resourceFromOperation("updatePurchaseOrder")).toEqual(["purchase-order", "purchase"]);
    expect(resourceFromOperation("markAllNotificationsRead")).toEqual(["notifications-read", "notifications"]);
  });
});

describe("tokensFor / keyMatches", () => {
  it("includes related resources so derived screens refresh", () => {
    const tokens = tokensFor(["invoices"]);
    expect(tokens).toContain("invoice");
    expect(tokens).toContain("dashboard");
    expect(tokens).toContain("gst");
  });
  it("matches both path-style and name-style query keys", () => {
    const tokens = tokensFor(["clients"]);
    expect(keyMatches(["/api/clients"], tokens)).toBe(true);
    expect(keyMatches(["clients", { page: 1 }], tokens)).toBe(true);
    expect(keyMatches(["/api/meetings"], tokens)).toBe(false);
  });
});

describe("invalidateResources", () => {
  function setup() {
    const qc = new QueryClient();
    qc.setQueryData(["/api/clients"], [1]);
    qc.setQueryData(["/api/meetings"], [2]);
    qc.setQueryData(["/api/dashboard/stats"], {});
    return qc;
  }
  it("invalidates only the queries of the written resource and what is derived from it", async () => {
    const qc = setup();
    invalidateResources(qc, ["clients"]);
    expect(qc.getQueryState(["/api/clients"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["/api/dashboard/stats"])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(["/api/meetings"])?.isInvalidated).toBe(false);
  });
  it("falls back to everything when nothing in the cache matches the resource", () => {
    const qc = setup();
    invalidateResources(qc, ["totally-unknown-thing"]);
    expect(qc.getQueryState(["/api/meetings"])?.isInvalidated).toBe(true);
  });
  it("treats * as refetch everything", () => {
    const qc = setup();
    invalidateResources(qc, ["clients", "*"]);
    expect(qc.getQueryState(["/api/meetings"])?.isInvalidated).toBe(true);
  });
});

describe("clickable", () => {
  it("runs the handler on Enter and Space from the element itself, not from a nested control", () => {
    const fn = vi.fn();
    const props = clickable(fn);
    expect(props.role).toBe("button");
    expect(props.tabIndex).toBe(0);
    const el = {};
    const key = (k: string, target: unknown = el) =>
      props.onKeyDown({ key: k, target, currentTarget: el, preventDefault: vi.fn() } as never);
    key("Enter");
    key(" ");
    key("a");
    key("Enter", {}); // from a nested control
    expect(fn).toHaveBeenCalledTimes(2);
  });
  it("keeps the row role off for table rows and is not focusable when disabled", () => {
    expect("role" in clickableRow(() => {})).toBe(false);
    expect(clickable(() => {}, { disabled: true }).tabIndex).toBe(-1);
  });
});

describe("isValidPhone", () => {
  it("accepts empty and normal numbers, rejects text", () => {
    expect(isValidPhone("")).toBe(true);
    expect(isValidPhone("+91 98765 43210")).toBe(true);
    expect(isValidPhone("(022) 2345-6789")).toBe(true);
    expect(isValidPhone("call me")).toBe(false);
    expect(isValidPhone("123")).toBe(false);
  });
});
