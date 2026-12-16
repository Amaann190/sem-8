import { STATUS_CONFIG } from "../content-constants";
import { statusLabel } from "./studio-logic";

const EXTRA: Record<string, string> = {
  SCHEDULING: "bg-cyan-100 text-cyan-700 dark:bg-cyan-900/40 dark:text-cyan-300",
  POSTED: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300",
};

/** Badge label + classes for any status, including SCHEDULING / POSTED which STATUS_CONFIG does not list. */
export function statusBadge(status?: string | null): { label: string; className: string } {
  const key = status || "IDEA";
  const known = STATUS_CONFIG[key];
  if (known) return known;
  return { label: statusLabel(key), className: EXTRA[key] ?? STATUS_CONFIG.IDEA.className };
}
