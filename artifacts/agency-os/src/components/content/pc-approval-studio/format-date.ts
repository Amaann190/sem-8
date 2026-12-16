import { format } from "date-fns";
import { dateParts } from "./studio-logic";

/** Format a stored post date ("dd MMM" etc.) without ever throwing; "" when the value can't be read. */
export function formatPostDate(raw: unknown, pattern: string): string {
  const parts = dateParts(raw);
  if (!parts) return "";
  return format(new Date(parts.year, parts.month - 1, parts.day), pattern);
}

/** "MMM yyyy" style label of a "YYYY-MM" month key. */
export function formatMonthKey(key: string, pattern: string): string {
  const [y, m] = key.split("-").map(Number);
  if (!y || !m) return key;
  return format(new Date(y, m - 1, 1), pattern);
}
