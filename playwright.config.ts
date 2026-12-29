import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";
import { baseUrl, e2ePort } from "./tests/e2e/support/run-info";

const inCi = Boolean(process.env.CI);

/** The usual places of an installed Edge and Chrome, in the order they are tried. */
const INSTALLED_BROWSERS: Array<{ channel: string; paths: string[] }> = [
  {
    channel: "msedge",
    paths: [
      ...windowsPaths("Microsoft\\Edge\\Application\\msedge.exe"),
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/opt/microsoft/msedge/msedge",
    ],
  },
  {
    channel: "chrome",
    paths: [
      ...windowsPaths("Google\\Chrome\\Application\\chrome.exe"),
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/opt/google/chrome/chrome",
    ],
  },
];

function windowsPaths(relative: string): string[] {
  if (process.platform !== "win32") return [];
  return [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA]
    .filter((folder): folder is string => Boolean(folder))
    .map((folder) => path.join(folder, relative));
}

/** CI downloads Playwright's own Chromium. Everywhere else an installed browser is used and nothing is downloaded. */
function browserChannel(): string | undefined {
  if (process.env.E2E_CHANNEL) return process.env.E2E_CHANNEL;
  if (inCi) return undefined;
  const found = INSTALLED_BROWSERS.find((browser) => browser.paths.some((file) => existsSync(file)));
  if (!found) {
    throw new Error(
      "The browser tests need Microsoft Edge or Google Chrome, and neither was found in its usual place. " +
        "Install one of them, or set E2E_CHANNEL to a browser channel that Playwright knows.",
    );
  }
  return found.channel;
}

// Playwright empties its output folder at the start of a run. One folder per port keeps two runs apart.
const runFolder = String(e2ePort());

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  globalSetup: "./tests/e2e/setup/global-setup.ts",
  outputDir: path.join("test-results", runFolder),
  // One server and one database for the whole run, so the tests take turns.
  workers: 1,
  fullyParallel: false,
  forbidOnly: inCi,
  retries: inCi ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  // Includes the setup. A busy developer machine needs longer than CI.
  globalTimeout: (inCi ? 12 : 20) * 60_000,
  reporter: [["list"], ["html", { open: "never", outputFolder: path.join("playwright-report", runFolder) }]],
  use: {
    baseURL: baseUrl(),
    channel: browserChannel(),
    locale: "en-IN",
    timezoneId: "Asia/Kolkata",
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off", // needs a separate ffmpeg download
  },
});
