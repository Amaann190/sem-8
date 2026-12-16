/**
 * GST periods. The API takes `YYYY-MM` (one calendar month) or `YYYY-Qn` where YYYY is the START year of the
 * Indian financial year (Apr-Mar): Q1 = Apr-Jun, Q2 = Jul-Sep, Q3 = Oct-Dec, Q4 = Jan-Mar of the next year.
 * So `2026-Q1` is Apr-Jun 2026 and `2026-Q4` is Jan-Mar 2027.
 */

/** Start year of the financial year that contains the given date (Jan-Mar belong to the previous year's FY). */
export function financialYearStart(d: Date = new Date()): number {
  return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
}

/** Quarter (1-4) of the financial year that contains the given date. */
export function financialQuarterOf(d: Date = new Date()): number {
  const m = d.getMonth(); // 0 = Jan
  return Math.floor(((m - 3 + 12) % 12) / 3) + 1;
}

export function fyLabel(startYear: number): string {
  return `FY${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
}

const QUARTER_MONTHS = ["Apr-Jun", "Jul-Sep", "Oct-Dec", "Jan-Mar"];

/** "Q1 FY2026-27" */
export function quarterLabel(startYear: number, quarter: number): string {
  return `Q${quarter} ${fyLabel(startYear)}`;
}

/** "Apr-Jun 2026" */
export function quarterRange(startYear: number, quarter: number): string {
  const year = quarter === 4 ? startYear + 1 : startYear;
  return `${QUARTER_MONTHS[quarter - 1]} ${year}`;
}

export function quarterParam(startYear: number, quarter: number): string {
  return `${startYear}-Q${quarter}`;
}

/** Human label for a `period` value returned by or sent to the API. */
export function describePeriod(period: string | undefined | null): string {
  if (!period) return "";
  const q = period.match(/^(\d{4})-Q([1-4])$/i);
  if (q) return `${quarterLabel(Number(q[1]), Number(q[2]))} (${quarterRange(Number(q[1]), Number(q[2]))})`;
  const m = period.match(/^(\d{4})-(\d{2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" });
  return period;
}
