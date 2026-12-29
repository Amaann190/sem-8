// A post needs two approvals: first the manager in the approval studio, then the client through the calendar link.
// Run: npx playwright test tests/e2e/content.spec.ts
import type { Page } from "@playwright/test";
import { anonymousApi, apiAs, type Api } from "./support/api";
import { addDays, istInstant, monthStart, today } from "./support/dates";
import { expect, test } from "./support/fixtures";
import { publicLinks } from "./support/run-info";
import { signIn } from "./support/sign-in";

/** The calendar link as the API sees it. */
const sharedCalendar = (): Promise<any> => anonymousApi().get(publicLinks().calendar.replace("/content-calendar/share/", "/public/calendar/"));

const ownId = async (api: Api): Promise<string> => (await api.get("/auth/me")).id;

/** Takes a new post of Moonbeam Bakery to IN_REVIEW with the calls the content workspace makes (API/demo/content.ts). */
async function postInReview(title: string, date: string): Promise<string> {
  const pc = await apiAs("pc");
  const [lead, editor, videographer] = await Promise.all([apiAs("contentLead"), apiAs("editor"), apiAs("videographer")]);
  const approverId = await ownId(lead);
  const editorId = await ownId(editor);
  const post = await pc.post("/content", {
    title, clientId: (await sharedCalendar()).clientId, contentType: "POST", platform: "INSTAGRAM", status: "IDEA",
    caption: `${title}. Tell us what you think.`, scheduledAt: istInstant(date, "18:00").toISOString(),
    assigneeId: editorId, editorId, videographerId: await ownId(videographer), approverId, publisherId: await ownId(pc),
  });
  const path = `/content/${post.id}`;
  const picture = await pc.upload();
  await pc.patch(path, { status: "SCRIPTING", script: "One clear message." });
  await pc.post(`${path}/handoff`, { action: "TO_SHOOTING", payload: { note: "Script is ready." } });
  await pc.post(`${path}/handoff`, { action: "TO_PRODUCTION", payload: { rawFootageUrl: picture, editorId } });
  await pc.post(`${path}/handoff`, {
    action: "TO_IN_REVIEW", payload: { assetsLink: picture, mediaFiles: [picture], note: "First version for review.", approverId },
  });
  return post.id;
}

/** Opens the client's calendar on the month of `date`. */
async function openCalendar(page: Page, date: string): Promise<void> {
  await page.goto(publicLinks().calendar);
  const wanted = new Date(`${date}T12:00:00+05:30`).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  const shown = page.getByRole("banner").getByText(/^[A-Z][a-z]+ \d{4}$/);
  await expect(shown).toBeVisible();
  // The calendar opens on this month, or on the next one that has posts, so the wanted month is never behind it.
  await expect(async () => {
    if ((await shown.textContent()) !== wanted) await page.getByRole("button", { name: "Next Month" }).click();
    await expect(shown).toHaveText(wanted, { timeout: 500 });
  }).toPass({ timeout: 15_000 });
}

/** Opens the post in the studio of the signed-in manager. */
async function openInStudio(page: Page, title: string): Promise<void> {
  await page.goto("/content");
  await page.getByLabel("Month", { exact: true }).click();
  await page.getByRole("option", { name: /All Months Together/ }).click();
  await page.getByLabel("Search queue").fill(title);
  await page.getByRole("button", { name: title }).click();
}

const DAYS: Array<[string, () => string]> = [
  ["tomorrow", () => addDays(today(), 1)],
  ["next month", () => addDays(monthStart(today(), 1), 14)],
];

for (const [when, day] of DAYS) {
  test(`a post for ${when} is approved by the manager and then by the client`, async ({ page, browser }) => {
    test.slow(); // two people and many steps: more than a minute on a busy machine
    const title = `Browser test post ${Date.now()}`;
    const date = day();
    const id = await postInReview(title, date);
    const lead = await apiAs("contentLead");
    const clientView = async () => (await sharedCalendar()).posts.find((post: any) => post.id === id);
    expect(await lead.get(`/content/${id}`)).toMatchObject({ status: "IN_REVIEW", internalApprovalStatus: "PENDING", approvalStatus: "PENDING" });
    expect(await clientView()).toMatchObject({ canReview: false });

    await signIn(page, "contentLead");
    await openInStudio(page, title);
    await page.getByRole("button", { name: "Step 1: Approve as Manager" }).click();
    const managerConfirm = page.getByRole("alertdialog", { name: "Approve this content?" });
    await expect(managerConfirm).toContainText(title);
    await managerConfirm.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(page.getByText("Internally approved by manager. Ready for client.")).toBeVisible();
    // The manager alone does not finish the approval.
    expect(await lead.get(`/content/${id}`)).toMatchObject({ status: "IN_REVIEW", internalApprovalStatus: "APPROVED", approvalStatus: "PENDING" });

    const clientContext = await browser.newContext();
    const client = await clientContext.newPage();
    await openCalendar(client, date);
    await client.getByRole("button", { name: title }).click();
    const details = client.getByRole("dialog").filter({ has: client.getByRole("heading", { name: title, exact: true }) });
    // The client can see the creative without signing in.
    await expect
      .poll(() => details.getByAltText("Preview 1").evaluate((image) => (image as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await details.getByRole("button", { name: "Approve Content" }).click();
    await client.getByRole("alertdialog", { name: "Approve this content?" }).getByRole("button", { name: "Approve", exact: true }).click();
    await expect(details.getByText("You approved this item.")).toBeVisible();
    await expect(details.getByRole("button", { name: "Approve Content" })).toHaveCount(0);

    expect(await lead.get(`/content/${id}`)).toMatchObject({ status: "ADMIN_APPROVED", internalApprovalStatus: "APPROVED", approvalStatus: "APPROVED" });
    expect(await clientView()).toMatchObject({ canReview: false, approvalStatus: "APPROVED" });

    // Both sides still show it after opening their page again.
    await openCalendar(client, date);
    await client.getByRole("button", { name: title }).click();
    await expect(details.getByText("You approved this item.")).toBeVisible();
    await clientContext.close();
    await openInStudio(page, title);
    await expect(page.getByText("Fully Approved", { exact: true })).toBeVisible();
  });
}
