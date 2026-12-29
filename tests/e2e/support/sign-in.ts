import { expect, type Page } from "@playwright/test";
import { PEOPLE, type PersonKey } from "./people";
import { password } from "./run-info";

/**
 * Signs this browser in as the person, without the form, and opens their home page.
 * Every test signs in afresh. Never save and share the cookies of a sign-in: the refresh token changes on every page
 * load, and an old one that is used again after 10 seconds ends all sessions of that person.
 */
export async function signIn(page: Page, key: PersonKey): Promise<void> {
  const person = PEOPLE[key];
  const response = await page.request.post("/api/auth/login", { data: { email: person.email, password: password() } });
  if (!response.ok()) throw new Error(`Signing in as ${key} answered ${response.status()}: ${(await response.text()).slice(0, 300)}`);
  await page.goto(person.home);
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === person.home);
}
