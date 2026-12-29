// Opens every page of the menus and reports all broken ones together.
// Run: npx playwright test tests/e2e/crawl.spec.ts
import type { Page, Request } from "@playwright/test";
import { apiAs } from "./support/api";
import { expect, test } from "./support/fixtures";
import type { PageGuard } from "./support/guard";
import { signIn } from "./support/sign-in";

// The trace keeps the steps and the requests, but no copies and no film of the pages: with this many pages those are
// hundreds of megabytes, and packing them after a failure takes minutes. Each broken page gets one picture instead.
test.use({ trace: { mode: "retain-on-failure", snapshots: false, screenshots: false } });

/** Long, because a busy machine can need 20 seconds for a page that works. A page that has loaded is not kept waiting. */
const SETTLE_LIMIT_MS = 60_000;
/** After this many pages that never load the crawl stops, so that the list is still printed before the test runs out of time. */
const MOST_STUCK_PAGES = 3;
/** Texts that only a page that did not work shows. */
const BROKEN_TEXTS = ["Something went wrong.", "Access Denied", "Page not found", "Could not load", "Failed to load"];

const menuLinks = (page: Page) => page.getByRole("navigation", { name: "Main navigation" }).getByRole("link");

class Crawler {
  readonly visited = new Set<string>();
  private readonly bad: string[] = [];
  private readonly pending = new Set<Request>();
  private requests = 0;
  private stuck = 0;

  constructor(private readonly page: Page, private readonly guard: PageGuard) {
    page.on("request", (request) => {
      this.requests++;
      this.pending.add(request);
    });
    page.on("requestfinished", (request) => this.pending.delete(request));
    page.on("requestfailed", (request) => this.pending.delete(request));
  }

  /** Clicks through the menu that is on screen, without the pages that were opened before. */
  async followMenu(leastLinks: number): Promise<void> {
    const start = new URL(this.page.url()).pathname;
    const links = await menuLinks(this.page).evaluateAll((all) => all.map((link) => link.getAttribute("href") ?? ""));
    expect(links.length, `links in the menu of ${start}`).toBeGreaterThanOrEqual(leastLinks);
    for (const path of links.filter((link) => !this.visited.has(link))) {
      await this.visit(path, () => this.page.locator(`nav[aria-label="Main navigation"] a[href="${path}"]`).click({ timeout: 10_000 }));
    }
  }

  /** Opens a page by its address. */
  async open(path: string): Promise<void> {
    await this.visit(path, async () => void (await this.page.goto(path)));
  }

  /** Fails with the list of every page that did not work. */
  report(): void {
    if (this.bad.length > 0) throw new Error(`Of ${this.visited.size} pages these did not work:\n${this.bad.join("\n")}`);
  }

  private async visit(path: string, go: () => Promise<void>): Promise<void> {
    this.visited.add(path);
    await test.step(path, () => this.check(path, go));
  }

  private async check(path: string, go: () => Promise<void>): Promise<void> {
    const known = this.guard.problems().length;
    const problems: string[] = [];
    try {
      await go();
      await expect(this.page).toHaveURL((url) => url.pathname === path);
      problems.push(...(await this.settle()));
    } catch (err) {
      problems.push(err instanceof Error ? err.message : String(err));
    }
    problems.push(...this.guard.problems().slice(known));
    // The first line says what happened; the guard prints the whole text, with the stack, at the end of the test.
    this.bad.push(...problems.map((problem) => `- ${path}: ${problem.split("\n")[0]}`));
    if (problems.length > 0) await this.takePicture(path);
    if (this.stuck < MOST_STUCK_PAGES) return;
    this.bad.push(`Stopped after ${this.stuck} pages that never loaded. The pages after ${path} were not opened.`);
    this.report();
  }

  private async takePicture(path: string): Promise<void> {
    // The report matters more than the picture, so a page that cannot be drawn goes without.
    const body = await this.page.screenshot({ timeout: 10_000 }).catch(() => null);
    if (body) await test.info().attach(path, { body, contentType: "image/png" });
  }

  /** Waits until the page has loaded its data, and returns what is wrong with it then. */
  private async settle(): Promise<string[]> {
    let waitingFor = "";
    const loaded = async (): Promise<string> => {
      const before = this.requests;
      const loading = await this.page.evaluate(async () => {
        // Two frames, so that an answer that has just arrived is drawn and what it asks for next is sent.
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const main = document.querySelector("#main-content");
        if (!main) return "the page frame";
        const placeholder = [...main.querySelectorAll('[data-slot="skeleton"], [aria-busy="true"]')].some((element) => element.checkVisibility());
        if (placeholder) return "a loading placeholder to go";
        return /\bLoading\b[^\n]*(\.\.\.|…)/.exec((main as HTMLElement).innerText)?.[0] ?? "";
      });
      if (loading) return loading;
      if (this.pending.size > 0) return [...this.pending].map((request) => `${request.method()} ${new URL(request.url()).pathname}`).join(", ");
      return this.requests === before ? "" : "new requests";
    };
    try {
      await expect.poll(async () => (waitingFor = await loaded()), { timeout: SETTLE_LIMIT_MS, intervals: [50, 100, 250] }).toBe("");
    } catch {
      this.stuck++;
      this.pending.clear(); // a request that never ends must not count against the pages after this one
      return [`still not loaded after ${SETTLE_LIMIT_MS / 1000} seconds, waiting for: ${waitingFor}`];
    }
    // The first part of the frame is the top bar, which is there even when the page itself is empty.
    const text = (await this.page.locator("#main-content > :not(header)").allInnerTexts()).join("\n").trim();
    if (!text) return ["the page is empty"];
    return BROKEN_TEXTS.filter((broken) => text.includes(broken)).map((broken) => `shows "${broken}"`);
  }
}

test("every page of the Super Admin works", async ({ page, guard }) => {
  test.setTimeout(8 * 60_000);
  const clients = await (await apiAs("root")).get("/clients");
  await signIn(page, "root");
  const crawler = new Crawler(page, guard);
  await crawler.followMenu(24);
  // The menu follows the address: under /employee it is the one with the employee pages.
  await crawler.open("/employee/dashboard");
  await crawler.followMenu(20);
  await crawler.open("/notifications");
  await crawler.open(`/clients/${clients[0].id}`);
  crawler.report();
});

test("every page of an ordinary employee works", async ({ page, guard }) => {
  test.setTimeout(4 * 60_000);
  await signIn(page, "editor");
  const crawler = new Crawler(page, guard);
  await crawler.followMenu(8);
  crawler.report();
});
