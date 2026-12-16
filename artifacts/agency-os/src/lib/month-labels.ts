/** Month-key ("YYYY-MM") labels. Pure calendar arithmetic (UTC fields), so no time zone can shift the month. */

/** "December 2026" (or the short form "Dec 2026") for a "YYYY-MM" key; the key itself when it is not valid. */
export function monthLabel(month: string, style: "long" | "short" = "long"): string {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) return month;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleDateString("en-US", {
    month: style,
    year: "numeric",
    timeZone: "UTC",
  });
}

/** The month after a "YYYY-MM" key, as "YYYY-MM". */
export function nextMonthKey(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "1 Jan 2027": the first day of the month after a "YYYY-MM" key. */
export function firstDayOfNextMonthLabel(month: string): string {
  const next = nextMonthKey(month);
  return new Date(Date.UTC(Number(next.slice(0, 4)), Number(next.slice(5)) - 1, 1)).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}
