/**
 * Business dates are India dates (the agency runs on IST), whatever timezone the server is in.
 * `new Date().toISOString().slice(0, 10)` is the UTC date: between 00:00 and 05:30 IST it is still "yesterday".
 * Use these helpers instead (review 5.2-12).
 */
const IST_ZONE = "Asia/Kolkata";
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

const dateFormat = new Intl.DateTimeFormat("en-CA", { timeZone: IST_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** The IST calendar date (YYYY-MM-DD) of an instant. */
export function istDate(at: Date | string | number = new Date()): string {
  const d = at instanceof Date ? at : new Date(at);
  return dateFormat.format(d);
}

/** Today's date in IST. */
export function todayIST(now: Date = new Date()): string {
  return istDate(now);
}

/** The IST month (YYYY-MM) of an instant, default the current month. */
export function monthIST(at: Date | string | number = new Date()): string {
  return istDate(at).slice(0, 7);
}

/** Adds whole days to a YYYY-MM-DD string (calendar arithmetic, no timezone involved). */
export function addDays(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Tomorrow in IST. */
export function tomorrowIST(now: Date = new Date()): string {
  return addDays(todayIST(now), 1);
}

/** The instant at which an IST calendar day starts (00:00 IST). */
export function startOfDayIST(dateStr: string): Date {
  return new Date(`${dateStr}T00:00:00+05:30`);
}

/** Today's date in a given IANA zone; falls back to IST when the zone is empty. Throws RangeError for a bad zone. */
export function todayInZone(zone: string | undefined | null, now: Date = new Date()): string {
  if (!zone) return todayIST(now);
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** True for an IANA timezone name the runtime knows ("Asia/Kolkata", "UTC", ...). */
export function isValidTimeZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const IST = { zone: IST_ZONE, offsetMs: IST_OFFSET_MS } as const;
