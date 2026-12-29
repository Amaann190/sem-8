// maskPath: what is left of an address before it goes into an alert or a browser error report.
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { maskPath } from "../../artifacts/api-server/src/lib/maskPath";

const UUID = "3f2b8c1e-5a4d-4e6f-9b7a-0c1d2e3f4a5b";
// Letters only, so nothing but the allow-list for public addresses can catch it.
const TOKEN = "letterstoken";

/** Every address in a source file's `router.get(...)` / `router.post(...)` calls. */
function publicRoutes(): string[] {
  const source = fs.readFileSync(path.resolve(__dirname, "../../artifacts/api-server/src/routes/publicCalendar.ts"), "utf8");
  return [...source.matchAll(/router\.(?:get|post|put|patch|delete)\(\s*(\[[^\]]*\]|"[^"]*")/g)]
    .flatMap((call) => [...call[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]));
}

describe("maskPath", () => {
  it("masks the token and the ids of every public route, and keeps the rest", () => {
    const routes = publicRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(24);
    for (const route of routes) {
      for (const prefix of ["/public", "/api/public"]) {
        const real = prefix + route.replace(/:\w+/g, TOKEN);
        expect(maskPath(real), route).toBe(prefix + route.replace(/:\w+/g, ":id"));
      }
    }
  });

  it.each([
    ["/portal/", "/portal/:id"],
    ["/share/calendar/", "/share/calendar/:id"],
    ["/share/content/", "/share/content/:id"],
    ["/share/proposal/", "/share/proposal/:id"],
    ["/content-calendar/share/", "/content-calendar/share/:id"],
    ["/PORTAL/", "/PORTAL/:id"],
    ["//portal//", "//portal//:id"],
    ["https://agency.example/portal/", "/portal/:id"],
  ])("masks the token of the shared page %s", (address, expected) => {
    expect(maskPath(address + TOKEN)).toBe(expected);
  });

  it("masks ids, dates, file names and long words of other routes", () => {
    expect(maskPath(`/api/clients/${UUID}`)).toBe("/api/clients/:id");
    expect(maskPath("/api/attendance/2026-12-29/42")).toBe("/api/attendance/:id/:id");
    expect(maskPath("/api/uploads/scan.pdf")).toBe("/api/uploads/:id");
    expect(maskPath(`/api/invoices/${"a".repeat(24)}/pdf`)).toBe("/api/invoices/:id/pdf");
    expect(maskPath("/api/clients/%41bc")).toBe("/api/clients/:id");
  });

  it("keeps /api/v1 and applies the public rule behind it", () => {
    expect(maskPath(`/api/v1/purchase-orders/${UUID}/approve`)).toBe("/api/v1/purchase-orders/:id/approve");
    expect(maskPath(`/api/v1/public/portal/${TOKEN}`)).toBe("/api/v1/public/portal/:id");
    expect(maskPath("/api/public/portal/v1")).toBe("/api/public/portal/:id");
  });

  it("drops the query and the fragment", () => {
    expect(maskPath("/api/clients?search=Asha&token=abc")).toBe("/api/clients");
    expect(maskPath("/login#token=abc?x=1")).toBe("/login");
    expect(maskPath("?token=abc")).toBe("");
  });

  it("answers for an empty or odd value instead of throwing", () => {
    expect(maskPath("")).toBe("");
    expect(maskPath("/")).toBe("/");
    expect(maskPath("/api")).toBe("/api");
    expect(maskPath("/api/v1/")).toBe("/api/v1/");
    for (const odd of [undefined, null, 5, {}]) expect(maskPath(odd as unknown as string)).toBe("");
  });
});
