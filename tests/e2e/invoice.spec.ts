// Finance issues an invoice and records its payments, in the browser.
// Run: npx playwright test tests/e2e/invoice.spec.ts
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { signIn } from "./support/sign-in";

// A client in the state of the company and without a monthly retainer: choosing a retainer client replaces the lines.
const CLIENT = "Tin Robot Academy";

/** The amounts a cell shows, as numbers: "₹11,800.00 GST: ₹1,800.00" is [11800, 1800]. */
async function amounts(cell: Locator): Promise<number[]> {
  const text = (await cell.innerText()).replace(/,/g, "");
  return (text.match(/\d+(\.\d+)?/g) ?? []).map(Number);
}

/** The cells of one invoice in the list. */
function invoiceRow(page: Page, number: string) {
  const row = page.locator("tbody tr").filter({ has: page.getByText(number, { exact: true }) });
  const cells = row.locator("td");
  return { row, status: cells.nth(5), total: cells.nth(6), paidAndDue: cells.nth(7) };
}

test("finance issues an invoice and records two payments until it is paid", async ({ page }, testInfo) => {
  test.slow(); // many steps: a busy machine can need more than the usual minute
  await signIn(page, "finance");
  await page.goto("/invoices");
  await page.getByRole("button", { name: "New Invoice / Proforma" }).click();
  await expect(page.getByRole("heading", { name: "New Invoice" })).toBeVisible();

  await page.getByRole("combobox", { name: "Choose a client from directory" }).click();
  await page.getByRole("option", { name: CLIENT, exact: true }).click();
  await expect(page.getByLabel("State / Place of Supply")).toHaveValue("Maharashtra");
  await page.getByLabel("Description", { exact: true }).fill(`Robot workshop ${Date.now()}-${testInfo.retry}`);
  await page.getByLabel("Quantity", { exact: true }).fill("1");
  await page.getByLabel("Rate", { exact: true }).fill("10000");
  await page.getByLabel("Tax percent", { exact: true }).fill("18");

  // Issuing cannot be undone, so nothing may be sent before the person confirms.
  let created = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/invoices") created += 1;
  });
  // The same button is at the top and at the bottom of the form.
  await page.getByRole("button", { name: "Create Invoice" }).last().click();
  const confirm = page.getByRole("alertdialog", { name: "Issue this invoice?" });
  await expect(confirm).toBeVisible();
  expect(created).toBe(0);
  const saved = page.waitForResponse(
    (response) => response.request().method() === "POST" && new URL(response.url()).pathname === "/api/invoices",
  );
  await confirm.getByRole("button", { name: "Issue invoice" }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const { number } = (await response.json()) as { number: string };
  expect(number).toBeTruthy();

  const invoice = invoiceRow(page, number);
  await expect(invoice.row).toHaveCount(1);
  await expect(invoice.row).toContainText(CLIENT);
  await expect(invoice.status).toContainText("Sent");
  await expect.poll(() => amounts(invoice.total)).toEqual([11800, 1800]);
  await expect.poll(() => amounts(invoice.paidAndDue)).toEqual([0, 11800]);

  const payment = page.getByRole("dialog", { name: `Record Payment: ${number}` });
  const amount = payment.getByLabel("Amount received");

  // A part of it.
  await invoice.row.getByRole("button", { name: "Payment", exact: true }).click();
  await expect(amount).toHaveValue("11800");
  await amount.fill("5000");
  await payment.getByRole("button", { name: "Record payment" }).click();
  await expect(payment.getByRole("listitem")).toHaveCount(1);
  await expect(amount).toHaveValue("6800");
  await payment.getByRole("button", { name: "Close" }).first().click();
  await expect(payment).toBeHidden();
  await expect.poll(() => amounts(invoice.paidAndDue)).toEqual([5000, 6800]);
  await expect(invoice.paidAndDue).toContainText("Due");
  await expect(invoice.status).toContainText("Sent");
  await expect(invoice.status).not.toContainText("Paid");

  // The rest: the form offers the balance.
  await invoice.row.getByRole("button", { name: "Payment", exact: true }).click();
  await expect(amount).toHaveValue("6800");
  await payment.getByRole("button", { name: "Record payment" }).click();
  await expect(payment.getByRole("listitem")).toHaveCount(2);
  await expect(amount).toBeHidden();
  await payment.getByRole("button", { name: "Close" }).first().click();
  await expect(payment).toBeHidden();

  await expect.poll(() => amounts(invoice.paidAndDue)).toEqual([11800, 0]);
  await expect(invoice.status).toContainText("Paid");
  await page.reload();
  await expect(invoice.status).toContainText("Paid");
  await expect.poll(() => amounts(invoice.paidAndDue)).toEqual([11800, 0]);
});
