// Signing in and out through the form, and the page each kind of account lands on.
// Run: npx playwright test tests/e2e/auth.spec.ts
import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { PEOPLE, type PersonKey } from "./support/people";
import { password } from "./support/run-info";
import { signIn } from "./support/sign-in";

async function fillAndSend(page: Page, email: string, secret: string): Promise<void> {
  await page.goto("/login");
  await page.getByTestId("email-input").fill(email);
  await page.getByTestId("password-input").fill(secret);
  await page.getByTestId("login-button").click();
}

const accountMenu = (page: Page) => page.getByRole("button", { name: "Account menu" });

test("the Super Admin signs in, stays signed in after a reload, and signs out", async ({ page }) => {
  test.slow(); // several full page loads: a busy machine can need more than the usual minute
  await fillAndSend(page, PEOPLE.root.email, password());
  await expect(page).toHaveURL("/dashboard");
  await expect(accountMenu(page)).toContainText(PEOPLE.root.email);

  await page.reload();
  await expect(accountMenu(page)).toContainText(PEOPLE.root.email);
  await expect(page).toHaveURL("/dashboard");

  // The next page load must not overtake the request that ends the session.
  const signedOut = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/logout");
  await accountMenu(page).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  expect((await signedOut).ok()).toBe(true);
  await expect(page).toHaveURL("/login");

  await page.goto("/invoices");
  await expect(page).toHaveURL("/login");
  await expect(page.getByTestId("login-button")).toBeVisible();
  await expect(accountMenu(page)).toHaveCount(0);
});

test("a wrong password is refused with a message", async ({ page, guard }) => {
  guard.allow(401, "/api/auth/login");
  await fillAndSend(page, PEOPLE.root.email, `${password()}-wrong`);
  await expect(page.getByText("Invalid email or password.", { exact: true })).toBeVisible();
  await expect(page).toHaveURL("/login");
  await expect(page.getByTestId("login-button")).toBeEnabled();
});

const LANDING: PersonKey[] = ["finance", "manager", "hr", "editor"];
for (const key of LANDING) {
  const person = PEOPLE[key];
  test(`${key} lands on ${person.home}`, async ({ page }) => {
    test.slow(); // a busy machine can need more than the usual minute
    await fillAndSend(page, person.email, password());
    await expect(page).toHaveURL(person.home);
    await expect(accountMenu(page)).toContainText(person.name);
    await expect(page.getByRole("link", { name: "Dashboard", exact: true })).toHaveAttribute("aria-current", "page");
  });
}

test("an ordinary employee cannot open the invoices page", async ({ page }) => {
  await signIn(page, "editor");
  await page.goto("/invoices");
  await expect(page.getByRole("heading", { name: "Access Denied" })).toBeVisible();
  await expect(page).toHaveURL("/invoices");
});
