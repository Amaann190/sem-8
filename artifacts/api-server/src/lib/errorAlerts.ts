/**
 * Error alerts: every log line of level "error" or "fatal" passes through captureLogLine() (hooked up in lib/logger.ts),
 * and a new kind of fault is sent to the alert channels (services/errorAlertChannels.ts). It hangs on the logger and not
 * on the error handler, because schedulers, startup checks and crash handlers only log.
 *
 * Nothing is captured until installErrorAlerts() runs, and only src/index.ts calls it: tests and scripts that import the
 * app can never send an alert. This file must not import the logger (the logger imports it) or the database.
 *
 * Alerts go to a third party (Telegram), so their text is built from a few safe fields. The error's own message, SQL,
 * user ids and the raw address never go in.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { IST } from "./ist";
import { maskPath } from "./maskPath";

export const REPEAT_SILENCE_MS = 60 * 60 * 1000;
export const HOURLY_LIMIT = 10;
/** Extra messages an hour that only fatal lines may use, so a noisy hour cannot hide a crash. */
export const FATAL_EXTRA = 2;
export const MAX_FINGERPRINTS = 200;
export const MAX_ALERT_LENGTH = 1000;
const MAX_MESSAGE_LENGTH = 200;
/** Cleaning time grows with the square of the length, so a longer text is cut first. */
const MAX_CLEANED_LENGTH = 2000;
const HOUR_MS = 60 * 60 * 1000;
const STATE_FILE = "alertstate.json";
/** Request lines, and failed in-app messages: an alert is one of those too, so it would raise the next alert. */
const IGNORED_CATEGORIES = new Set(["access", "notification"]);

export interface ErrorAlert {
  title: string;
  text: string;
  fatal: boolean;
  /** True when the fault is that the database cannot be reached, so a channel that needs it cannot help. */
  databaseUnreachable: boolean;
}

export interface AlertChannel {
  name: string;
  /** False for an alert this channel cannot deliver. An alert that no channel wants uses none of the limits. */
  wants?(alert: Pick<ErrorAlert, "fatal" | "databaseUnreachable">): boolean;
  send(alert: ErrorAlert): Promise<unknown>;
}

export interface ErrorAlertOptions {
  channels: AlertChannel[];
  now?: () => number;
  /** Where the limits survive a restart. Default: <LOG_DIRECTORY>/alertstate.json, or nowhere without LOG_DIRECTORY. */
  statePath?: string | null;
}

interface Seen {
  lastSent?: number;
  heldBack: number;
}

interface State {
  channels: AlertChannel[];
  now: () => number;
  statePath: string | null;
  /** By hash of the fingerprint, least recently seen first. */
  seen: Map<string, Seen>;
  /** Times of the messages sent in the last hour. */
  sends: number[];
}

let state: State | null = null;
const pending = new Set<Promise<void>>();

/** Turns alerts on. Reads the environment now, not at import: index.ts loads .env after its imports have run. */
export function installErrorAlerts(options: ErrorAlertOptions): void {
  if (options.channels.length === 0) {
    state = null;
    return;
  }
  const logDirectory = process.env.LOG_DIRECTORY?.trim();
  const statePath =
    options.statePath !== undefined ? options.statePath : logDirectory ? path.join(logDirectory, STATE_FILE) : null;
  state = { channels: options.channels, now: options.now ?? Date.now, statePath, seen: new Map(), sends: [] };
  readState(state);
}

export function resetErrorAlertsForTests(): void {
  state = null;
  pending.clear();
}

/** Takes one JSON log line. Never throws and never waits for a channel: the code that logged must not notice it. */
export function captureLogLine(line: string): void {
  if (!state) return;
  try {
    const entry = JSON.parse(line);
    if (!(entry.level >= 50) || IGNORED_CATEGORIES.has(entry.category)) return;
    handleEntry(state, entry);
  } catch {
    // An alert that cannot be built is dropped; the line itself is in the log.
  }
}

/** Resolves when the messages now on their way are done, or after `timeoutMs`. Never rejects. */
export async function flushErrorAlerts(timeoutMs: number): Promise<void> {
  if (pending.size === 0) return;
  let timer: NodeJS.Timeout | undefined;
  // Not unref'ed: during the top-level awaits in index.ts this timer can be all that keeps Node running, and Node would
  // exit with code 13 instead of the caller's 1.
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  await Promise.race([Promise.allSettled([...pending]), limit]);
  clearTimeout(timer);
}

