import type { Request, Response } from "express";
import { db } from "@workspace/db";
import { sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { createError } from "../middleware/errorHandler";

export interface PageParams {
  limit: number;
  offset: number;
  /** True when the caller sent `limit`, `offset` or `page`. */
  requested: boolean;
}

export interface PageOptions {
  /** Used when the caller sends no page parameters. `null` keeps the old "return everything" behaviour. */
  defaultLimit?: number | null;
  /** Hard upper bound for `limit`. */
  maxLimit?: number;
}

function intParam(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(Array.isArray(value) ? value[0] : value);
  if (!Number.isInteger(n) || n < 0) throw createError(`${name} must be a non-negative whole number`, 400, "INVALID_PAGINATION", name);
  return n;
}

/**
 * Reads `limit`, `offset` (or 1-based `page`) from the query. Without any of them the response stays as it was
 * before pagination existed (`defaultLimit: null`) or is capped at `defaultLimit`. `limit` is always clamped to
 * `maxLimit`, so a caller can never ask for an unbounded page.
 */
export function parsePagination(req: Request, opts: PageOptions = {}): PageParams {
  const maxLimit = opts.maxLimit ?? 500;
  const limitIn = intParam(req.query.limit, "limit");
  const offsetIn = intParam(req.query.offset, "offset");
  const pageIn = intParam(req.query.page, "page");
  const requested = limitIn !== undefined || offsetIn !== undefined || pageIn !== undefined;

  const base = limitIn ?? (opts.defaultLimit === undefined ? maxLimit : opts.defaultLimit);
  if (base === null) return { limit: Number.MAX_SAFE_INTEGER, offset: 0, requested };
  const limit = Math.min(Math.max(base, 1), maxLimit);
  const offset = offsetIn ?? (pageIn !== undefined && pageIn > 0 ? (pageIn - 1) * limit : 0);
  return { limit, offset, requested };
}

/** Sets `X-Total-Count` (and exposes it to browsers) so a list stays an array and still reports its size. */
export function setTotalCount(res: Response, total: number): void {
  res.setHeader("X-Total-Count", String(total));
  const exposed = String(res.getHeader("Access-Control-Expose-Headers") || "");
  if (!/x-total-count/i.test(exposed)) {
    res.setHeader("Access-Control-Expose-Headers", exposed ? `${exposed}, X-Total-Count` : "X-Total-Count");
  }
}

/** Applies a page to an already-loaded array (only for small, bounded lists). */
export function sliceForPage<T>(rows: T[], page: PageParams): T[] {
  if (page.limit === Number.MAX_SAFE_INTEGER && page.offset === 0) return rows;
  return rows.slice(page.offset, page.offset + page.limit);
}

/** Largest page any list endpoint hands out. */
export const MAX_PAGE_SIZE = 200;

/** Opt-in paging used by the list endpoints: no page parameter keeps the old "everything" response. */
export function parseOptInPage(req: Request): PageParams {
  return parsePagination(req, { defaultLimit: null, maxLimit: MAX_PAGE_SIZE });
}

/** `count(*)` of a table under a filter, for X-Total-Count when a page was requested. */
export async function countWhere(table: PgTable, where?: SQL): Promise<number> {
  const query = db.select({ total: sql<number>`count(*)::int` }).from(table as any);
  const [row] = await (where ? query.where(where) : query);
  return Number((row as { total?: number } | undefined)?.total ?? 0);
}
