import type { Context } from "./context";
import { PEOPLE } from "./people";
import { addDays, datesBetween, istInstant, monthStart, weekday } from "./values";

/** Dates of the attendance history: the whole previous month (payroll needs it) and at least the last 45 days, up to yesterday. */
export function attendanceRange(today: string): { start: string; end: string } {
  const previous = monthStart(today, -1);
  const back45 = addDays(today, -45);
  return { start: previous < back45 ? previous : back45, end: addDays(today, -1) };
}

async function workingDays(ctx: Context, start: string, end: string): Promise<string[]> {
  const { rows } = await ctx.pool.query("SELECT date::text AS date FROM holidays");
  const holidays = new Set(rows.map((r) => r.date as string));
  return datesBetween(start, end).filter((d) => weekday(d) !== 0 && weekday(d) !== 6 && !holidays.has(d));
}

export async function seedHolidays(ctx: Context): Promise<void> {
  const hr = ctx.as("hr");
  const { rows } = await ctx.pool.query("SELECT date::text AS date FROM holidays");
  const taken = new Set(rows.map((r) => r.date as string));
  const free = (from: string) => {
    let d = from;
    while (taken.has(d) || weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
    taken.add(d);
    return d;
  };
  await hr.post("/holidays", { name: "Agency Foundation Day", date: free(addDays(monthStart(ctx.today, -1), 11)), type: "COMPANY", isPaid: true });
  await hr.post("/holidays", { name: "Team Offsite", date: free(addDays(ctx.today, 18)), type: "COMPANY", isPaid: true });
}

/** Which of the past working days (as an index) is the designer's approved leave. */
const DESIGNER_LEAVE = 6;

/**
 * The day of the correction that waits for a decision: the newest working day outside the previous month, because
 * payroll closes that month and the request could then not be approved. In the first days of a month that is a day
 * before the payroll month. Never the designer's leave day: it has no check-in to correct.
 */
export function openCorrectionDay(days: string[], today: string): string {
  const payrollMonth = monthStart(today, -1).slice(0, 7);
  const day = days.filter((d, i) => d.slice(0, 7) !== payrollMonth && i !== DESIGNER_LEAVE).at(-1);
  if (!day) throw new Error("No working day is left for the open attendance correction.");
  return day;
}

/** Leave requests go through the API; approving one also writes the "on leave" attendance rows. */
export async function seedLeaves(ctx: Context): Promise<void> {
  const { start, end } = attendanceRange(ctx.today);
  const past = await workingDays(ctx, start, end);
  const future = await workingDays(ctx, addDays(ctx.today, 3), addDays(ctx.today, 45));
  const requests: Array<[string, string, string, string, "APPROVED" | "REJECTED" | "PENDING" | "CANCELLED"]> = [
    ["designer", "CASUAL", past[DESIGNER_LEAVE], "Family function", "APPROVED"],
    ["developer", "SICK", past[13], "Fever", "APPROVED"],
    ["am", "EARNED", past[past.length - 4], "Personal trip", "APPROVED"],
    ["custom", "UNPAID", past[9], "Personal work", "APPROVED"],
    ["editor", "CASUAL", past[16], "Short notice trip", "REJECTED"],
    ["strategist", "CASUAL", future[2], "Cousin's wedding", "PENDING"],
    ["videographer", "EARNED", future[5], "Trek", "PENDING"],
    ["sales", "SICK", future[0], "Planned check-up", "PENDING"],
    ["pc", "CASUAL", future[8], "Moving house", "CANCELLED"],
  ];
  for (const [who, type, day, reason, end] of requests) {
    const leave = await ctx.as(who).post("/leaves", { type, startDate: day, endDate: day, reason });
    if (end === "APPROVED" || end === "CANCELLED") await ctx.as("hr").post(`/leaves/${leave.id}/approve`);
    if (end === "CANCELLED") await ctx.as("hr").post(`/leaves/${leave.id}/cancel`, { reason: "The move was postponed." });
    if (end === "REJECTED") await ctx.as("hr").post(`/leaves/${leave.id}/reject`, { reason: "Two editors are already away that day." });
    // Direct write: a request for a past day would otherwise look as if it was filed today.
    if (end === "APPROVED" || end === "REJECTED") {
      await ctx.pool.query("UPDATE leave_requests SET created_at = $2, reviewed_at = $3 WHERE id = $1", [
        leave.id, istInstant(addDays(day, -4), "10:00"), istInstant(addDays(day, -3), "12:00"),
      ]);
    }
  }
}

/**
 * Direct write: the attendance API only records "now", so past days cannot be entered through it. The rows follow the
 * rules of the check-in and check-out endpoints: late after 09:30, overtime = minutes after 18:00, waiting for review.
 * The first admin is not one of the demo people and gets no rows. If the app ran before the seed, it may have marked
 * that account ABSENT on some days; those rows are the app's own record and stay as they are.
 */
export async function seedAttendance(ctx: Context): Promise<void> {
  const { start, end } = attendanceRange(ctx.today);
  const days = await workingDays(ctx, start, end);
  const previousMonth = monthStart(ctx.today, -1).slice(0, 7);
  const absences = new Set([`editor|${days[16]}`, `custom|${days[4]}`, `sales|${days[11]}`]);

  const values: unknown[][] = [];
  for (const [p, person] of PEOPLE.entries()) {
    for (const [d, date] of days.entries()) {
      const id = ctx.id(person.key);
      if (absences.has(`${person.key}|${date}`)) {
        values.push([id, date, null, null, 0, false, 0, null, "ABSENT", "WFO"]);
        continue;
      }
      const late = ctx.random.chance(0.07);
      const halfDay = !late && ctx.random.chance(0.015);
      const checkIn = late ? istInstant(date, "09:32", ctx.random.int(0, 40)) : istInstant(date, "08:46", ctx.random.int(0, 38));
      // Overtime every so often for the production team, more often in the last days.
      const production = ["editor", "designer", "videographer", "developer", "strategist", "pc"].includes(person.key);
      const worksLate = !halfDay && production && ((d + p) % 9 === 0 || (d >= days.length - 3 && (d + p) % 3 === 0));
      const extra = worksLate ? 60 + ctx.random.int(0, 8) * 15 : 0;
      const checkOut = halfDay ? istInstant(date, "13:15", ctx.random.int(0, 20)) : worksLate ? istInstant(date, "18:00", extra) : istInstant(date, "17:45", ctx.random.int(0, 15));
      values.push([
        id, date, checkIn, checkOut, halfDay ? 0 : 60, late, extra, extra ? "PENDING" : null, halfDay ? "HALF_DAY" : "PRESENT",
        person.key === "videographer" && d % 6 === 0 ? "CLIENT_SHOOT" : ctx.random.chance(0.1) ? "WFH" : "WFO",
      ]);
    }
  }
  for (let i = 0; i < values.length; i += 200) {
    const chunk = values.slice(i, i + 200);
    const params = chunk.flat();
    const rows = chunk.map((row, r) => `(gen_random_uuid(),${row.map((_, c) => `$${r * row.length + c + 1}`).join(",")})`).join(",");
    // Days already marked as approved leave stay as they are.
    await ctx.pool.query(
      `INSERT INTO attendance (id, user_id, date, check_in_at, check_out_at, break_duration_min, is_late, overtime_min, overtime_status, status, work_mode)
       VALUES ${rows} ON CONFLICT DO NOTHING`,
      params,
    );
  }

  // Overtime is reviewed through the API. Everything from the previous month and earlier is decided (payroll closes
  // that month); the newest entries stay pending for the reviewer.
  const { rows: pending } = await ctx.pool.query(
    "SELECT a.id, a.date, a.overtime_min FROM attendance a JOIN users u ON u.id = a.user_id WHERE a.overtime_status = 'PENDING' ORDER BY a.date, u.email",
  );
  const older = pending.filter((r) => String(r.date).slice(0, 7) <= previousMonth);
  const recent = pending.filter((r) => String(r.date).slice(0, 7) > previousMonth);
  // In the first days of a month there may be no recent entry yet: then keep some from before the payroll month.
  const beforePayroll = older.filter((r) => String(r.date).slice(0, 7) < previousMonth);
  const keep = new Set((recent.length >= 3 ? recent.slice(-5) : [...recent, ...beforePayroll.slice(-4)]).map((r) => r.id));
  const hr = ctx.as("hr");
  let n = 0;
  for (const row of pending) {
    if (keep.has(row.id)) continue;
    if (n++ % 6 === 5) await hr.post(`/attendance/overtime/${row.id}/reject`, { reason: "This was not agreed with the manager in advance." });
    else await hr.post(`/attendance/overtime/${row.id}/approve`, { approvedMinutes: row.overtime_min, reason: "Agreed for the delivery deadline." });
    // Direct write: the review happened the next morning, not today.
    await ctx.pool.query("UPDATE attendance SET overtime_approved_at = $2 WHERE id = $1 AND overtime_approved_at IS NOT NULL", [
      row.id, istInstant(addDays(String(row.date).slice(0, 10), 1), "10:15"),
    ]);
  }

  // Corrections, through the API and before payroll closes the previous month: an absent day that was a client visit
  // (approved), and a wrong check-out on a day that payroll does not close (waiting for a decision).
  const visit = await ctx.as("sales").post("/attendance/corrections", { date: days[11], checkIn: "09:10", checkOut: "17:50", reason: "I was at a client's office all day and forgot to check in." });
  await hr.post(`/attendance/corrections/${visit.id}/approve`, { note: "Confirmed with the client." });
  await ctx.as("designer").post("/attendance/corrections", { date: openCorrectionDay(days, ctx.today), checkOut: "19:00", reason: "I checked out before the evening client call, which ended at 19:00." });
}

export async function seedPayroll(ctx: Context): Promise<void> {
  await ctx.as("hr").post(`/payroll/runs/${monthStart(ctx.today, -1).slice(0, 7)}/finalize`);
  // Direct write: payroll is normally closed on the first day of the next month, not on the day of the demo.
  await ctx.pool.query("UPDATE payroll_runs SET created_at = LEAST(now(), $1::timestamptz), finalized_at = LEAST(now(), $1::timestamptz)", [
    istInstant(monthStart(ctx.today), "11:00"),
  ]);
}

export async function seedWorkReports(ctx: Context): Promise<void> {
  const reports: Array<[string, string, "DRAFT" | "SUBMITTED" | "UNDER_REVIEW" | "NEEDS_CHANGES" | "APPROVED", string]> = [
    ["designer", "bakery", "APPROVED", "Poster set and campaign colours finished."],
    ["developer", "fitness", "APPROVED", "Home page is live on the test site."],
    ["editor", "toys", "UNDER_REVIEW", "First cut of the launch film is in progress."],
    ["strategist", "toys", "SUBMITTED", "Storyboard done, captions half done."],
    ["videographer", "toys", "SUBMITTED", "Unboxing shoot finished; footage backed up."],
    ["pc", "bakery", "NEEDS_CHANGES", "Planned and scheduled the month's posts."],
    ["custom", "interiors", "DRAFT", "Kept the studio stocked and tidy."],
  ];
  const startDate = addDays(ctx.today, -9);
  const endDate = addDays(ctx.today, -3);
  for (const [who, projectKey, end, summary] of reports) {
    const project = ctx.projects.get(projectKey)!;
    const client = ctx.clients.find((c) => c.id === project.clientId)!;
    const report = await ctx.as(who).post("/work-reports", {
      title: `Weekly report, ${startDate} to ${endDate}`, period: "Weekly", startDate, endDate, clientHandled: client.name,
      projects: [{ id: project.id, projectName: client.name, clientName: client.name, taskDescription: summary, completionPercentage: ctx.random.int(5, 10) * 10, status: "In Progress", hoursSpent: ctx.random.int(12, 34) }],
      selfAssessment: "A steady week. I would like earlier feedback on first drafts.", summary,
    });
    if (end === "DRAFT") continue;
    await ctx.as(who).post(`/work-reports/${report.id}/submit`);
    const manager = ctx.as("manager");
    if (end === "UNDER_REVIEW") await manager.post(`/work-reports/${report.id}/review-status`);
    if (end === "NEEDS_CHANGES") await manager.post(`/work-reports/${report.id}/request-changes`, { managerFeedback: "Please add the hours per client." });
    if (end === "APPROVED") await manager.post(`/work-reports/${report.id}/approve`, { managerFeedback: "Good, clear progress." });
  }
}

/**
 * Direct write: two months of work produce hundreds of notifications in one minute. Each person keeps the newest eight
 * unread; older ones are marked read and spread over the past weeks.
 */
export async function tidyNotifications(ctx: Context): Promise<void> {
  await ctx.pool.query(`
    WITH ranked AS (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY created_at DESC, id) AS n FROM notifications)
    UPDATE notifications SET created_at = notifications.created_at - ranked.n * interval '5 hours',
           is_read = ranked.n > 8, read_at = CASE WHEN ranked.n > 8 THEN now() END
      FROM ranked WHERE ranked.id = notifications.id`);
}
