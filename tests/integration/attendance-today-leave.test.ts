// GET /attendance/today on a day of approved leave: leaveToday.workingDay is false on a holiday and on a weekly day off,
// where a check-in that counts as a half day costs no pay.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import app from "../../artifacts/api-server/src/app";
import { signToken } from "../../artifacts/api-server/src/lib/jwt";
import { API_ORIGIN_HEADERS, bearer, type SeededUser } from "../security/helpers";
import { addHoliday, approvedLeave, as, cleanUp, payroll, person, rootUser, setClock, TODAY, workedMonth } from "../fixtures/hr-clock";

const AFTER_HALF_DAY_TIME = "12:30";
let root: SeededUser;
let hr: SeededUser;

beforeAll(async () => {
  setClock(TODAY);
  root = await rootUser();
  hr = await person("HR", ["attendance", "leaves"]);
});
beforeEach(() => setClock(TODAY));
afterAll(cleanUp);

/** The rest of the month is worked and today is approved leave. */
async function onLeaveToday(type = "CASUAL"): Promise<SeededUser> {
  const emp = await person();
  await workedMonth(emp.id, [TODAY]);
  await approvedLeave(emp, hr, type, TODAY, TODAY);
  return emp;
}

async function leaveToday(emp: SeededUser) {
  const res = await as(emp).get("/attendance/today");
  expect(res.status).toBe(200);
  return res.body.leaveToday;
}

async function setWorkingDays(workingDays: string) {
  const res = await request(app).patch("/api/settings").set(bearer(signToken(root.id, 1))).set(API_ORIGIN_HEADERS).send({ workingDays });
  expect(res.status).toBe(200);
  expect(res.body.workingDays).toBe(workingDays);
}

/** Makes Wednesday, the weekday of TODAY, a weekly day off; the returned function restores the settings. */
async function wednesdayOff(): Promise<() => Promise<void>> {
  const before = (await as(root).get("/settings")).body.workingDays;
  expect(before).toBe("1,2,3,4,5");
  await setWorkingDays("1,2,4,5");
  return () => setWorkingDays(before);
}

const waysToBeOff: [string, () => Promise<() => Promise<void>>][] = [
  ["a holiday", () => addHoliday(hr, TODAY)],
  ["a weekly day off", wednesdayOff],
];

describe.each(waysToBeOff)("leave today, and today becomes %s", (_name, makeDayOff) => {
  it("workingDay is true before, false while it is off, and true again afterwards", async () => {
    const emp = await onLeaveToday();
    expect(await leaveToday(emp)).toMatchObject({ type: "CASUAL", workingDay: true });
    const undo = await makeDayOff();
    try {
      expect(await leaveToday(emp)).toMatchObject({ type: "CASUAL", workingDay: false });
    } finally {
      await undo();
    }
    expect(await leaveToday(emp)).toMatchObject({ type: "CASUAL", workingDay: true });
  });

  it.each(["CASUAL", "UNPAID"])("a check-in after the half-day time leaves the net pay unchanged (%s)", async (type) => {
    const emp = await onLeaveToday(type);
    const undo = await makeDayOff();
    try {
      setClock(TODAY, AFTER_HALF_DAY_TIME);
      expect(await leaveToday(emp)).toMatchObject({ type, checkInCountsAs: "HALF_DAY", workingDay: false });
      const before = await payroll(root, emp.id);
      const res = await as(emp).post("/attendance/check-in");
      expect(res.status).toBe(200);
      expect(res.body.status).toBe("HALF_DAY");
      const after = await payroll(root, emp.id);
      expect(before).toMatchObject({ lopDays: 0, net: 21000 });
      expect(after).toMatchObject({ lopDays: 0, net: 21000 });
    } finally {
      await undo();
    }
  });
});

it("on a working day the same check-in does cost half a day's pay, as the longer text says", async () => {
  const emp = await onLeaveToday();
  setClock(TODAY, AFTER_HALF_DAY_TIME);
  expect(await leaveToday(emp)).toMatchObject({ checkInCountsAs: "HALF_DAY", workingDay: true });
  expect((await payroll(root, emp.id)).net).toBe(21000);
  expect((await as(emp).post("/attendance/check-in")).body.status).toBe("HALF_DAY");
  expect(await payroll(root, emp.id)).toMatchObject({ halfDays: 1, lopDays: 0.5, net: 20500 });
});
