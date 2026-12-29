import { test as base, type BrowserContext } from "@playwright/test";
import { PageGuard } from "./guard";

/**
 * Use this `test` in every spec file. It fails a test when the app misbehaved on the way, even if every step passed
 * (guard.ts says what counts). It watches the page of the test, its popups and every `browser.newContext()`.
 */
export const test = base.extend<{ guard: PageGuard }>({
  guard: [
    async ({ browser, context }, use) => {
      const guard = new PageGuard();
      const watch = (opened: BrowserContext) => guard.watch(opened);
      guard.watch(context);
      browser.on("context", watch);
      await use(guard);
      browser.off("context", watch);
      const problems = await guard.check();
      if (problems.length > 0) {
        throw new Error(`The app misbehaved during this test:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
      }
    },
    { auto: true },
  ],
});

export { expect } from "@playwright/test";
