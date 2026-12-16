/**
 * Targeted cache invalidation after a write (Phase 6, 4.15).
 *
 * Before, every successful write called `queryClient.invalidateQueries()` with no filter, so every mounted
 * query refetched (a dashboard with a dozen queries meant a dozen requests per save). Now a write names the
 * resource it touched (`/api/invoices/123/payments` or the generated operation `recordInvoicePayment`) and
 * only the cached queries that belong to that resource, plus the few that are derived from it (dashboards,
 * summaries), are refetched. If nothing in the cache matches the resource at all we fall back to refetching
 * everything, so a write can never leave the screen stale because of a naming gap.
 *
 * Pure functions, no React: unit-tested in tests/unit/query-invalidation.test.ts.
 */
import type { QueryClient, QueryKey } from "@tanstack/react-query";

/** Resources whose numbers feed other screens: a write to the key refreshes the listed tokens too. */
const RELATED: Readonly<Record<string, readonly string[]>> = {
  tasks: ["dashboard", "workload", "projects", "subproject", "performance", "daily-ops"],
  projects: ["dashboard", "workload", "subproject", "milestone"],
  clients: ["dashboard", "portal"],
  leads: ["dashboard", "sales", "clients"],
  sales: ["leads", "dashboard"],
  invoices: ["dashboard", "revenue", "gst", "payment", "clients", "financial", "excel"],
  payments: ["invoices", "dashboard", "revenue", "gst", "financial"],
  quotations: ["invoices", "dashboard"],
  "purchase-orders": ["gst", "vendors", "expenses"],
  expenses: ["expenses-summary", "payroll", "dashboard"],
  attendance: ["payroll", "dashboard", "overtime"],
  leaves: ["attendance", "payroll", "dashboard", "leave-balance"],
  payroll: ["attendance", "leaves"],
  content: ["dashboard", "approvals", "client-content", "calendar"],
  approvals: ["content", "dashboard"],
  "work-reports": ["dashboard", "performance"],
  meetings: ["dashboard", "notifications"],
  notifications: [],
  settings: ["company", "settings"],
};

const VERBS = [
  "create", "update", "delete", "remove", "add", "approve", "reject", "cancel", "convert", "record", "reverse",
  "generate", "recalculate", "rotate", "close", "revive", "complete", "override", "notify", "receive", "reimburse",
  "finalize", "reopen", "mark", "clear", "send", "decide", "delegate", "batch", "check", "auto", "regenerate",
  "handoff", "pin", "internal", "client", "final", "publish", "verify", "submit", "review", "request", "archive",
  "restore", "upload", "export", "start", "stop", "end", "log", "process", "set", "run", "test", "deliver",
  "rollback", "recompute", "evaluate", "reassign", "ignite", "accept", "upsert", "all",
];

function kebab(words: string[]): string {
  return words.map((w) => w.toLowerCase()).join("-");
}

function singular(token: string): string {
  return token.length > 3 && token.endsWith("s") ? token.slice(0, -1) : token;
}

/** `/api/invoices/123/payments?x=1` -> `invoices`. `/api/v1/` is skipped. */
export function resourceFromUrl(url: string): string | null {
  const path = url.split("?")[0].split("#")[0];
  const m = path.match(/\/api\/(?:v1\/)?([a-z0-9-]+)/i);
  return m ? m[1].toLowerCase() : null;
}

/** `recordInvoicePayment` -> ["invoice-payment", "invoice"]; `createClient` -> ["client"]. */
export function resourceFromOperation(operationId: string): string[] {
  const words = operationId.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(" ").filter(Boolean);
  let i = 0;
  while (i < words.length - 1 && VERBS.includes(words[i].toLowerCase())) i++;
  const noun = words.slice(i);
  if (noun.length === 0) return [];
  const out = [kebab(noun)];
  if (noun.length > 1) out.push(kebab(noun.slice(0, 1)));
  return out;
}

/** Tokens to look for in a query key for a write that touched `resources` (own tokens + related ones). */
export function tokensFor(resources: readonly string[]): string[] {
  const out = new Set<string>();
  for (const r of resources) {
    out.add(singular(r));
    const related = RELATED[r] ?? RELATED[`${singular(r)}s`] ?? [];
    related.forEach((t) => out.add(t));
  }
  return [...out];
}

function keyText(key: QueryKey): string {
  try {
    return JSON.stringify(key).toLowerCase();
  } catch {
    return "";
  }
}

export function keyMatches(key: QueryKey, tokens: readonly string[]): boolean {
  const text = keyText(key);
  return tokens.some((t) => text.includes(t));
}

/** Refetch only the queries that belong to `resources`; every query if none do. */
export function invalidateResources(qc: QueryClient, resources: readonly string[]): void {
  const tokens = tokensFor(resources);
  if (tokens.length === 0 || resources.includes("*")) {
    void qc.invalidateQueries();
    return;
  }
  const anyCached = qc.getQueryCache().getAll().some((q) => keyMatches(q.queryKey, tokens));
  if (!anyCached) {
    void qc.invalidateQueries();
    return;
  }
  void qc.invalidateQueries({ predicate: (q) => keyMatches(q.queryKey, tokens) });
}
