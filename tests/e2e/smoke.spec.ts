// The harness itself: the built app opens, a sign-in works, and the guard sees what it must see.
// Run: npx playwright test tests/e2e/smoke.spec.ts
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { requireBuild, requireFreePort } from "./setup/checks";
import { anonymousApi, apiAs } from "./support/api";
import { today } from "./support/dates";
import { expect, test } from "./support/fixtures";
import { PageGuard } from "./support/guard";
import { PEOPLE } from "./support/people";
import { e2ePort, publicLinks } from "./support/run-info";
import { signIn } from "./support/sign-in";

test("the login page opens", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL("/login");
  await expect(page.getByTestId("email-input")).toBeVisible();
  await expect(page.getByTestId("password-input")).toBeVisible();
  await expect(page.getByTestId("login-button")).toBeEnabled();
});

test("signIn opens the home page of the person", async ({ page, browser }) => {
  await signIn(page, "root");
  await expect(page.getByRole("button", { name: "Account menu" })).toContainText(PEOPLE.root.email);
  const other = await browser.newContext();
  const employee = await other.newPage();
  await signIn(employee, "editor");
  await expect(employee.getByRole("button", { name: "Account menu" })).toContainText(PEOPLE.editor.name);
  await other.close();
});

test("the API helpers reach the seeded app", async ({ page }) => {
  const picture = await (await apiAs("pc")).upload();
  const response = await page.request.get(picture);
  expect(response.status()).toBe(200);
  expect(response.headers()["content-type"]).toBe("image/png");
  const portal = await anonymousApi().get(publicLinks().portal.replace("/portal/", "/public/portal/"));
  expect(JSON.stringify(portal)).toContain("Moonbeam Bakery");
  await expect(anonymousApi().get("/tasks")).rejects.toThrow("GET /api/tasks answered 401");
  // The browser and the helpers agree on the day.
  expect(await page.evaluate(() => new Date().toLocaleDateString("en-CA"))).toBe(today());
});

test.describe("the guard", () => {
  // These run in a second browser with a guard of their own, so what they provoke does not fail them.
  test("reports errors, refused and failed requests, and the crash page", async ({ playwright }) => {
    const browser = await playwright.chromium.launch();
    try {
      const context = await browser.newContext();
      const guard = new PageGuard();
      guard.watch(context);
      const page = await context.newPage();
      await page.goto("/login");
      await expect(page.getByTestId("login-button")).toBeVisible();
      expect(await guard.check()).toEqual([]);

      await page.evaluate(() => void setTimeout(() => { throw new Error("made-up crash"); }));
      await expect.poll(() => guard.problems().join("\n")).toContain("uncaught error on /login: Error: made-up crash");

      await page.evaluate(() => console.error("made-up console error"));
      await expect.poll(() => guard.problems().join("\n")).toContain("console error on /login: made-up console error");

      await page.route("**/api/made-up-failure", (route) => route.fulfill({ status: 500, body: "{}" }));
      await page.evaluate(() => fetch("/api/made-up-failure").then(() => undefined));
      await expect.poll(() => guard.problems().join("\n")).toContain("GET /api/made-up-failure answered 500");

      const refused = /status of 401.*\(\/api\/tasks\)/;
      await page.evaluate(() => fetch("/api/tasks").then(() => undefined));
      await expect.poll(() => guard.problems().join("\n")).toMatch(refused);
      guard.allow(401, "/api/projects");
      guard.allow(404, "/api/tasks");
      expect(guard.problems().join("\n")).toMatch(refused);
      guard.allow(401, "/api/tasks");
      expect(guard.problems().join("\n")).not.toMatch(refused);
      expect(() => guard.allow(500, "/api/tasks")).toThrow("Only a 4xx can be allowed");

      await page.evaluate(() => void (document.body.innerHTML = "<h1>Something went wrong.</h1>"));
      expect(await guard.check()).toContain('"Something went wrong." is shown on /login');
    } finally {
      await browser.close();
    }
  });

  // Every step of these two passes, so only the automatic guard can fail them. test.fail() turns that into a pass, but
  // the list still shows them with an "x".
  test("an error on the page of a test fails it (expected to fail)", async ({ page }) => {
    test.fail();
    await page.goto("/login");
    await page.evaluate(() => console.error("made-up console error"));
  });

  test("an error in a second browser context fails the test (expected to fail)", async ({ browser }) => {
    test.fail();
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto("/login");
    await page.evaluate(() => console.error("made-up console error"));
    await context.close();
  });
});

test.describe("the checks before a run", () => {
  test("a missing build is named, with the command to run", () => {
    const empty = mkdtempSync(path.join(os.tmpdir(), "agencyos-e2e-no-build-"));
    try {
      expect(() => requireBuild(empty)).toThrow(/The built app is missing: .*index\.mjs and .*index\.html\. Run `npm run build` first/);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test("a port in use is named, with the variable to set", async () => {
    await expect(requireFreePort(e2ePort(), "E2E_PORT", "the app")).rejects.toThrow(
      new RegExp(`^Port ${e2ePort()} is already in use, .* or set E2E_PORT to a free port\\.$`),
    );
  });
});
