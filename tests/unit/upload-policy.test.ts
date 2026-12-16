import { describe, it, expect } from "vitest";
import {
  resolveUploadExtension,
  isInlineExtension,
  uploadResponseHeaders,
  mimeForExtension,
} from "../../artifacts/api-server/src/lib/uploadPolicy";
import { escapeHtml, safeHttpUrl } from "../../artifacts/api-server/src/lib/htmlSafety";

describe("uploadPolicy", () => {
  it("accepts allow-listed extensions, lowercased", () => {
    expect(resolveUploadExtension("Photo.PNG", "image/png")).toBe("png");
    expect(resolveUploadExtension("brief.docx", "application/octet-stream")).toBe("docx");
  });
  it("rejects SVG, HTML, XML and JS by extension", () => {
    for (const name of ["a.svg", "a.html", "a.htm", "a.xml", "a.js", "a.exe"]) {
      expect(resolveUploadExtension(name, "application/octet-stream")).toBeNull();
    }
  });
  it("rejects dangerous MIME types even with a harmless extension", () => {
    expect(resolveUploadExtension("a.png", "image/svg+xml")).toBeNull();
    expect(resolveUploadExtension("a.png", "text/html")).toBeNull();
  });
  it("falls back to MIME only for safe types when there is no extension", () => {
    expect(resolveUploadExtension("blob", "image/jpeg")).toBe("jpg");
    expect(resolveUploadExtension("blob", "text/html")).toBeNull();
  });
  it("only serves raster images, pdf, audio and video inline", () => {
    expect(isInlineExtension("png")).toBe(true);
    expect(isInlineExtension("pdf")).toBe(true);
    expect(isInlineExtension("mp4")).toBe(true);
    expect(isInlineExtension("docx")).toBe(false);
    expect(isInlineExtension("zip")).toBe(false);
  });
  it("sets nosniff, a sandbox CSP and attachment disposition for documents", () => {
    const h = uploadResponseHeaders("report.docx");
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["Content-Security-Policy"]).toContain("sandbox");
    expect(h["Content-Disposition"]).toMatch(/^attachment;/);
    expect(uploadResponseHeaders("photo.png")["Content-Disposition"]).toBeUndefined();
  });
  it("sanitizes the filename in Content-Disposition", () => {
    const h = uploadResponseHeaders('we"ird\r\nname.zip');
    expect(h["Content-Disposition"]).not.toMatch(/[\r\n]/);
    expect(h["Content-Disposition"]).not.toContain('we"ird');
  });
  it("maps extensions to MIME types", () => {
    expect(mimeForExtension("pdf")).toBe("application/pdf");
    expect(mimeForExtension("nope")).toBe("application/octet-stream");
  });
});

describe("htmlSafety", () => {
  it("escapes every significant character", () => {
    expect(escapeHtml(`<a href="x" onclick='y'>&\``)).toBe(
      "&lt;a href=&quot;x&quot; onclick=&#39;y&#39;&gt;&amp;&#96;",
    );
    expect(escapeHtml(null)).toBe("");
  });
  it("accepts only absolute http(s) URLs", () => {
    expect(safeHttpUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<script>")).toBeNull();
    expect(safeHttpUrl("/relative")).toBeNull();
    expect(safeHttpUrl(42)).toBeNull();
  });
});
