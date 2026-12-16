/**
 * Safe ways to open generated or server-provided documents and authenticated files.
 *
 * Documents are shown inside a script-less sandboxed iframe (no `allow-scripts`), and the
 * app CSP also blocks inline script, so document HTML can never execute code.
 */
import { toast } from "sonner";

/**
 * The app CSP (`script-src 'self'`) is inherited by blob/srcdoc/about:blank documents, so
 * generated documents can NOT carry inline scripts. Instead the opener (this bundle) builds
 * the viewer DOM in the new window: a toolbar with Print/Close buttons whose handlers live
 * in the app bundle, and a script-less sandboxed iframe (`allow-same-origin allow-modals`,
 * no `allow-scripts`) that holds the document. With scripts disabled, same-origin is
 * harmless and lets the opener call `iframe.contentWindow.print()`.
 */
function showWrapper(win: Window, html: string, title: string, autoPrint: boolean): void {
  const doc = win.document;
  doc.title = title;
  doc.head.replaceChildren();
  doc.body.replaceChildren();
  const style = doc.createElement("style");
  style.textContent =
    "html,body{margin:0;height:100%;background:#e5e7eb;font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}" +
    "body{display:flex;flex-direction:column}" +
    ".bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 14px;background:#111827;color:#fff;font-size:13px}" +
    ".bar button{border:0;border-radius:6px;padding:7px 14px;font-weight:600;cursor:pointer;font-size:13px}" +
    ".p{background:#4f46e5;color:#fff}.c{background:#374151;color:#fff}" +
    "iframe{border:0;flex:1;width:100%;background:#fff}@media print{.bar{display:none}}";
  doc.head.appendChild(style);

  const bar = doc.createElement("div");
  bar.className = "bar";
  const label = doc.createElement("span");
  label.textContent = title;
  const actions = doc.createElement("div");
  const printBtn = doc.createElement("button");
  printBtn.className = "p";
  printBtn.textContent = "Print / Save as PDF";
  const closeBtn = doc.createElement("button");
  closeBtn.className = "c";
  closeBtn.textContent = "Close";
  closeBtn.style.marginLeft = "8px";
  actions.append(printBtn, closeBtn);
  bar.append(label, actions);

  const frame = doc.createElement("iframe");
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  const doPrint = () => {
    try {
      frame.contentWindow?.focus();
      frame.contentWindow?.print();
    } catch {
      win.print();
    }
  };
  printBtn.addEventListener("click", doPrint);
  closeBtn.addEventListener("click", () => win.close());
  if (autoPrint) frame.addEventListener("load", () => setTimeout(doPrint, 500), { once: true });
  frame.srcdoc = html;
  doc.body.append(bar, frame);
}

/** Open an HTML document in a new, sandboxed window. Returns false if the popup was blocked. */
export function openSandboxedHtml(
  html: string,
  title = "Document",
  options: { autoPrint?: boolean; features?: string } = {},
): boolean {
  const win = window.open("", "_blank", options.features);
  if (!win) return false;
  showWrapper(win, html, title, !!options.autoPrint);
  return true;
}

async function authorizedFetch(url: string): Promise<Response> {
  // window.fetch attaches the in-memory token, refreshes once on 401 and retries.
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = "";
    try {
      message = (JSON.parse(text) as { error?: string }).error ?? "";
    } catch {
      message = text.length < 200 ? text : "";
    }
    throw new Error(message || `Request failed (${res.status})`);
  }
  return res;
}

/**
 * Fetch an HTML page from a Bearer-only endpoint (payslip, shoot sheet, ...) and show it
 * in a sandboxed window. The window is opened first so popup blockers see a user gesture.
 */
export async function openAuthenticatedHtml(url: string, title = "Document", autoPrint = false): Promise<void> {
  const win = window.open("", "_blank");
  if (!win) {
    toast.error("Popup blocked. Please allow popups for this site.");
    return;
  }
  try {
    const res = await authorizedFetch(url);
    showWrapper(win, await res.text(), title, autoPrint);
  } catch (err: any) {
    win.close();
    toast.error(err?.message || "Failed to open document");
  }
}

/** Fetch a file from a Bearer-only endpoint and save it via a temporary blob URL. */
export async function downloadAuthenticatedFile(url: string, filename: string): Promise<void> {
  try {
    const res = await authorizedFetch(url);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = filename;
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 60 * 1000);
  } catch (err: any) {
    toast.error(err?.message || "Download failed");
  }
}

/** Fetch a same-origin upload with the token and open the blob in a new tab (images, PDFs). */
export async function openAuthenticatedBlob(url: string): Promise<void> {
  const win = window.open("", "_blank");
  if (!win) {
    toast.error("Popup blocked. Please allow popups for this site.");
    return;
  }
  try {
    const res = await authorizedFetch(url);
    const blobUrl = URL.createObjectURL(await res.blob());
    win.location.href = blobUrl;
    setTimeout(() => URL.revokeObjectURL(blobUrl), 5 * 60 * 1000);
  } catch (err: any) {
    win.close();
    toast.error(err?.message || "Failed to open file");
  }
}
