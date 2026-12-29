// The API behind Settings > Holidays: who may manage the list, and that a holiday is not an absent day in payroll.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { eq, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import { holidaysTable, usersTable } from "@workspace/db/schema";
import app from "../../artifacts/api-server/src/app";
import { bearer, createUser, type SeededUser } from "../security/helpers";

const DIWALI = "2023-11-13"; // a Monday
let hr: SeededUser;
let emp: SeededUser;

beforeAll(async () => {
  hr = await createUser({ systemRole: "HR", name: "Holiday HR", allowedModules: ["attendance"] });
  emp = await createUser({ systemRole: "EMPLOYEE", name: "Holiday Employee", allowedModules: ["attendance"] });
  await db.update(usersTable).set({ createdAt: new Date("2023-01-01T00:00:00Z"), monthlySalary: 22000 }).where(eq(usersTable.id, emp.id));
});

afterAll(async () => {
  await db.delete(holidaysTable).where(eq(holidaysTable.date, DIWALI));
  await db.delete(usersTable).where(inArray(usersTable.id, [hr.id, emp.id]));
});

const absentDays = async () => {
  const res = await request(app).get("/api/payroll/summary").query({ month: "2023-11" }).set(bearer(emp.token));
  return res.body.employees[0].absentDays as number;
};

describe("holidays", () => {
  it("says who may manage them", async () => {
    expect((await request(app).get("/api/holidays/access").set(bearer(hr.token))).body).toEqual({ canManage: true });
    expect((await request(app).get("/api/holidays/access").set(bearer(emp.token))).body).toEqual({ canManage: false });
    expect((await request(app).get("/api/holidays/access")).status).toBe(401);
  });

  it("adding one removes an absent day, deleting it brings the day back", async () => {
    const before = await absentDays();
    const body = { name: "Diwali", date: DIWALI, type: "FESTIVAL", isPaid: true };
    expect((await request(app).post("/api/holidays").set(bearer(emp.token)).send(body)).status).toBe(403);

    const created = await request(app).post("/api/holidays").set(bearer(hr.token)).send(body);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject(body);
    const list = await request(app).get("/api/holidays").set(bearer(hr.token));
    expect(list.body.find((h: any) => h.id === created.body.id)).toMatchObject(body);
    expect(await absentDays()).toBe(before - 1);

    const twice = await request(app).post("/api/holidays").set(bearer(hr.token)).send({ ...body, name: "Again" });
    expect(twice.status).toBe(409);
    expect(twice.body.error.field).toBe("date");

    const url = `/api/holidays/${created.body.id}`;
    expect((await request(app).delete(url).set(bearer(emp.token))).status).toBe(403);
    const deleted = await request(app).delete(url).set(bearer(hr.token));
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({ approvedLeaveRequests: 0 });
    expect((await request(app).delete(url).set(bearer(hr.token))).status).toBe(404);
    expect(await absentDays()).toBe(before);
  });
});
