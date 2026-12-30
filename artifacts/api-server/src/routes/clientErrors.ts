import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { ReportClientErrorBody } from "@workspace/api-zod";
import { logger } from "../lib/logger";
import { maskPath } from "../lib/maskPath";
import { createError } from "../middleware/errorHandler";
import { tagGuard } from "../middleware/guardMeta";
import { validateBody } from "../middleware/validate";

const router = Router();

// Public on purpose: the login page and the shared client pages can crash too. So the limits are small.
const clientErrorLimiter = tagGuard(rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || "900000", 10) || 900_000,
  max: Math.max(1, parseInt(process.env.CLIENT_ERROR_RATE_LIMIT_MAX || "20", 10) || 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many error reports, please try again later." },
  validate: { trustProxy: false },
}), { kind: "helper", name: "clientErrorLimiter" });

const HOUR_MS = 60 * 60 * 1000;
/** Reports written to the log in one hour, from everybody together, so nobody can fill the log. */
const MAX_LOGGED_PER_HOUR = 200;
let hourStart = 0;
let loggedThisHour = 0;

/** True while this hour's reports may still be logged. The first one over the limit leaves one warning. */
function mayLog(): boolean {
  const now = Date.now();
  if (now - hourStart >= HOUR_MS) {
    hourStart = now;
    loggedThisHour = 0;
  }
  loggedThisHour++;
  if (loggedThisHour === MAX_LOGGED_PER_HOUR + 1) {
    logger.warn({ limit: MAX_LOGGED_PER_HOUR }, "Browser error reports: hourly limit reached, more are not logged");
  }
  return loggedThisHour <= MAX_LOGGED_PER_HOUR;
}

const REMOVED = "[removed]";

/** Browser error texts can hold the address of a client's private page. Takes out query strings and anything like a token. */
function withoutSecrets(text: string): string {
  return text
    // A query or fragment of an address; the ":line:column" and closing bracket that follow it in a stack stay.
    // A quote ends the query only when a space or the end follows it, after closing punctuation at most (so not in O'Brien).
    .replace(/(\/[^\s?#"'`<>()]*)[?#](?:[^\s"'`<>]|['`](?![)\]},.;:]*(?:\s|$)))*/g, (whole, address: string) =>
      address + (/(?::\d+){0,2}[)\]},.;]*$/.exec(whole.slice(address.length))?.[0] ?? ""))
    // The token of a shared page, also when it happens to have no digit.
    .replace(/(\/(?:portal|client-portal|share|calendar|content|content-calendar|proposals?)\/+)[A-Za-z0-9_-]{20,}/gi, `$1${REMOVED}`)
    .replace(/[A-Za-z0-9_-]{24,}/g, (run) => (/\d/.test(run) ? REMOVED : run));
}

/** An optional text of the report: cleaned and cut to `max`. Any other type is ignored. */
function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string" || !value) return undefined;
  // Clean a little past the limit, to the end of the word there: half a token would no longer look like one.
  const rest = /^[A-Za-z0-9_-]{0,200}/.exec(value.slice(max, max + 200))?.[0] ?? "";
  return withoutSecrets(value.slice(0, max) + rest).slice(0, max);
}

const BAD_ID = "errorId must look like ERR-ABC123";

/** Records a crash of the web app, so the ERR- id a user quotes can be found in the server log. */
router.post("/client-errors", clientErrorLimiter, validateBody(ReportClientErrorBody, BAD_ID), (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const { errorId, path } = body;
  if (typeof errorId !== "string" || !/^ERR-[A-Z0-9]{1,12}$/.test(errorId)) {
    throw createError(BAD_ID, 400, "INVALID_VALUE", "errorId");
  }
  if (mayLog()) {
    // Always a warning, never an error: anybody can call this route, and errors send alerts.
    logger.warn(
      {
        clientError: {
          errorId,
          name: cleanText(body.name, 100),
          message: cleanText(body.message, 500),
          stack: cleanText(body.stack, 4000),
          componentStack: cleanText(body.componentStack, 4000),
          path: typeof path === "string" && path ? maskPath(path.slice(0, 300)).slice(0, 300) : undefined,
        },
        release: process.env.RENDER_GIT_COMMIT?.slice(0, 7),
      },
      "Browser error reported",
    );
  }
  res.status(204).end();
});

export default router;
