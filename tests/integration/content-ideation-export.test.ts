// The ideation report prints the stored address of a published post; rows from before the API checked it may hold anything.
import { beforeEach, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => ({ html: "" }));
vi.mock("../../artifacts/agency-os/src/lib/secure-open", () => ({
  openSandboxedHtml: (html: string) => {
    opened.html = html;
    return true;
  },
}));
const saved = vi.hoisted(() => ({ blob: null as Blob | null }));
vi.mock("../../artifacts/agency-os/src/lib/download", () => ({
  downloadBlob: (blob: Blob) => {
    saved.blob = blob;
  },
}));

import ExcelJS from "exceljs";
import { exportMonthlyIdeationExcel, exportMonthlyIdeationPdf } from "../../artifacts/agency-os/src/lib/ideation-export";

const params = (publishedUrl: string | null, references: unknown[]) => ({
  clientLabel: "Client", month: "2026-12", targets: {}, overview: {},
  ideas: [{
    id: "1", clientName: "Client", month: "2026-12", contentType: "REEL", title: "Idea", ideatorName: "A", reviewerName: "B",
    status: "APPROVED", revisionCount: 0, references, linkedPost: { status: "PUBLISHED", publishedUrl },
  }],
}) as any;

const report = (publishedUrl: string | null, references: unknown[] = []) => {
  exportMonthlyIdeationPdf(params(publishedUrl, references));
  return opened.html;
};

/** The "References & Links" cell of the Excel report, read back from the saved workbook. */
const excelReferences = async (urls: string[]) => {
  await exportMonthlyIdeationExcel(params(null, urls.map((url, i) => ({ id: String(i), type: "URL", url }))));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await saved.blob!.arrayBuffer());
  const sheet = wb.getWorksheet("Ideation Details")!;
  expect(sheet.getCell("H1").value).toBe("References & Links");
  return sheet.getCell("H2");
};

beforeEach(() => {
  opened.html = "";
  saved.blob = null;
});

it("links a web address", () => {
  expect(report("https://instagram.com/p/1?a=1&b=2")).toContain('<a href="https://instagram.com/p/1?a=1&amp;b=2">Live Link</a>');
});

it.each(["javascript:alert(1)", " JavaScript:alert(1)", "data:text/html,x"])("prints plain text for %s", (url) => {
  const html = report(url);
  expect(html).toContain('<div class="sub">Published</div>');
  expect(html).not.toMatch(/href=/);
});

it.each([
  [{ url: "https://example.com/a?x=1&y=2" }, "https://example.com/a?x=1&amp;y=2"],
  [{ fileUrl: "/api/uploads/ref-1.png" }, "/api/uploads/ref-1.png"],
])("links a safe reference %o", (ref, href) => {
  expect(report(null, [{ id: "r", type: "URL", title: "Ref", ...ref }])).toContain(`<a href="${href}" target="_blank">URL: Ref</a>`);
});

it.each([{ url: "javascript:alert(1)<b>" }, { fileUrl: " JavaScript:alert(1)<b>" }, { url: "data:text/html,<b>" }])(
  "prints an unsafe reference as text %o",
  (ref) => {
    const html = report(null, [{ id: "r", type: "URL", ...ref }]);
    expect(html).toMatch(/<div>URL: [^<]*&lt;b&gt;<\/div>/);
    expect(html).not.toMatch(/href=/);
  },
);

it.each(["javascript:alert(1)", "file:///C:/Windows/System32/calc.exe", "/api/uploads/ref-1.png"])(
  "Excel: prints %s as text, not as a link",
  async (url) => {
    const cell = await excelReferences([url]);
    expect(cell.value).toBe(`URL: ${url}`);
    expect(cell.hyperlink).toBeUndefined();
  },
);

it("Excel: links the first safe web address and still lists every reference", async () => {
  const cell = await excelReferences(["javascript:alert(1)", "https://example.com/a?x=1&y=2", "https://example.com/b"]);
  expect(cell.hyperlink).toBe("https://example.com/a?x=1&y=2");
  expect(cell.text).toBe("URL: javascript:alert(1)\nURL: https://example.com/a?x=1&y=2\nURL: https://example.com/b");
});

it("says when there is no address", () => {
  expect(report(null)).toContain('<div class="sub">Not published</div>');
});