function handleEntry(s: State, entry: any): void {
  const now = s.now();
  const chain = errorChain(entry.err);
  const msg = safeMessage(entry, chain);
  const fatal = entry.level >= 60 || /^fatal/i.test(msg);
  const databaseUnreachable = isDatabaseUnreachable(entry, chain);
  const channels = s.channels.filter((c) => !c.wants || c.wants({ fatal, databaseUnreachable }));
  if (channels.length === 0) return;

  const type = matching(entry.err?.type, /^[A-Za-z_$][\w$]{0,59}$/);
  const code = chain.map((e) => matching(e.code, /^[A-Za-z0-9_.-]{1,40}$/)).find(Boolean);
  const method = matching(entry.method, /^[A-Z]{3,10}$/);
  const url = typeof entry.url === "string" ? maskPath(entry.url) : undefined;
  const fingerprint = databaseUnreachable ? "database unreachable" : [msg, type, code, method, url].join("|");
  const key = createHash("sha256").update(fingerprint).digest("hex").slice(0, 32);

  const seen = s.seen.get(key) ?? { heldBack: 0 };
  s.seen.delete(key);
  s.seen.set(key, seen);
  while (s.seen.size > MAX_FINGERPRINTS) s.seen.delete(s.seen.keys().next().value!);

  s.sends = s.sends.filter((at) => isWithin(at, now, HOUR_MS));
  const silenced = seen.lastSent !== undefined && isWithin(seen.lastSent, now, REPEAT_SILENCE_MS);
  if (silenced || s.sends.length >= HOURLY_LIMIT + (fatal ? FATAL_EXTRA : 0)) {
    seen.heldBack++;
    return;
  }

  const title = databaseUnreachable
    ? "Agency OS: the database cannot be reached"
    : fatal
      ? "Agency OS: the server stopped because of an error"
      : "Agency OS: the server reported an error";
  const release = matching(process.env.RENDER_GIT_COMMIT?.slice(0, 7), /^[0-9a-f]{7}$/i);
  const frame = ownFrame(entry.err?.stack);
  const lines = [
    title,
    `Environment: ${process.env.NODE_ENV || "not set"}${release ? `, version ${release}` : ""}`,
    `Time: ${formatTime(now)}`,
    `Level: ${entry.level >= 60 ? "fatal" : "error"}`,
    `Message: ${msg}`,
    type || code ? `Error: ${[type, code && `code ${code}`].filter(Boolean).join(", ")}` : undefined,
    method || url ? `Request: ${[method, url].filter(Boolean).join(" ").slice(0, 200)}` : undefined,
    frame ? `Place: ${frame}` : undefined,
    seen.heldBack > 0 ? `Held back: ${seen.heldBack} more of the same error before this message.` : undefined,
  ];
  const ending = "\nDetails are in the server log.";
  const text = lines.filter(Boolean).join("\n").slice(0, MAX_ALERT_LENGTH - ending.length) + ending;

  seen.lastSent = now;
  seen.heldBack = 0;
  s.sends.push(now);
  writeState(s);
  const alert: ErrorAlert = { title, text, fatal, databaseUnreachable };
  for (const channel of channels) {
    // Started in a later step, so a channel that throws, or logs an error of its own, never runs inside the logger.
    const sending = Promise.resolve()
      .then(() => channel.send(alert))
      .then(() => {}, () => {})
      .finally(() => pending.delete(sending));
    pending.add(sending);
  }
}

/** A time in the future (the clock was set back, or a damaged state file) does not count. */
function isWithin(at: number, now: number, ms: number): boolean {
  return at <= now && now - at < ms;
}

