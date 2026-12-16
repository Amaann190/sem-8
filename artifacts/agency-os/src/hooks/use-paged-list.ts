/**
 * Paged list loading for the long list screens (Phase 6 follow-up, FB-07 / B-33).
 *
 *  - `server` mode (default): one request per page (`?limit=50&offset=...`); `total` comes from `X-Total-Count`.
 *    Use it when every filter on the screen is sent to the server as a query parameter.
 *  - `all` mode: the screen filters, sorts or counts in the browser (status tabs, computed filters, stat cards), so
 *    it needs every row. The rows are still fetched through the same paged endpoint in steps of 200 (no single
 *    huge response) and the screen pages them locally with `paginate`.
 *
 * Query keys start with the API path (`["/api/clients", ...]`), so `invalidateQueries({queryKey:[path]})` and the
 * targeted invalidation in `query-invalidation.ts` keep working.
 */
import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { apiFetch, errorFromResponse } from "@/lib/api-fetch";
import { buildListUrl, MAX_API_PAGE, PAGE_SIZE, parseTotalCount, type ListParams } from "@/lib/paging";

const EMPTY: never[] = [];

export interface ListPage<T> {
  items: T[];
  total: number;
}

async function fetchPage<T>(path: string, params: ListParams, limit: number, offset: number, signal?: AbortSignal): Promise<ListPage<T>> {
  const res = await apiFetch(buildListUrl(path, { ...params, limit, offset }), { signal });
  if (!res.ok) throw await errorFromResponse(res);
  const rows = (await res.json()) as T[];
  const items = Array.isArray(rows) ? rows : [];
  return { items, total: parseTotalCount(res.headers.get("X-Total-Count"), offset + items.length) };
}

/** Every row, fetched 200 at a time. Stops at the reported total or on a short page. */
export async function fetchAllPages<T>(path: string, params: ListParams = {}, signal?: AbortSignal): Promise<ListPage<T>> {
  const out: T[] = [];
  let total = 0;
  for (let guard = 0; guard < 500; guard++) {
    const page = await fetchPage<T>(path, params, MAX_API_PAGE, out.length, signal);
    total = page.total;
    out.push(...page.items);
    if (page.items.length < MAX_API_PAGE || out.length >= total) break;
  }
  return { items: out, total: Math.max(total, out.length) };
}

export interface UsePagedListOptions {
  /** Query-string filters the server understands (`search`, `status`, `clientId`...). */
  params?: ListParams;
  /** 1-based page (server mode). */
  page?: number;
  pageSize?: number;
  /** Fetch every row (see the file comment). */
  all?: boolean;
  enabled?: boolean;
}

export function usePagedList<T>(path: string, options: UsePagedListOptions = {}) {
  const { params = {}, page = 1, pageSize = PAGE_SIZE, all = false, enabled = true } = options;
  const query = useQuery<ListPage<T>>({
    queryKey: all ? [path, params, "all"] : [path, params, { page, pageSize }],
    queryFn: ({ signal }) =>
      all
        ? fetchAllPages<T>(path, params, signal)
        : fetchPage<T>(path, params, pageSize, (Math.max(1, page) - 1) * pageSize, signal),
    enabled,
    placeholderData: keepPreviousData,
  });
  return {
    items: query.data?.items ?? (EMPTY as T[]),
    total: query.data?.total ?? 0,
    isLoading: query.isLoading,
    isError: query.isError,
    error: query.error,
    isFetching: query.isFetching,
    refetch: query.refetch,
    /** True while the previous page is still on screen because the next one is loading. */
    isPageChanging: query.isPlaceholderData,
  };
}

/**
 * Current page that jumps back to 1 whenever `resetKey` changes (a new search or filter), so a filter never
 * leaves the user on a page that does not exist.
 */
export function usePageState(resetKey: string): [number, (page: number) => void] {
  const [page, setPage] = useState(1);
  const lastKey = useRef(resetKey);
  useEffect(() => {
    if (lastKey.current !== resetKey) {
      lastKey.current = resetKey;
      setPage(1);
    }
  }, [resetKey]);
  return [page, setPage];
}
