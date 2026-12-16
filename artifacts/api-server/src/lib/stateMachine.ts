import { createError } from "../middleware/errorHandler";

/** `{ FROM: ["TO", ...] }`: the only moves a status may make. A status missing from the map is terminal. */
export type TransitionTable<S extends string = string> = Readonly<Record<S, readonly S[]>>;

export function canTransition<S extends string>(table: TransitionTable<S>, from: S | null | undefined, to: S): boolean {
  if (from === to) return true;
  const allowed = from ? table[from] : undefined;
  return Boolean(allowed && allowed.includes(to));
}

/**
 * Throws 409 `INVALID_TRANSITION` unless `from -> to` is an allowed move. Staying in the same status is allowed
 * (a no-op edit), so an update that does not change the status never trips the check.
 */
export function assertTransition<S extends string>(
  table: TransitionTable<S>,
  from: S | null | undefined,
  to: S,
  entity = "item",
): void {
  if (canTransition(table, from, to)) return;
  throw createError(
    `A ${entity} cannot move from ${from ?? "(none)"} to ${to}`,
    409,
    "INVALID_TRANSITION",
    "status",
    { from: from ?? null, to, allowed: from ? [...(table[from] ?? [])] : [] },
  );
}

/** 400 unless `value` is one of `allowed`. Returns the narrowed value. */
export function assertOneOf<S extends string>(value: unknown, allowed: readonly S[], field: string): S {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw createError(`${field} must be one of: ${allowed.join(", ")}`, 400, "INVALID_VALUE", field);
  }
  return value as S;
}
