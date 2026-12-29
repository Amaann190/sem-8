// A task from start to finish: the manager gives it out, the employee does it and the manager approves it.
// Run: npx playwright test tests/e2e/tasks.spec.ts
import type { Locator, Page } from "@playwright/test";
import { apiAs } from "./support/api";
import { addDays, today } from "./support/dates";
import { expect, test } from "./support/fixtures";
import { PEOPLE } from "./support/people";
import { signIn } from "./support/sign-in";

/** A column of the task board: the box around the header that holds this label and the "+" button. */
function boardColumn(page: Page, label: string): Locator {
  return page
    .locator("div")
    .filter({ has: page.getByText(label, { exact: true }) })
    .filter({ has: page.getByRole("button", { name: "Add task to this column" }) })
    .last()
    .locator("xpath=..");
}

const cardIn = (column: Locator, title: string): Locator => column.locator("[draggable=true]").filter({ hasText: title });

/** Opens the board on this one task, so a long column cannot hide it. */
async function openBoard(page: Page, title: string): Promise<void> {
  await page.goto("/tasks");
  await page.getByRole("button", { name: "All Tasks", exact: true }).click();
  await page.getByLabel("Search tasks…").fill(title);
}

test("a task goes from the manager to the employee and back for approval", async ({ page, browser }) => {
  test.slow(); // two people and many steps: close to a minute on a busy machine
  const title = `Browser test task ${Date.now()}`;

  await signIn(page, "manager");
  await page.goto("/tasks");
  await page.getByRole("button", { name: "Add Task", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New Task" });
  await dialog.getByLabel("Title", { exact: true }).fill(title);
  await dialog.getByLabel("Primary Assignee").click();
  await page.getByRole("option", { name: PEOPLE.editor.name, exact: true }).click();
  await dialog.getByLabel("Due Date").fill(addDays(today(), 2));
  const created = page.waitForResponse((response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/tasks");
  await dialog.getByRole("button", { name: "Create Task" }).click();
  const { id } = await (await created).json();
  await expect(dialog).toBeHidden();
  await page.getByLabel("Search tasks…").fill(title);
  await expect(cardIn(boardColumn(page, "To Do"), title)).toContainText(PEOPLE.editor.name);

  const employeeContext = await browser.newContext();
  const employee = await employeeContext.newPage();
  await signIn(employee, "editor");
  await employee.goto("/employee/tasks");
  const mine = employee.locator("#employee-assigned-tasks-list > *").filter({ has: employee.getByRole("heading", { name: title, exact: true }) });
  await mine.getByRole("button", { name: "Start", exact: true }).click();
  await mine.getByRole("button", { name: "Send for Review" }).click();
  await expect(mine.getByText("Awaiting manager approval")).toBeVisible();

  await openBoard(page, title);
  const inReview = cardIn(boardColumn(page, "In Review"), title);
  await expect(inReview).toBeVisible();
  await expect(cardIn(boardColumn(page, "Done"), title)).toHaveCount(0);
  await inReview.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(cardIn(boardColumn(page, "Done"), title)).toBeVisible();

  await openBoard(page, title);
  await expect(cardIn(boardColumn(page, "Done"), title)).toBeVisible();
  await expect(inReview).toHaveCount(0);
  expect(await (await apiAs("manager")).get(`/tasks/${id}`)).toMatchObject({ title, status: "DONE" });

  // The employee sees it as finished: struck through, without buttons.
  await employee.reload();
  const finished = employee.locator("#employee-assigned-tasks-list").getByText(title, { exact: true });
  await expect(finished).toBeVisible();
  await expect(mine).toHaveCount(0);
  await employeeContext.close();
});
