// The two links a client gets, opened in a browser that is not signed in.
// Run: npx playwright test tests/e2e/public-links.spec.ts
import { anonymousApi } from "./support/api";
import { month } from "./support/dates";
import { expect, test } from "./support/fixtures";
import { publicLinks } from "./support/run-info";

const CLIENT = "Moonbeam Bakery";

test("the portal link shows the client's content, projects and invoices", async ({ page }) => {
  const portal = await anonymousApi().get(publicLinks().portal.replace("/portal/", "/public/portal/"));
  const indiaMonth = (instant: string) => new Date(instant).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }).slice(0, 7);
  const posts = portal.posts.filter((post: any) => post.scheduledAt && indiaMonth(post.scheduledAt) === month());
  // Without rows the checks below would prove nothing.
  expect(portal.projects.length).toBeGreaterThan(0);
  expect(portal.invoices.length).toBeGreaterThan(0);

  await page.goto(publicLinks().portal);
  await expect(page.getByRole("heading", { name: CLIENT })).toBeVisible();
  const panel = page.getByRole("tabpanel");
  await expect(page.getByRole("tab", { name: "Content" })).toHaveAttribute("aria-selected", "true");
  await expect(panel).toContainText("Content planned for");
  if (posts.length === 0) await expect(panel).toContainText("No posts scheduled yet");
  for (const post of posts) await expect(panel.getByText(post.title, { exact: true })).toBeVisible();

  await page.getByRole("tab", { name: "Projects" }).click();
  for (const project of portal.projects) await expect(panel.getByText(project.name, { exact: true }).first()).toBeVisible();

  await page.getByRole("tab", { name: "Invoices" }).click();
  for (const invoice of portal.invoices) await expect(panel.getByText(invoice.number, { exact: true })).toBeVisible();
});

test("an idea sent through the calendar link is listed under the calendar", async ({ page }) => {
  const title = `Browser test idea ${Date.now()}`;
  await page.goto(publicLinks().calendar);
  await expect(page.getByRole("heading", { name: CLIENT })).toBeVisible();
  await page.getByRole("button", { name: "Suggest Idea" }).click();
  const dialog = page.getByRole("dialog", { name: "Suggest New Content Idea" });
  await dialog.getByLabel("Idea Title").fill(title);
  await dialog.getByLabel("Description / Concept Details").fill("A short film of the first loaf of the day.");
  await dialog.getByRole("button", { name: "Submit Idea" }).click();
  await expect(dialog).toBeHidden();

  const ideas = page.locator("section").filter({ has: page.getByRole("heading", { name: /^Ideas & unscheduled items/ }) });
  await expect(ideas.getByRole("button", { name: title })).toBeVisible();
  // It was stored, not only added to the screen.
  await page.reload();
  await expect(ideas.getByRole("button", { name: title })).toBeVisible();
});

test("a made-up link says that it does not work and shows no client", async ({ page, guard }) => {
  const token = "made-up-link-0123456789abcdef0123456789abcdef";
  guard.allow(404, `/api/public/portal/${token}`);
  guard.allow(404, `/public/calendar/${token}`); // the calendar page calls the address without /api

  await page.goto(`/portal/${token}`);
  await expect(page.getByRole("heading", { name: "Client portal unavailable" })).toBeVisible();
  await expect(page.getByText(CLIENT)).toHaveCount(0);

  await page.goto(`/content-calendar/share/${token}`);
  await expect(page.getByRole("heading", { name: "Link Unavailable" })).toBeVisible();
  await expect(page.getByText(CLIENT)).toHaveCount(0);
});
