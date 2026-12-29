// @vitest-environment jsdom
// Settings opens on the tab named in ?tab=, against a stubbed API.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { SETTINGS_TABS, settingsTabFrom } from "../../artifacts/agency-os/src/components/settings/settings-tab";
import SettingsPage from "../../artifacts/agency-os/src/pages/settings";

const auth = vi.hoisted(() => ({ user: { id: "me", systemRole: "SUPER_ADMIN" } }));
vi.mock("@/App", () => ({ useAuth: () => auth, useTheme: () => ({ theme: "light", toggleTheme: () => {} }) }));
// Its own requests are not the subject here; only whether its tab opens.
vi.mock("@/components/UserAccessManagement", () => ({ UserAccessManagement: () => <p>User access panel</p> }));

beforeEach(() => {
  auth.user = { id: "me", systemRole: "SUPER_ADMIN" };
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    const body = url.includes("/holidays") ? [] : { agencyName: "Test Agency", workingDays: "1,2,3,4,5" };
    return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

async function openSettings(address: string) {
  window.history.replaceState(null, "", address);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConfirmProvider><SettingsPage /></ConfirmProvider>
    </QueryClientProvider>,
  );
  return screen.findAllByRole("tab");
}
const selected = (tabs: HTMLElement[]) =>
  tabs.filter((t) => t.getAttribute("aria-selected") === "true").map((t) => t.getAttribute("data-testid"));

describe("settingsTabFrom", () => {
  it.each([...SETTINGS_TABS])("returns %s for a Super Admin", (tab) => {
    expect(settingsTabFrom(`tab=${tab}`, true)).toBe(tab);
    expect(settingsTabFrom(`?from=setup&tab=${tab}`, true)).toBe(tab);
  });

  it("returns every tab but access for anyone else", () => {
    for (const tab of SETTINGS_TABS) {
      expect(settingsTabFrom(`tab=${tab}`, false)).toBe(tab === "access" ? "general" : tab);
    }
  });

  it.each(["", "?", "tab=", "tab=nope", "tab=Company", "tab=toString", "id=company"])("falls back to general for '%s'", (search) => {
    expect(settingsTabFrom(search, true)).toBe("general");
  });
});

describe("Settings page", () => {
  it("opens on General without a tab in the address", async () => {
    expect(selected(await openSettings("/settings"))).toEqual(["tab-general"]);
    expect(screen.getByLabelText("Agency Name")).toBeTruthy();
  });

  it("opens on the linked tab and shows its content", async () => {
    expect(selected(await openSettings("/settings?tab=company"))).toEqual(["tab-company"]);
    expect(screen.queryByLabelText("Agency Name")).toBeNull();
  });

  it.each([...SETTINGS_TABS])("has a tab and a panel for %s", async (tab) => {
    const tabs = await openSettings(`/settings?tab=${tab}`);
    expect(tabs).toHaveLength(SETTINGS_TABS.length);
    expect(selected(tabs)).toEqual([tab === "access" ? "tab-user-access" : `tab-${tab}`]);
    expect(screen.getByRole("tabpanel").childElementCount).toBeGreaterThan(0);
  });

  it("opens General for a link to User Access when the user is not a Super Admin", async () => {
    auth.user = { id: "me", systemRole: "MANAGER" };
    const tabs = await openSettings("/settings?tab=access");
    expect(selected(tabs)).toEqual(["tab-general"]);
    expect(screen.queryByTestId("tab-user-access")).toBeNull();
  });
});
