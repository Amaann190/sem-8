import { currentMonthIST } from "@/lib/ist";

/** First day of a "YYYY-MM" month as a local Date (the month grid only uses year, month and day numbers). */
export function monthKeyToDate(key: string): Date {
  const [y, m] = key.split("-").map(Number);
  return new Date(y, (m || 1) - 1, 1);
}

/** The current IST month as a Date on the 1st (so "this month" never depends on the browser's zone). */
export function startOfMonthIST(): Date {
  return monthKeyToDate(currentMonthIST());
}
