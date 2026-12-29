/**
 * Sends a page crash to the server log (`POST /api/client-errors`), so the ERR- id on the user's screen can be found
 * there. Best effort: it never throws, never waits and never tells the user about a failed report.
 *
 * It uses plain `fetch` on purpose. `apiFetch` would add the login token, and could refresh the session or reload
 * data in the middle of a crash.
 */
import { withBase } from "@/lib/api-fetch";

/** A page that keeps crashing must not flood the server. Counted per page load. */
const MAX_REPORTS = 5;
/** The endpoint cuts longer text to the same lengths. */
const LIMITS = { name: 100, message: 500, stack: 4000, componentStack: 4000, path: 300 };

/** Pages whose address holds a secret token: everything after these prefixes is the token. */
const TOKEN_PATH =
  /^(.*?\/(?:portal|content-calendar\/share|share\/(?:content|calendar|proposal)|share(?!\/(?:content|calendar|proposal)\/?$)))\/(.+?)\/?$/i;
/** The same tokens in the query string of the older share links (`/?token=...`). */
const TOKEN_PARAMS = ["token", "share", "shareToken", "proposal"];

let sent = 0;

interface ClientErrorReport {
  errorId: string;
  /** Whatever was thrown; not always an Error. */
  error: unknown;
  componentStack?: string | null;
}

/** `String()` fails on some objects; the id must still be reported then. */
function asText(thrown: unknown): string | undefined {
  try {
    return String(thrown);
  } catch {
    return undefined;
  }
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export function reportClientError({ errorId, error, componentStack }: ClientErrorReport): void {
  try {
    if (sent >= MAX_REPORTS) return;
    sent += 1;

    const { pathname, search } = window.location;
    const match = TOKEN_PATH.exec(pathname);
    const params = new URLSearchParams(search);
    // An error text can quote the address, so the page's own token is taken out of the texts as well.
    const secrets = [match?.[2], match && decoded(match[2]), ...TOKEN_PARAMS.map((name) => params.get(name))].filter(
      (s): s is string => !!s && s.length >= 8,
    );
    // Hide first, then cut: cutting first could leave half a token behind.
    const clean = (value: unknown, max: number) =>
      typeof value === "string" && value
        ? secrets.reduce((text, secret) => text.split(secret).join(":token"), value).slice(0, max)
        : undefined;

    const thrown = error instanceof Error ? error : null;
    const body = JSON.stringify({
      errorId,
      name: clean(thrown?.name, LIMITS.name),
      message: clean(thrown ? thrown.message : asText(error), LIMITS.message),
      stack: clean(thrown?.stack, LIMITS.stack),
      componentStack: clean(componentStack, LIMITS.componentStack),
      path: (match ? `${match[1]}/:token` : pathname).slice(0, LIMITS.path),
    });

    fetch(withBase("/api/client-errors"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      keepalive: true, // still sent when the user reloads at once
      credentials: "omit",
    }).catch(() => {});
  } catch {
    // Reporting a crash must never cause another one.
  }
}
