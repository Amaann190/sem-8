import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sendSandboxedHtml } from "../../artifacts/api-server/src/lib/htmlSafety";

const routesDir = path.resolve(__dirname, "../../artifacts/api-server/src/routes");

describe("server-generated HTML has no inline scripts", () => {
  it("no route file emits <script> tags or inline event handlers", () => {
    const offenders: string[] = [];
    for (const file of fs.readdirSync(routesDir).filter((f) => f.endsWith(".ts"))) {
      const text = fs.readFileSync(path.join(routesDir, file), "utf8");
      if (/<script\b/i.test(text)) offenders.push(`${file}: <script>`);
      if (/\son(click|load|error|submit|change)\s*=\s*["']/i.test(text)) offenders.push(`${file}: inline handler`);
    }
    expect(offenders).toEqual([]);
  });

  it("sendSandboxedHtml keeps a strict CSP with script-src 'none'", () => {
    const headers: Record<string, string> = {};
    const res: any = { setHeader: (k: string, v: string) => (headers[k] = v), send: (b: string) => b };
    sendSandboxedHtml(res, "<p>hi</p>");
    expect(headers["Content-Security-Policy"]).toContain("script-src 'none'");
    expect(headers["Content-Security-Policy"]).toContain("default-src 'none'");
    expect(headers["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
    expect(headers["X-Content-Type-Options"]).toBe("nosniff");
  });
});
