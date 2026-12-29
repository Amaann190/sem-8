// @vitest-environment jsdom
// Sign-in, registration, users, settings, profile and announcement forms: labels name their fields, errors are linked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { HolidaysCard } from "../../artifacts/agency-os/src/components/settings/holidays-card";
import { UserAccessManagement } from "../../artifacts/agency-os/src/components/UserAccessManagement";
import LoginPage from "../../artifacts/agency-os/src/pages/login";
import NotificationsPage from "../../artifacts/agency-os/src/pages/notifications";
import ProfilePage from "../../artifacts/agency-os/src/pages/employee/profile";
import RegisterPage from "../../artifacts/agency-os/src/pages/register";
import SettingsPage from "../../artifacts/agency-os/src/pages/settings";
import UsersPage from "../../artifacts/agency-os/src/pages/users";

const auth = vi.hoisted(() => ({ user: null as null | { id: string; name: string; email: string; systemRole: string }, token: "t", login: () => {}, logout: () => {} }));
const look = vi.hoisted(() => ({ theme: "light", toggleTheme: () => {} }));
vi.mock("@/App", () => ({ useAuth: () => auth, useTheme: () => look }));

const ROOT = { id: "me", name: "Root", email: "root@example.test", systemRole: "SUPER_ADMIN" };
const DELEGATE = { id: "u2", name: "Asha Rao", email: "asha@example.test", systemRole: "EMPLOYEE", isDelegatedAdmin: true, allowedModules: [] };
let sent: string[] = [];

