/** The tabs of the Settings page, by the `value` of each tab. */
export const SETTINGS_TABS = ["general", "branding", "financials", "company", "security", "access", "notifications"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

/**
 * The tab a link asks for (`/settings?tab=company`). An unknown or missing name opens General, and so does
 * `access` for anyone but a Super Admin, because the page does not show them that tab.
 */
export function settingsTabFrom(search: string, isSuperAdmin: boolean): SettingsTab {
  const asked = new URLSearchParams(search).get("tab");
  const tab = SETTINGS_TABS.find((t) => t === asked);
  if (!tab || (tab === "access" && !isSuperAdmin)) return "general";
  return tab;
}
