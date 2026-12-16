/**
 * PDF / Print Helper Utilities
 */

export function esc(value: unknown): string {
  if (value == null) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

/**
 * Safe CSV cell: neutralises spreadsheet formulas (a leading = + - @ tab or CR makes Excel/Sheets
 * evaluate the cell) by prefixing an apostrophe, then quotes the value. Plain numbers are left alone.
 */
export function csvCell(value: unknown): string {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

// ─── Rich-text sanitizer (allow-list) ───────────────────────────────────────
// Parses with DOMParser (inert: no script runs, nothing loads) and rebuilds the tree from
// an allow-list of tags and attributes. Unknown tags are unwrapped (their text is kept);
// dangerous containers are dropped with their content. Without a DOM the input is escaped.
const ALLOWED_TAGS = new Set([
  "p", "br", "hr", "div", "span", "strong", "b", "em", "i", "u", "s", "strike", "sub", "sup",
  "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code",
  "a", "img", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "mark",
]);
const DROP_WITH_CONTENT = new Set([
  "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet", "meta", "link",
  "base", "form", "input", "button", "select", "textarea", "svg", "math", "template", "noscript",
  "title", "head", "audio", "video", "source", "track", "canvas", "dialog", "portal",
]);
const ALLOWED_STYLE_PROPS = new Set([
  "text-align", "color", "background-color", "font-weight", "font-style", "text-decoration",
  "font-size", "line-height", "padding-left", "margin-left",
]);

/** Only http(s), mailto and tel links survive. Whitespace/control characters are stripped before the check. */
export function safeLinkUrl(raw: unknown, allowed: RegExp = /^(https?:|mailto:|tel:)/i): string | null {
  if (typeof raw !== "string") return null;
  const url = raw.replace(/[\u0000-\u0020\u007f-\u009f]+/g, "");
  if (!url) return null;
  if (url.startsWith("#") || (url.startsWith("/") && !url.startsWith("//") && !url.startsWith("/\\"))) return raw.trim();
  return allowed.test(url) ? raw.trim() : null;
}

/**
 * http/https only (plus same-origin paths such as /api/uploads/x.png). Use for every
 * user-supplied URL rendered into href/src/window.open. Returns null when unsafe.
 */
export function safeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//") && !trimmed.startsWith("/\\")) return trimmed;
  try {
    const u = new URL(trimmed);
    return u.protocol === "http:" || u.protocol === "https:" ? trimmed : null;
  } catch {
    return null;
  }
}

function cleanStyle(style: string): string {
  const out: string[] = [];
  for (const decl of style.split(";")) {
    const idx = decl.indexOf(":");
    if (idx < 0) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const value = decl.slice(idx + 1).trim();
    if (!ALLOWED_STYLE_PROPS.has(prop)) continue;
    if (!/^[#a-zA-Z0-9\s,.()%-]+$/.test(value) || /url\(|expression|javascript/i.test(value)) continue;
    out.push(`${prop}: ${value}`);
  }
  return out.join("; ");
}

function cleanNode(node: Node, doc: Document, out: Node): void {
  node.childNodes.forEach((child) => {
    if (child.nodeType === 3) {
      out.appendChild(doc.createTextNode(child.textContent ?? ""));
      return;
    }
    if (child.nodeType !== 1) return;
    const el = child as Element;
    const tag = el.tagName.toLowerCase();
    if (DROP_WITH_CONTENT.has(tag)) return;
    if (!ALLOWED_TAGS.has(tag)) {
      cleanNode(el, doc, out); // unwrap
      return;
    }
    const copy = doc.createElement(tag);
    if (tag === "a") {
      const href = safeLinkUrl(el.getAttribute("href"));
      if (href) {
        copy.setAttribute("href", href);
        copy.setAttribute("target", "_blank");
        copy.setAttribute("rel", "noopener noreferrer");
      }
    } else if (tag === "img") {
      const src = safeLinkUrl(el.getAttribute("src"), /^(https?:|data:image\/(png|jpe?g|gif|webp);)/i);
      if (!src) return;
      copy.setAttribute("src", src);
      const alt = el.getAttribute("alt");
      if (alt) copy.setAttribute("alt", alt);
    } else if (tag === "td" || tag === "th") {
      for (const attr of ["colspan", "rowspan"]) {
        const v = el.getAttribute(attr);
        if (v && /^\d{1,3}$/.test(v)) copy.setAttribute(attr, v);
      }
    }
    const style = el.getAttribute("style");
    if (style) {
      const cleaned = cleanStyle(style);
      if (cleaned) copy.setAttribute("style", cleaned);
    }
    const title = el.getAttribute("title");
    if (title && tag === "a") copy.setAttribute("title", title);
    cleanNode(el, doc, copy);
    out.appendChild(copy);
  });
}

export function sanitizeRichHtml(html: string): string {
  if (!html) return "";
  if (typeof DOMParser === "undefined") return esc(html);
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, "text/html");
  const container = parsed.createElement("div");
  cleanNode(parsed.body, parsed, container);
  return container.innerHTML;
}

const CURRENCY_SYM: Record<string, string> = { INR: "₹", USD: "$", EUR: "€", GBP: "£" };
export const sym = (c?: string | null) => CURRENCY_SYM[c ?? "INR"] ?? "₹";

export const fmt = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const ONES = ["","One","Two","Three","Four","Five","Six","Seven","Eight","Nine",
  "Ten","Eleven","Twelve","Thirteen","Fourteen","Fifteen","Sixteen","Seventeen","Eighteen","Nineteen"];
const TENS = ["","","Twenty","Thirty","Forty","Fifty","Sixty","Seventy","Eighty","Ninety"];

function twoDigit(n: number): string {
  if (n < 20) return ONES[n] ?? "";
  return (TENS[Math.floor(n/10)] + (n%10 ? " "+ONES[n%10] : "")).trim();
}

function threeDigit(n: number): string {
  if (n < 100) return twoDigit(n);
  return ONES[Math.floor(n/100)] + " Hundred" + (n%100 ? " "+twoDigit(n%100) : "");
}

function numberToWords(n: number): string {
  if (n === 0) return "Zero";
  const crore = Math.floor(n / 10000000);
  const lakh  = Math.floor((n % 10000000) / 100000);
  const thou  = Math.floor((n % 100000) / 1000);
  const rem   = n % 1000;
  let r = "";
  if (crore) r += twoDigit(crore) + " Crore ";
  if (lakh)  r += twoDigit(lakh)  + " Lakh ";
  if (thou)  r += twoDigit(thou)  + " Thousand ";
  if (rem)   r += threeDigit(rem);
  return r.trim();
}

export function amountToWords(amount: number, currency = "INR"): string {
  const unit = currency === "INR" ? "Rupee" : "Dollar";
  const sub  = currency === "INR" ? "Paise" : "Cent";

  const rounded = Math.round(amount * 100);
  const rupees  = Math.floor(rounded / 100);
  const paise   = rounded % 100;

  let r = numberToWords(rupees) + " " + unit + (rupees !== 1 ? "s" : "");
  if (paise > 0) r += " And " + numberToWords(paise) + " " + sub;
  return r + " Only";
}
