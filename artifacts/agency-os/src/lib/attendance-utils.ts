import { istParts } from "@/lib/ist";
import { csvCell } from "@/lib/pdf-utils";

/** The fields of an attendance row the screen and the CSV export read (matches the generated `Attendance`). */
export interface AttendanceRow {
  id?: string;
  userId?: string;
  userName?: string | null;
  date?: string | null;
  checkInAt?: string | null;
  checkOutAt?: string | null;
  breakDurationMin?: number | null;
  breakStatus?: string | null;
  overtimeCheckInAt?: string | null;
  overtimeCheckOutAt?: string | null;
  status?: string | null;
  isLate?: boolean | null;
}

export function durationMs(startStr?: string | null, endStr?: string | null): number {
  if (!startStr || !endStr) return 0;
  const ms = new Date(endStr).getTime() - new Date(startStr).getTime();
  return Number.isFinite(ms) ? Math.max(0, ms) : 0;
}

/** Regular shift time minus breaks (overtime is NOT included). */
export function netWorkingMs(r: Pick<AttendanceRow, "checkInAt" | "checkOutAt" | "breakDurationMin">): number {
  if (!r.checkInAt || !r.checkOutAt) return 0;
  return Math.max(0, durationMs(r.checkInAt, r.checkOutAt) - (r.breakDurationMin ?? 0) * 60000);
}

export function overtimeMs(r: Pick<AttendanceRow, "overtimeCheckInAt" | "overtimeCheckOutAt">): number {
  return durationMs(r.overtimeCheckInAt, r.overtimeCheckOutAt);
}

/** "3h 05m", or "—" when there is nothing to show. */
export function formatDuration(ms: number): string {
  const totalMin = Math.floor(ms / 60000);
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs === 0 && mins === 0) return "—";
  return `${hrs}h ${mins}m`;
}

/** "HH:mm" of an instant in IST ("" when missing). */
export function istTime(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const p = istParts(d);
  return `${p.hour}:${p.minute}`;
}

export const ATTENDANCE_CSV_HEADERS = [
  "Date",
  "Employee",
  "Status",
  "Late",
  "Check In",
  "Check Out",
  "Break (mins)",
  "Overtime Window",
  "Net Working Hours (excl. overtime)",
  "Overtime Hours",
  "Total Hours (incl. overtime)",
] as const;

const hoursDecimal = (ms: number) => (ms > 0 ? (ms / 3_600_000).toFixed(2) : "0.00");

/** One export row (plain values, not yet quoted). Pure so it can be unit tested. */
export function buildAttendanceCsvRow(r: AttendanceRow): (string | number)[] {
  const net = netWorkingMs(r);
  const ot = overtimeMs(r);
  let otWindow = "";
  if (r.overtimeCheckInAt) {
    otWindow = `${istTime(r.overtimeCheckInAt)} - ${r.overtimeCheckOutAt ? istTime(r.overtimeCheckOutAt) : "Working"}`;
  }
  const status = (r.status || "PRESENT").toUpperCase();
  return [
    r.date ?? (r.checkInAt ? new Date(r.checkInAt).toISOString().slice(0, 10) : ""),
    r.userName || "Unknown",
    status,
    r.isLate && status !== "ABSENT" ? "Yes" : "No",
    istTime(r.checkInAt),
    istTime(r.checkOutAt),
    r.breakDurationMin ?? 0,
    otWindow,
    hoursDecimal(net),
    hoursDecimal(ot),
    hoursDecimal(net + ot),
  ];
}

/** The whole CSV text (headers + rows, every cell quoted and formula-neutralised). */
export function buildAttendanceCsv(records: AttendanceRow[]): string {
  return [ATTENDANCE_CSV_HEADERS as readonly string[], ...records.map(buildAttendanceCsvRow)]
    .map((row) => row.map(csvCell).join(","))
    .join("\n");
}

/** Monthly counts for the employee summary. A half day counts as 0.5 present, never as a full day. */
export function summariseAttendance(records: AttendanceRow[]) {
  let present = 0;
  let halfDays = 0;
  let absent = 0;
  let leave = 0;
  let late = 0;
  let workMs = 0;
  for (const r of records) {
    const status = (r.status || "PRESENT").toUpperCase();
    if (status === "PRESENT") present += 1;
    else if (status === "HALF_DAY") halfDays += 1;
    else if (status === "ABSENT") absent += 1;
    else if (status === "ON_LEAVE") leave += 1;
    if (r.isLate && status !== "ABSENT") late += 1;
    workMs += netWorkingMs(r) + overtimeMs(r);
  }
  return { presentDays: present + halfDays * 0.5, fullDays: present, halfDays, absent, leave, late, workMs };
}
