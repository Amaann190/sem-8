import { describe, it, expect } from "vitest";
import { sanitizeFilename } from "../../artifacts/agency-os/src/lib/download";

describe("sanitizeFilename", () => {
  it("keeps normal names", () => {
    expect(sanitizeFilename("Invoice_INV-001_Acme.xlsx")).toBe("Invoice_INV-001_Acme.xlsx");
  });
  it("removes path separators and reserved characters", () => {
    const traversal = sanitizeFilename("../../etc/passwd");
    expect(traversal).not.toMatch(/[\\/]/);
    expect(traversal.startsWith(".")).toBe(false);
    expect(sanitizeFilename('a<b>c:d"e|f?g*h.pdf')).toBe("a_b_c_d_e_f_g_h.pdf");
  });
  it("strips control characters, leading dots and trailing dots or spaces", () => {
    expect(sanitizeFilename("a\u0000b\nc.csv")).toBe("a_b_c.csv");
    expect(sanitizeFilename(".hidden")).toBe("hidden");
    expect(sanitizeFilename("report. ")).toBe("report");
  });
  it("falls back when nothing is left and bounds the length while keeping the extension", () => {
    expect(sanitizeFilename("///")).toBe("_");
    expect(sanitizeFilename("", "file")).toBe("file");
    expect(sanitizeFilename("...", "file")).toBe("file");
    const long = sanitizeFilename("x".repeat(400) + ".xlsx");
    expect(long.length).toBeLessThanOrEqual(150);
    expect(long.endsWith(".xlsx")).toBe(true);
  });
});