function matching(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

/** The logged error and its causes, as lib/logSafeError wrote them. */
function errorChain(err: any): any[] {
  const chain: any[] = [];
  for (let e = err; e && typeof e === "object" && chain.length < 10; e = e.cause) chain.push(e);
  return chain;
}

/**
 * The log text, without anything that came from the error. pino copies err.message into the text when the caller gave
 * none, and that copy is the original one, before lib/logSafeError removed the values from it.
 */
function safeMessage(entry: any, chain: any[]): string {
  const msg = typeof entry.msg === "string" ? entry.msg : "";
  const fromError = chain.some((e) => {
    const message = typeof e.message === "string" ? e.message.replace(/\[value removed\]$/, "") : "";
    return message !== "" && (msg === message || (message.length >= 8 && msg.includes(message)));
  });
  if (!msg || fromError || msg.includes("Failed query")) return "Server error";
  // Cut here and not above: a cut text could no longer be recognised as a copy of a long error message.
  return msg
    .slice(0, MAX_CLEANED_LENGTH)
    .replace(/\?\S*=\S*/g, "")
    .replace(/[A-Za-z0-9_-]{24,}/g, (run: string) => (/\d/.test(run) ? "[removed]" : run))
    .replace(/\s+/g, " ")
    .slice(0, MAX_MESSAGE_LENGTH);
}

const NETWORK_CODES = new Set([
  "ECONNREFUSED", "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH",
]);
/** SQLSTATE class 08 (connection exception) and 57P0x (the database server is stopping or starting). */
const PG_CONNECTION_CODE = /^(08[0-9A-Z]{3}|57P0[0-9A-Z])$/;
/** Connection faults of node-postgres, and of the check in app.ts, that have no code ("timeout expired" is a single client, as in the migration). */
const DATABASE_TEXT = /database check timed out|timeout exceeded when trying to connect|Connection terminated|^timeout expired$/;
/** node-postgres in a stack. In the built server these paths need --enable-source-maps, which Render and Docker use. */
const DATABASE_DRIVER_FRAME = /node_modules[\\/]pg(-pool)?[\\/]/;

function isDatabaseUnreachable(entry: any, chain: any[]): boolean {
  const messages = chain.map((e) => String(e.message ?? ""));
  if (messages.some((m) => DATABASE_TEXT.test(m))) return true;
  if (chain.some((e) => typeof e.code === "string" && PG_CONNECTION_CODE.test(e.code))) return true;
  if (!chain.some((e) => NETWORK_CODES.has(e.code))) return false;
  // The same network codes come from a failed call to an outside service, so ask where the error was logged or made.
  // db.transaction() gives the plain network error, without "Failed query"; only its stack shows the database driver.
  return (
    chain.some((e) => typeof e.stack === "string" && DATABASE_DRIVER_FRAME.test(e.stack)) ||
    messages.some((m) => m.startsWith("Failed query")) ||
    entry.msg === "Readiness check failed" ||
    String(entry.msg).includes("database migration failed")
  );
}

/** "at name (file:line:column)" or "at file:line:column", where the file is a full path to a source file. */
const SOURCE_FRAME = /^at ([\w$#.<>[\] ]+ \()?(file:\/\/)?(\/?[A-Za-z]:)?[\\/][^()]*\.[cm]?[jt]sx?:\d+:\d+\)?$/;

/**
 * The first stack line in our own code. A line of a multi-line error message can also start with "at" (lib/logSafeError
 * keeps those), so only a line that names a source file counts.
 */
function ownFrame(stack: unknown): string | undefined {
  if (typeof stack !== "string") return undefined;
  const frame = stack
    .split("\n")
    .map((line) => line.trim())
    .find((line) => SOURCE_FRAME.test(line) && !/node_modules|node:/.test(line));
  return frame?.slice(0, 200);
}

function formatTime(at: number): string {
  const format = new Intl.DateTimeFormat("en-GB", { timeZone: IST.zone, dateStyle: "medium", timeStyle: "medium" });
  return `${format.format(at)} IST`;
}

/** The file keeps a server that crashes and restarts in a loop from sending one message per restart. */
function readState(s: State): void {
  if (!s.statePath) return;
  try {
    fs.mkdirSync(path.dirname(s.statePath), { recursive: true });
    const saved = JSON.parse(fs.readFileSync(s.statePath, "utf8"));
    const isTime = (at: unknown): at is number => typeof at === "number" && Number.isFinite(at);
    for (const [key, at] of Object.entries(saved.fingerprints ?? {}).slice(-MAX_FINGERPRINTS)) {
      if (isTime(at)) s.seen.set(key, { lastSent: at, heldBack: 0 });
    }
    if (Array.isArray(saved.sends)) s.sends = saved.sends.filter(isTime);
  } catch {
    // No file yet, or a damaged one: start with empty limits.
  }
}

function writeState(s: State): void {
  if (!s.statePath) return;
  try {
    const fingerprints = Object.fromEntries(
      [...s.seen].filter(([, seen]) => seen.lastSent !== undefined).map(([key, seen]) => [key, seen.lastSent]),
    );
    fs.writeFileSync(s.statePath, JSON.stringify({ fingerprints, sends: s.sends }));
  } catch {
    // The limits still work in memory.
  }
}
