import type { Permission } from "@workspace/permissions";

// Marks a middleware with the access rule it enforces, so a test can walk the routers and compare
// each route with the route access table. The mark never changes what the middleware does.
// Do not import ./auth here: auth.ts imports this file.

export type CheckName =
  | "root"
  | "payrollManager"
  | "overtimeApprover"
  | "dailyOpsManager"
  | "meetingsSection"
  | "aiManager";

export type GuardMeta =
  | { kind: "auth" }
  | { kind: "permission"; anyOf: readonly Permission[] }
  // `except` lists routes the check lets through, such as "GET /:id", relative to the router it is used on.
  | { kind: "check"; name: CheckName; except?: readonly string[] }
  // Not an access rule: body validation, a rate limiter, a loader.
  // `schema` is the zod schema a validator checks with (see middleware/validate.ts).
  | { kind: "helper"; name: string; schema?: unknown };

const GUARD_KEY: unique symbol = Symbol.for("agencyos.guard");

/** Marks `handler` and returns the same function. A second call replaces the first mark. */
export function tagGuard<T extends (...args: never[]) => unknown>(handler: T, meta: GuardMeta): T {
  Object.defineProperty(handler, GUARD_KEY, {
    value: meta,
    enumerable: false, // keeps the mark out of logs and spreads
    configurable: true, // lets a later call replace it
    writable: false,
  });
  return handler;
}

/** The mark set by `tagGuard`, or undefined for anything that has none. */
export function guardOf(handler: unknown): GuardMeta | undefined {
  if (typeof handler !== "function") return undefined;
  return (handler as { [GUARD_KEY]?: GuardMeta })[GUARD_KEY];
}
