// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import {
  cn,
  formatDateOnly,
  formatDateTime,
  toInputDate,
  extractClientFields,
} from "../../artifacts/agency-os/src/lib/utils";
import {
  clearLegacyStorage,
  getAuthToken,
  setAuthToken,
} from "../../artifacts/agency-os/src/lib/auth-session";

describe("cn", () => {
  it("merges conflicting tailwind classes, last one wins", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
  });
  it("drops falsy values", () => {
    expect(cn("a", false && "b", undefined, "c")).toBe("a c");
  });
});

describe("date helpers", () => {
  it("formats a date-only string without shifting the day across time zones", () => {
    expect(formatDateOnly("2026-08-01")).toBe("01 Aug 2026");
    expect(formatDateOnly("2026-08-01T00:00:00.000Z")).toBe("01 Aug 2026");
  });
  it("returns a dash for empty or invalid values", () => {
    expect(formatDateOnly(null)).toBe("—");
    expect(formatDateOnly("")).toBe("—");
    expect(formatDateOnly(new Date("nope"))).toBe("—");
    expect(formatDateTime("garbage")).toBe("—");
  });
  it("toInputDate keeps the date part only", () => {
    expect(toInputDate("2026-09-01T10:30:00.000Z")).toBe("2026-09-01");
    expect(toInputDate(undefined)).toBe("");
  });
});

describe("extractClientFields", () => {
  it("pulls Service / Platforms / Audience out of legacy notes and strips them from the notes", () => {
    const out = extractClientFields({
      notes: "Service: Social media\nPlatforms: Instagram\nTarget Audience: Gen Z\nCall on Mondays",
    });
    expect(out.serviceType).toBe("Social media");
    expect(out.platforms).toBe("Instagram");
    expect(out.targetAudience).toBe("Gen Z");
    expect(out.notes).toContain("Call on Mondays");
    expect(out.notes).not.toMatch(/Service:/);
  });
  it("prefers real fields over parsed notes", () => {
    const out = extractClientFields({ serviceType: "SEO", notes: "Service: Ads" });
    expect(out.serviceType).toBe("SEO");
  });
});

describe("auth session storage", () => {
  beforeEach(() => {
    setAuthToken(null);
    localStorage.clear();
    sessionStorage.clear();
  });

  it("keeps the access token in memory only", () => {
    setAuthToken("abc.def.ghi");
    expect(getAuthToken()).toBe("abc.def.ghi");
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    setAuthToken(null);
    expect(getAuthToken()).toBe("");
  });

  it("removes legacy token and cached business keys", () => {
    localStorage.setItem("agency_token", "old");
    localStorage.setItem("token", "old");
    localStorage.setItem("agencyos_biz_details", "{}");
    localStorage.setItem("unrelated", "keep");
    clearLegacyStorage();
    expect(localStorage.getItem("agency_token")).toBeNull();
    expect(localStorage.getItem("token")).toBeNull();
    expect(localStorage.getItem("agencyos_biz_details")).toBeNull();
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });
});
