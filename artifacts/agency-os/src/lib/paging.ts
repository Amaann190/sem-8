/**
 * Pure helpers for paged lists (Phase 6 follow-up, FB-07 / B-33).
 *
 * The list endpoints take an opt-in `?limit=&offset=` (at most 200) and always answer with the whole result size in
 * the `X-Total-Count` header. No React in here: unit-tested in tests/unit/paging-and-reset.test.ts.
 */

/** Rows shown per page in every paged table. */
export const PAGE_SIZE = 50;
/** Largest page the API hands out; "load everything" mode fetches in steps of this size. */
export const MAX_API_PAGE = 200;

export type ListParams = Record<string, string | number | boolean | null | undefined>;

/** `/api/clients` + `{search:"a b", limit:50}` -> `/api/clients?search=a%20b&limit=50`. Empty values are dropped. */
export function buildListUrl(path: string, params: ListParams = {}): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    qs.set(k, String(v));
  }
  const text = qs.toString();
  if (!text) return path;
  return `${path}${path.includes("?") ? "&" : "?"}${text}`;
}

/** Value of `X-Total-Count`, or `fallback` when the header is missing or not a whole number. */
export function parseTotalCount(value: string | null | undefined, fallback: number): number {
  if (value === null || value === undefined || value.trim() === "") return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

/** Number of pages for `total` rows (at least 1, so an empty list still has "page 1 of 1"). */
export function pageCount(total: number, pageSize = PAGE_SIZE): number {
  if (!Number.isFinite(total) || total <= 0) return 1;
  return Math.max(1, Math.ceil(total / pageSize));
}

/** Keeps `page` inside 1..pageCount (a deleted last row can leave the user on a page that no longer exists). */
export function clampPage(page: number, total: number, pageSize = PAGE_SIZE): number {
  if (!Number.isFinite(page) || page < 1) return 1;
  return Math.min(Math.floor(page), pageCount(total, pageSize));
}

/** The rows of one page of an already-loaded array (client-side paging). */
export function paginate<T>(rows: readonly T[], page: number, pageSize = PAGE_SIZE): T[] {
  const p = clampPage(page, rows.length, pageSize);
  return rows.slice((p - 1) * pageSize, p * pageSize);
}

/** "1-50 of 120" style range for the footer ("0 of 0" when empty). */
export function pageRange(page: number, total: number, pageSize = PAGE_SIZE): { from: number; to: number } {
  if (total <= 0) return { from: 0, to: 0 };
  const p = clampPage(page, total, pageSize);
  return { from: (p - 1) * pageSize + 1, to: Math.min(total, p * pageSize) };
}
