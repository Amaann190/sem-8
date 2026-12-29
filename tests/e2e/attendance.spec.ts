// A working day: check in, reload, check out.
// Run: npx playwright test tests/e2e/attendance.spec.ts
import { apiAs } from "./support/api";
import { expect, test } from "./support/fixtures";
import type { PersonKey } from "./support/people";
import { signIn } from "./support/sign-in";

// A person can check in once a day, so every retry and every pass of --repeat-each needs somebody else.
const STAFF: PersonKey[] = ["videographer", "designer", "editor"];

test("an employee checks in, is still checked in after a reload, and checks out", async ({ page }, testInfo) => {
  const attempt = testInfo.retry + testInfo.repeatEachIndex;
  const person = STAFF[attempt];
  if (!person) throw new Error(`Only ${STAFF.length} attempts fit in one run: nobody is left who has not checked in today.`);

  test.slow(); // a busy machine can need more than the usual minute
  await signIn(page, person);
  await page.goto("/employee/attendance");
  // What the day counts as (present, late, half day) depends on the hour of the run and is not checked.
  const checkIn = page.getByTestId("check-in-btn");
  const checkOut = page.getByTestId("check-out-btn");
  const working = page.getByText("Active Working", { exact: true });
  await checkIn.click();
  await expect(working).toBeVisible();
  await expect(checkIn).toHaveCount(0);

  await page.reload();
  await expect(working).toBeVisible();
  await expect(checkIn).toHaveCount(0);

  await checkOut.click();
  const completed = page.getByText("Completed", { exact: true });
  await expect(completed).toBeVisible();
  await expect(working).toHaveCount(0);
  await expect(checkOut).toHaveCount(0);

  await page.reload();
  await expect(completed).toBeVisible();
  const today = await (await apiAs(person)).get("/attendance/today");
  expect(today.checkedIn).toBe(true);
  expect(today.checkInAt).toBeTruthy();
  expect(today.checkOutAt).toBeTruthy();
});
