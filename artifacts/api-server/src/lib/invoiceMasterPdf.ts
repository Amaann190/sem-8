import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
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

/**
 * Each PDF starts a headless-browser process (python + playwright), which is heavy. At most PDF_MAX_CONCURRENCY
 * (default 2) run at once; the rest wait in a queue of at most PDF_MAX_QUEUE (default 20). A request that finds the
 * queue full gets null, so the caller answers with the printable HTML instead of piling more processes onto the box.
 */
const MAX_CONCURRENT = Math.max(1, parseInt(process.env.PDF_MAX_CONCURRENCY || "2", 10) || 2);
const MAX_QUEUE = Math.max(0, parseInt(process.env.PDF_MAX_QUEUE || "20", 10) || 20);
let running = 0;
const waiting: Array<() => void> = [];

async function acquireSlot(): Promise<boolean> {
  if (running < MAX_CONCURRENT) {
    running++;
    return true;
  }
  if (waiting.length >= MAX_QUEUE) return false;
  // The releasing job hands its slot over directly, so `running` stays correct.
  await new Promise<void>((resolve) => waiting.push(resolve));
  return true;
}

function releaseSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else running--;
}

/** Current load, for tests and diagnostics. */
export function pdfQueueState(): { running: number; waiting: number; maxConcurrent: number; maxQueue: number } {
  return { running, waiting: waiting.length, maxConcurrent: MAX_CONCURRENT, maxQueue: MAX_QUEUE };
}

export async function generateInvoiceMasterPdf(inv: any, company: CompanySettings): Promise<Buffer | null> {
  if (!(await acquireSlot())) {
    logger.warn({ waiting: waiting.length }, "PDF queue is full; the caller falls back to HTML");
    return null;
  }
  try {
    return await renderPdf(inv, company);
  } finally {
    releaseSlot();
  }
}

async function renderPdf(inv: any, company: CompanySettings): Promise<Buffer | null> {
  const pythonExe = getPythonExecutable();
  const scriptPath = getGeneratePdfScript();
  if (!pythonExe || !scriptPath) {
    return null;
  }

  const htmlContent = generateInvoiceMasterHtml(inv, company);
  const randomSuffix = crypto.randomUUID();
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