beforeEach(() => {
  auth.user = ROOT;
  look.theme = "light";
  sent = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = input instanceof Request ? input.method : (init?.method ?? "GET");
    if (method !== "GET") {
      sent.push(`${method} ${url}`);
      return new Response(JSON.stringify({ error: "Email already in use" }), { status: 409, headers: { "Content-Type": "application/json" } });
    }
    const body = url.includes("/holidays/access") ? { canManage: true }
      : url.includes("/settings") ? { agencyName: "Test Agency", workingDays: "1,2,3,4,5" }
      : url.includes("/notifications") ? { notifications: [], unreadCount: 0, total: 0 }
      : /\/users(\?|$)/.test(url) ? [DELEGATE]
      : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

const show = (ui: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ConfirmProvider>{ui}</ConfirmProvider>
  </QueryClientProvider>,
);
const describedBy = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent);

/** Text of this size sets its own line height; "leading-none" would pull the heading onto the sentence under it. */
const expectOwnLineHeight = (heading: HTMLElement) => expect(heading.className).not.toMatch(/leading-none/);

/** The field is found by its visible label, and that label is a real <label> for it. */
function labelled(label: string): HTMLElement {
  const field = screen.getByLabelText(label);
  const labels = [...((field as HTMLInputElement).labels ?? [])].map((l) => l.textContent);
  expect(labels).toContain(label);
  return field;
}
async function expectError(label: string, message: string) {
  await waitFor(() => expect(labelled(label).getAttribute("aria-invalid")).toBe("true"));
  expect(describedBy(labelled(label))).toEqual([message]);
}

describe("login", () => {
  beforeEach(() => { auth.user = null; });

  it("marks each empty field invalid and describes it by its message", async () => {
    show(<LoginPage />);
    for (const label of ["Email", "Password"]) expect(labelled(label).hasAttribute("aria-invalid")).toBe(false);
    fireEvent.click(screen.getByTestId("login-button"));
    await expectError("Email", "Email is required");
    await expectError("Password", "Password is required");
    expect(sent).toEqual([]);
  });

  it("lets go of the message once the field is filled, and keeps the ids and the show button", async () => {
    show(<LoginPage />);
    expect(labelled("Email").id).toBe("email");
    expect(labelled("Password").id).toBe("password");
    fireEvent.click(screen.getByTestId("login-button"));
    await expectError("Password", "Password is required");
    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect((labelled("Password") as HTMLInputElement).type).toBe("text");
    fireEvent.input(labelled("Password"), { target: { value: "x" } });
    await waitFor(() => expect(labelled("Password").hasAttribute("aria-invalid")).toBe(false));
    expect(labelled("Password").hasAttribute("aria-describedby")).toBe(false);
  });
});

it("registration marks each empty field invalid and describes it by its message", async () => {
  auth.user = null;
  show(<RegisterPage />);
  fireEvent.click(screen.getByTestId("register-button"));
  await expectError("Full Name", "Full name is required");
  await expectError("Email", "Email is required");
  await expectError("Password", "Password is required");
  await expectError("Confirm Password", "Please confirm your password");
  expect(["Full Name", "Email", "Password", "Confirm Password"].map((l) => labelled(l).id)).toEqual(["name", "email", "password", "confirmPassword"]);
  expect(sent).toEqual([]);
});

it("the add member form names its fields and links their errors", async () => {
  show(<UsersPage />);
  fireEvent.click(screen.getByTestId("add-user-btn"));
  await screen.findByRole("dialog");
  for (const label of ["Role", "Department"]) labelled(label);
  expect(screen.getByRole("group", { name: "Access Permissions" })).toBeTruthy();
  expectOwnLineHeight(screen.getByText("Access Permissions"));
  fireEvent.click(screen.getByTestId("save-user-btn"));
  // An empty email shows no message: the page clears every email error that is not about an address already in use.
  for (const label of ["Full Name", "Password"]) await expectError(label, "Required");
  expect(sent).toEqual([]);

  fireEvent.input(labelled("Full Name"), { target: { value: "Asha Rao" } });
  fireEvent.input(labelled("Email / Username"), { target: { value: "asha@example.test" } });
  fireEvent.input(labelled("Password"), { target: { value: "long-enough-1" } });
  fireEvent.click(screen.getByTestId("save-user-btn"));
  await expectError("Email / Username", "This email is already in use. Please use a different email.");
});

describe("settings", () => {
  it("links the message of an empty agency name and of a wrong grace period", async () => {
    show(<SettingsPage />);
    const name = await screen.findByLabelText("Agency Name");
    await waitFor(() => expect((name as HTMLInputElement).value).toBe("Test Agency"));
    expect(name.getAttribute("aria-required")).toBe("true");
    fireEvent.input(name, { target: { value: "" } });
    fireEvent.input(labelled("Late Grace Period (minutes)"), { target: { value: "500" } });
    fireEvent.submit(name.closest("form")!);
    await expectError("Agency Name", "Required");
    expect(describedBy(labelled("Late Grace Period (minutes)"))).toEqual([
      "Check-ins after start time plus this many minutes are marked Late.",
      "Enter whole minutes from 0 to 480",
    ]);
    expect(within(screen.getByRole("group", { name: "Working Weekdays" })).getAllByRole("checkbox")).toHaveLength(7);
    expectOwnLineHeight(screen.getByText("Working Weekdays"));
    expect(sent).toEqual([]);
  });

  it("names the billing currency and the brand colour controls", async () => {
    window.history.replaceState(null, "", "/settings?tab=financials");
    show(<SettingsPage />);
    expect((await screen.findByRole("combobox", { name: "Primary Billing Currency" })).getAttribute("data-testid")).toBe("agency-currency-select");
    cleanup();
    window.history.replaceState(null, "", "/settings?tab=branding");
    show(<SettingsPage />);
    expect(describedBy(await screen.findByLabelText("Brand Accent Color"))[0]).toMatch(/not yet applied/);
    expect(screen.getByRole("button", { name: "Use color #6366f1" })).toBeTruthy();
    expect(within(screen.getByRole("group", { name: "Workspace Theme Mode" })).getAllByRole("button")).toHaveLength(2);
    for (const heading of ["Workspace Theme Mode", "Official Agency Logo Mark"]) expectOwnLineHeight(screen.getByText(heading));
  });

  it.each(["light", "dark"])("draws the icon of a selected button or tab in that button's own text colour (%s theme)", async (theme) => {
    look.theme = theme;
    window.history.replaceState(null, "", "/settings?tab=branding");
    show(<SettingsPage />);
    const iconColour = (testId: string) => screen.getByTestId(testId).querySelector("svg")!.getAttribute("class")!.match(/\btext-\S+/g);
    await screen.findByTestId("light-theme-btn");
    expect(iconColour(`${theme}-theme-btn`)).toBeNull();
    expect(iconColour(theme === "light" ? "dark-theme-btn" : "light-theme-btn")).not.toBeNull();
    for (const tab of screen.getAllByRole("tab")) expect(iconColour(tab.dataset.testid!)).toBeNull();
  });

  it("links the messages of an empty holiday", async () => {
    show(<HolidaysCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Add holiday" }));
    await expectError("Name", "Enter a name");
    await expectError("Date", "Choose a date");
    expect(sent).toEqual([]);
  });
});

it("the password form on the profile page names its fields", () => {
  show(<ProfilePage />);
  for (const label of ["Current Password", "New Password", "Confirm New Password"]) labelled(label);
});

it("the announcement form names its fields", async () => {
  show(<NotificationsPage />);
  fireEvent.click(screen.getByRole("button", { name: "Broadcast Announcement" }));
  const dialog = await screen.findByRole("dialog");
  for (const name of ["Title", "Message"]) {
    const field = within(dialog).getByRole("textbox", { name });
    expect((field as HTMLInputElement).required).toBe(true);
    expect(labelled(name)).toBe(field);
  }
  for (const name of ["Priority", "Target Audience"]) expect(within(dialog).getByRole("combobox", { name })).toBeTruthy();
});

it("user access groups its mode buttons and module switches under their headings", async () => {
  show(<UserAccessManagement />);
  expect(within(await screen.findByRole("group", { name: "Portal Access Mode" })).getAllByRole("button")).toHaveLength(2);
  expect(within(screen.getByRole("group", { name: "Delegated Administrative Modules" })).getAllByRole("switch").length).toBeGreaterThan(1);
  for (const heading of ["Portal Access Mode", "View All Clients Permission", "Delegated Administrative Modules"]) expectOwnLineHeight(screen.getByText(heading));
});
