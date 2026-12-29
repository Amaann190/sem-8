import type { BrowserContext } from "@playwright/test";

const CRASH_TEXT = "Something went wrong.";

interface Problem {
  text: string;
  /** Set for a failed request that Chrome wrote to the console. */
  request?: { status: number; url: string };
}

/**
 * Collects what must never happen while a test uses the app: an uncaught error, an error in the browser console, an
 * /api answer of 500 or more, and the crash page.
 */
export class PageGuard {
  private readonly found: Problem[] = [];
  private readonly allowed: Array<{ status: number; url: string | RegExp }> = [];
  private readonly contexts = new Set<BrowserContext>();

  watch(context: BrowserContext): void {
    if (this.contexts.has(context)) return;
    this.contexts.add(context);
    context.on("weberror", (event) => {
      const error = event.error();
      this.found.push({ text: `uncaught error on ${pathOf(event.page()?.url())}: ${error.stack || error.message}` });
    });
    context.on("console", (message) => {
      if (message.type() !== "error") return;
      const url = message.location().url;
      const status = Number(/^Failed to load resource: .*status of (\d{3})/.exec(message.text())?.[1]);
      this.found.push({
        text: `console error on ${pathOf(message.page()?.url())}: ${message.text()}${status ? ` (${pathOf(url)})` : ""}`,
        request: status ? { status, url } : undefined,
      });
    });
    context.on("response", (response) => {
      const path = pathOf(response.url());
      if (response.status() >= 500 && path.startsWith("/api")) {
        this.found.push({ text: `${response.request().method()} ${path} answered ${response.status()}` });
      }
    });
  }

  /**
   * Allows one kind of refused request for the rest of the test: `guard.allow(401, "/api/auth/login")`. The address is
   * a part of the path or a regular expression. Only a 4xx can be allowed, because a 5xx is always a defect.
   */
  allow(status: number, url: string | RegExp): void {
    if (status < 400 || status > 499) throw new Error(`Only a 4xx can be allowed, not ${status}.`);
    this.allowed.push({ status, url });
  }

  /** What was found up to now, without the allowed requests. */
  problems(): string[] {
    return this.found.filter((problem) => !this.isAllowed(problem)).map((problem) => problem.text);
  }

  /** problems(), plus every open page that shows the crash page right now. */
  async check(): Promise<string[]> {
    const crashed: string[] = [];
    for (const page of [...this.contexts].flatMap((context) => context.pages())) {
      // A page that is closing or in the middle of a navigation has nothing to show.
      const visible = await page.getByText(CRASH_TEXT, { exact: true }).first().isVisible().catch(() => false);
      if (visible) crashed.push(`"${CRASH_TEXT}" is shown on ${pathOf(page.url())}`);
    }
    return [...this.problems(), ...crashed];
  }

  private isAllowed({ request }: Problem): boolean {
    if (!request) return false;
    const path = pathOf(request.url);
    return this.allowed.some(({ status, url }) => status === request.status && (typeof url === "string" ? path.includes(url) : url.test(path)));
  }
}

function pathOf(url: string | undefined): string {
  if (!url) return "(unknown page)";
  try {
    const { pathname, search } = new URL(url);
    return pathname + search;
  } catch {
    return url;
  }
}
