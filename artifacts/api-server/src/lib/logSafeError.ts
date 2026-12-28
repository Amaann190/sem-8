// Errors as they are written to the logs. A failed database query carries its bound values (password hashes, bank
// details, PAN, salaries) in `params`, in its message and in its stack, and Postgres repeats values in `detail`.
// The logs keep what is needed to find the fault (SQL text, number of values, pg code, constraint, stack frames)
// and never the values.

const MAX_CAUSES = 5;
const KEPT_FIELDS = ["code", "status", "statusCode", "errno", "syscall", "severity", "schema", "table", "column", "constraint", "routine"] as const;

function safeMessage(err: any): string {
  if (typeof err.query === "string" && "params" in err) return `Failed query: ${err.query}`;
  const message = String(err.message ?? "");
  // Postgres "data exception" (class 22) messages end with the rejected value: invalid input syntax for type x: "value"
  if (typeof err.code === "string" && /^22/.test(err.code)) return message.replace(/: ".*$/s, ": [value removed]");
  return message;
}

/** The "at ..." lines only: the first lines of a stack repeat the message. */
function stackFrames(err: any): string | undefined {
  if (typeof err.stack !== "string") return undefined;
  return err.stack.split("\n").filter((line: string) => /^\s+at /.test(line)).join("\n");
}

export function serializeError(err: unknown, depth = 0): unknown {
  if (!(err instanceof Error)) return err;
  const e = err as any;
  const out: Record<string, unknown> = { type: e.constructor?.name || e.name, message: safeMessage(e), stack: stackFrames(e) };
  if (Array.isArray(e.params)) out.paramCount = e.params.length;
  for (const key of KEPT_FIELDS) if (e[key] !== undefined) out[key] = e[key];
  if (e.cause instanceof Error && depth < MAX_CAUSES) out.cause = serializeError(e.cause, depth + 1);
  return out;
}

/** pino `formatters.log`: cleans every error in a log entry, whatever key it was logged under (err, tErr, cause...). */
export function cleanLogErrors(entry: Record<string, unknown>): Record<string, unknown> {
  if (!Object.values(entry).some((value) => value instanceof Error)) return entry;
  return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, serializeError(value)]));
}
