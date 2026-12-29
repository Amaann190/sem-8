import { istTime } from "@/lib/attendance-utils";

/** One day of attendance as the corrections API sends it. */
export interface DayValues {
  status: string;
  checkInAt: string | null;
  checkOutAt: string | null;
  isLate?: boolean;
  overtimeMin?: number;
  overtimeStatus?: string | null;
}

export type OvertimeReview = "NEEDED" | "REMOVED" | null;

export interface ReturnedLeaveDay {
  type: string;
  daysReturned: number;
}

/** What approving a pending request would do now. */
export interface CorrectionPreview {
  /** Why approving would be refused; null when it would work. */
  blocked: string | null;
  after: DayValues | null;
  overtimeReview: OvertimeReview;
  returnedLeave: ReturnedLeaveDay | null;
}

/** The parts of the answer to a direct correction or an approval that the user is told about. */
export interface CorrectionResult {
  after?: DayValues | null;
  overtimeReview?: OvertimeReview;
  returnedLeave?: ReturnedLeaveDay | null;
}

export const DAY_STATUS: Record<string, string> = { PRESENT: "Present", HALF_DAY: "Half day", ABSENT: "Absent", ON_LEAVE: "On leave" };

const sentences = (...parts: Array<string | null | false | undefined>) => parts.filter(Boolean).join(" ");

const timesText = (checkIn: string | null, checkOut: string | null) =>
  [checkIn ? `in ${istTime(checkIn)}` : null, checkOut ? `out ${istTime(checkOut)}` : null];

/** The day as recorded, for the table. */
export function dayText(day: DayValues | null): string {
  if (!day) return "Nothing recorded";
  const times = day.checkInAt ? ` ${istTime(day.checkInAt)} - ${day.checkOutAt ? istTime(day.checkOutAt) : "no check-out"}` : "";
  return `${DAY_STATUS[day.status] ?? day.status}${times}`;
}

/** What was asked for. */
export function askedText(r: { requestedCheckInAt: string | null; requestedCheckOutAt: string | null; requestedStatus: string | null }): string {
  return [
    r.requestedStatus ? DAY_STATUS[r.requestedStatus] ?? r.requestedStatus : null,
    ...timesText(r.requestedCheckInAt, r.requestedCheckOutAt),
  ].filter(Boolean).join(", ");
}

function overtimeText(after: DayValues | null | undefined, review: OvertimeReview | undefined): string | null {
  if (review === "NEEDED") return "The approved overtime of that day needs a new review before it is paid.";
  if (review === "REMOVED") return "The approved overtime of that day is removed.";
  return after?.overtimeStatus === "PENDING" && (after.overtimeMin ?? 0) > 0 ? `${after.overtimeMin} min of overtime wait for review.` : null;
}

function leaveDayText(leave: ReturnedLeaveDay, after: DayValues): string {
  const day = "It is a day of leave now; that leave day is cancelled";
  if (leave.type === "UNPAID") return `${day} and ${after.status === "HALF_DAY" ? "half the day" : "the day"} is paid.`;
  return leave.daysReturned > 0 ? `${day} and the day goes back to the balance.` : `${day}.`;
}

/** What approving does, for the question before it. */
export function previewText(preview: CorrectionPreview & { after: DayValues }): string {
  const { after } = preview;
  const day = [DAY_STATUS[after.status] ?? after.status, ...timesText(after.checkInAt, after.checkOutAt), after.isLate && after.status !== "ABSENT" ? "marked late" : null];
  return sentences(
    `The day changes to: ${day.filter(Boolean).join(", ")}.`,
    overtimeText(after, preview.overtimeReview),
    preview.returnedLeave && leaveDayText(preview.returnedLeave, after),
  );
}

const RESULT: Record<string, string> = { PRESENT: "The day counts as present.", HALF_DAY: "The day counts as a half day.", ABSENT: "The day counts as absent." };

/** What a correction did, for the message after it. */
export function resultText(done: string, result: CorrectionResult | undefined): string {
  return sentences(
    done,
    result?.after && RESULT[result.after.status],
    overtimeText(result?.after, result?.overtimeReview),
    result?.returnedLeave && "It is no longer a leave day.",
  );
}
