// Leave on the employee dashboard: withdrawn and cancelled requests are no deadlines, and a split request is still one.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { leaveRequestsTable } from "@workspace/db/schema";
import { TODAY, approvedLeave, as, cleanUp, leavesOf, person, setClock } from "../fixtures/hr-clock";
import type { SeededUser } from "../security/helpers";

let hr: SeededUser;
const ok = (res: any, status = 200) => { expect(res.status, JSON.stringify(res.body)).toBe(status); return res.body; };

beforeAll(async () => { setClock(TODAY); hr = await person("HR", ["leaves", "attendance"]); });
beforeEach(() => setClock(TODAY));
afterAll(cleanUp);

describe("upcoming deadlines", () => {
  it("list pending and approved leave, not what was withdrawn or cancelled", async () => {
    const employee = await person();
    const apply = async (date: string) => ok(await as(employee).post("/leaves", { type: "CASUAL", startDate: date, endDate: date }), 201).id as string;
    const pending = await apply("2031-03-20");
    const approved = await approvedLeave(employee, hr, "SICK", "2031-03-21", "2031-03-21");
    const withdrawn = await apply("2031-03-24");
    ok(await as(employee).post(`/leaves/${withdrawn}/withdraw`));
    const cancelled = await approvedLeave(employee, hr, "CASUAL", "2031-03-25", "2031-03-26");
    ok(await as(hr).post(`/leaves/${cancelled}/cancel`, { reason: "Plans changed" }));

    const stats = ok(await as(employee).get("/dashboard/stats"));
    expect(stats.upcomingDeadlines.map((d: any) => d.id)).toEqual([`leave-${pending}`, `leave-${approved}`]);
  });
});

describe("recent activity", () => {
  it("shows a request that a worked day split in two as one submission, and separate requests separately", async () => {
    const employee = await person();
    await approvedLeave(employee, hr, "CASUAL", "2031-03-11", "2031-03-13");
    await approvedLeave(employee, hr, "CASUAL", "2031-03-20", "2031-03-20");
    ok(await as(employee).post("/attendance/check-in"));
    expect((await leavesOf(employee.id)).map((l) => [l.start, l.end])).toEqual([["11", "11"], ["13", "13"], ["20", "20"]]);
    // Both halves keep the submission and approval times, which is how the screens recognise them.
    const halves = (await db.select().from(leaveRequestsTable).where(and(eq(leaveRequestsTable.userId, employee.id), eq(leaveRequestsTable.status, "APPROVED"))))
      .filter((l) => l.startDate < "2031-03-20");
    expect(halves[0].createdAt).toEqual(halves[1].createdAt);

    const activity = ok(await as(employee).get("/dashboard/recent-activity")).filter((a: any) => a.type === "leave");
    expect(activity.map((a: any) => a.message).sort()).toEqual([
      "Leave request submitted: CASUAL (2031-03-11 to 2031-03-13)",
      "Leave request submitted: CASUAL (2031-03-20 to 2031-03-20)",
    ]);
  });
});
