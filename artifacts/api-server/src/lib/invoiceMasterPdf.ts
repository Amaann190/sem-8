import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import { promisify } from "util";
import { fileURLToPath } from "url";
import { generateInvoiceMasterHtml } from "./invoiceMasterHtml";
import type { CompanySettings } from "./companySettings";
import { logger } from "./logger";

const execFileAsync = promisify(execFile);
const currentDir = typeof __dirname !== "undefined" ? __dirname : path.dirname(fileURLToPath(import.meta.url));

function getPythonExecutable(): string | null {
  const candidates = [
    process.env.PLAYWRIGHT_PYTHON,
    "python3",
    "python",
  ].filter(Boolean) as string[];

  for (const cand of candidates) {
    if (cand.includes(path.sep) && fs.existsSync(cand)) {
      return cand;
    }
  }
  return candidates[0] || null;
}

function getGeneratePdfScript(): string | null {
  const candidates = [
    path.resolve(currentDir, "generate_pdf.py"),
    path.resolve(currentDir, "src/lib/generate_pdf.py"),
    path.resolve(currentDir, "../src/lib/generate_pdf.py"),
    path.resolve(process.cwd(), "artifacts/api-server/src/lib/generate_pdf.py"),
    path.resolve(process.cwd(), "dist/generate_pdf.py"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export async function generateInvoiceMasterPdf(inv: any, company: CompanySettings): Promise<Buffer | null> {
  const pythonExe = getPythonExecutable();
  const scriptPath = getGeneratePdfScript();
  if (!pythonExe || !scriptPath) {
    return null;
  }

  const htmlContent = generateInvoiceMasterHtml(inv, company);
  const randomSuffix = Math.random().toString(36).substring(2, 9);
  const tempHtml = path.join(os.tmpdir(), `invoice_${randomSuffix}.html`);
  const tempPdf = path.join(os.tmpdir(), `invoice_${randomSuffix}.pdf`);

  try {
    await fs.promises.writeFile(tempHtml, htmlContent, "utf-8");

    await execFileAsync(pythonExe, [scriptPath, tempHtml, tempPdf], {
      timeout: 30000,
      windowsHide: true,
    });

    if (!fs.existsSync(tempPdf)) {
      return null;
    }

    const pdfBuffer = await fs.promises.readFile(tempPdf);
    return pdfBuffer;
  } catch (err) {
    logger.warn({ err }, "Headless PDF generation failed; the caller falls back to HTML");
    return null;
  } finally {
    for (const tmp of [tempHtml, tempPdf]) {
      try {
        if (fs.existsSync(tmp)) await fs.promises.unlink(tmp);
      } catch (err) {
        logger.debug({ err, file: tmp }, "Could not remove temporary PDF file");
      }
    }
  }
}
