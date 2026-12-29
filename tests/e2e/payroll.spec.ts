// The payroll page: HR sees the whole register of a closed month, an employee only their own pay.
// Nothing here closes or reopens a month, and no pay figure is checked: the calculation has its own tests.
// Run: npx playwright test tests/e2e/payroll.spec.ts
import type { Page } from "@playwright/test";
import { apiAs } from "./support/api";
import { month } from "./support/dates";
import { expect, test } from "./support/fixtures";
import { PEOPLE } from "./support/people";
import { signIn } from "./support/sign-in";

interface Summary {
  canManage: boolean;
  finalized: boolean;
  employees: Array<{ userId: string; name: string }>;
}

/** Opens the payroll page on that month and returns what the server sent to the page for it. */
async function openPayroll(page: Page, wanted: string): Promise<Summary> {
  await page.goto("/payroll");
  const answer = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/payroll/summary" && url.searchParams.get("month") === wanted;
  });
  await page.getByLabel("Payroll month").fill(wanted);
  return (await (await answer).json()) as Summary;
}

const register = (page: Page) => page.getByRole("table").filter({ has: page.getByRole("columnheader", { name: "Net payable" }) });

/** The names in the register, one for each row; the row with the totals is not in the table body. */
const registerNames = (page: Page) => register(page).locator("tbody tr td:first-child .font-semibold");

test("HR sees everybody in the finalized register of the previous month", async ({ page }) => {
  test.slow(); // the largest table of the app: a busy machine can need more than the usual minute
  const previous = month(-1);
  const summary = (await (await apiAs("hr")).get(`/payroll/summary?month=${previous}`)) as Summary;
  expect(summary.finalized).toBe(true);
  expect(summary.employees.length).toBeGreaterThan(1);

  await signIn(page, "hr");
  await openPayroll(page, previous);
  await expect(page.getByRole("heading", { name: "Payroll, Salaries & Compensation" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Monthly Salary Register" })).toBeVisible();
  await expect(page.getByText("Finalized", { exact: true })).toBeVisible();
  await expect(page.getByText("Showing the saved (finalized) payslips")).toBeVisible();
  await expect(page.getByText(`${summary.employees.length} Members`, { exact: true })).toBeVisible();

  await expect(registerNames(page)).toHaveText(summary.employees.map((employee) => employee.name));
  await expect(register(page).getByRole("button", { name: /^Pay details of / })).toHaveCount(summary.employees.length);
  // A closed month offers no second closing, and only a Super Admin can reopen it.
  await expect(page.getByRole("button", { name: "Finalize month" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Reopen" })).toHaveCount(0);
});

test("an employee sees only their own payslip", async ({ page }) => {
  test.slow(); // a busy machine can need more than the usual minute
  const previous = month(-1);
  const everybody = (await (await apiAs("hr")).get(`/payroll/summary?month=${previous}`)) as Summary;
  const others = everybody.employees.map((employee) => employee.name).filter((name) => name !== PEOPLE.editor.name);
  expect(others.length).toBe(everybody.employees.length - 1);

  await signIn(page, "editor");
  const own = await openPayroll(page, previous);
  expect(own.canManage).toBe(false);
  expect(own.employees.map((employee) => employee.name)).toEqual([PEOPLE.editor.name]);

  await expect(page.getByRole("heading", { name: "My Payslips" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "My Salary" })).toBeVisible();
  await expect(page.getByText("Finalized", { exact: true })).toBeVisible();
  await expect(registerNames(page)).toHaveText([PEOPLE.editor.name]);
  await expect(page.getByRole("button", { name: "Payslip", exact: true })).toHaveCount(1);

  const text = await page.locator("#main-content").innerText();
  expect(others.filter((name) => text.includes(name))).toEqual([]);
  await expect(page.getByRole("button", { name: /Pay details|Finalize month|Reopen/ })).toHaveCount(0);
  await expect(page.getByText("Team On Payroll")).toHaveCount(0);
});
