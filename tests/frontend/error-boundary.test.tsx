// @vitest-environment jsdom
// The crash screen, and the report it sends to POST /api/client-errors.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const TOKEN = "a1b2c3d4e5f60718293a4b5c6d7e8f90";

let ErrorBoundary: typeof import("../../artifacts/agency-os/src/components/common/error-boundary").ErrorBoundary;
let fetchMock: ReturnType<typeof vi.fn>;
let thrown: unknown;
let broken: boolean;

function Page() {
  if (broken) throw thrown;
  return <p>Page content</p>;
}
const crash = (props: { fullScreen?: boolean; resetKey?: string } = {}) =>
  render(<ErrorBoundary {...props}><Page /></ErrorBoundary>);
const idOnScreen = () => screen.getByText(/^Error ID:/).textContent?.replace("Error ID: ", "");
const sentBody = (call = 0) => JSON.parse(fetchMock.mock.calls[call][1].body);
const goTo = (address: string) => window.history.replaceState(null, "", address);

beforeEach(async () => {
  broken = true;
  thrown = new TypeError("Cannot read the name of undefined");
  goTo("/clients");
  // React and the boundary both print the crash; keep the test output readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
  // React's development build re-throws caught errors to the window; jsdom would print them.
  window.addEventListener("error", preventDefault);
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal("fetch", fetchMock);
  vi.resetModules(); // the limit of five reports is counted per page load
  ({ ErrorBoundary } = await import("../../artifacts/agency-os/src/components/common/error-boundary"));
});
afterEach(() => {
  cleanup();
  window.removeEventListener("error", preventDefault);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function preventDefault(e: Event) {
  e.preventDefault();
}

describe("crash report", () => {
  it("sends one request whose id is the id on the screen", () => {
    goTo("/clients?search=Asha#notes");
    crash();
    expect(idOnScreen()).toMatch(/^ERR-[A-Z0-9]{1,12}$/); // the form the endpoint accepts
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/client-errors");
    expect(init).toMatchObject({ method: "POST", keepalive: true, credentials: "omit" });
    const body = sentBody();
    expect(body).toMatchObject({
      errorId: idOnScreen(),
      name: "TypeError",
      message: "Cannot read the name of undefined",
      path: "/clients",
    });
    expect(body.stack).toContain("Cannot read the name of undefined");
    expect(body.componentStack).toContain("Page");
    expect(init.body).not.toContain("Asha");
  });

  it("does not send the login token", async () => {
    const session = await import("../../artifacts/agency-os/src/lib/auth-session");
    session.setAuthToken("login-token-of-the-user");
    crash();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0][1];
    expect(new Headers(init.headers).has("authorization")).toBe(false);
    expect(JSON.stringify(init)).not.toContain("login-token-of-the-user");
  });

  it.each([
    [`/portal/${TOKEN}`, "/portal/:token"],
    [`/portal/${TOKEN}/`, "/portal/:token"],
    [`/share/content/${TOKEN}?month=2026-12`, "/share/content/:token"],
    [`/share/calendar/${TOKEN}`, "/share/calendar/:token"],
    [`/share/proposal/${TOKEN}`, "/share/proposal/:token"],
    [`/content-calendar/share/${TOKEN}`, "/content-calendar/share/:token"],
    [`/share/content?token=${TOKEN}`, "/share/content"],
    [`/?token=${TOKEN}`, "/"],
    ["/clients/42", "/clients/42"],
  ])("on %s it reports the path %s and no token", (address, path) => {
    goTo(address);
    thrown = new Error(`Could not open ${window.location.href}`);
    crash({ fullScreen: true });
    expect(sentBody().path).toBe(path);
    expect(fetchMock.mock.calls[0][1].body).not.toContain(TOKEN);
  });

  it("cuts long texts, and hides a token that sits on the cut", () => {
    goTo(`/portal/${TOKEN}`);
    const error = new Error("x".repeat(490) + TOKEN);
    error.name = "N".repeat(200);
    error.stack = "s".repeat(9000);
    thrown = error;
    crash();
    const body = sentBody();
    expect(body.message).toBe("x".repeat(490) + ":token");
    expect(body.name).toHaveLength(100);
    expect(body.stack).toHaveLength(4000);
    expect(body.componentStack.length).toBeLessThanOrEqual(4000);
  });

  it.each([
    ["a text", "plain text", "plain text"],
    ["null", null, "null"],
    ["an object that cannot be read as text", Object.create(null), undefined],
  ])("copes with %s being thrown instead of an Error", (_name, value, message) => {
    thrown = value;
    crash();
    expect(screen.getByText("Something went wrong.")).toBeTruthy();
    expect(sentBody()).toMatchObject({ errorId: idOnScreen() });
    expect(sentBody().message).toBe(message);
  });

  it("stops after five reports in one page load, and still shows the crash screen", () => {
    for (let i = 0; i < 5; i++) {
      crash();
      cleanup();
    }
    expect(fetchMock).toHaveBeenCalledTimes(5);
    crash();
    expect(idOnScreen()).toMatch(/^ERR-/);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });
});

describe("crash screen", () => {
  it.each([
    ["is rejected", () => Promise.reject(new Error("offline"))],
    ["throws", () => { throw new Error("blocked"); }],
  ])("works when the report %s, and Try Again shows the page", async (_name, answer) => {
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      // A plain function: vi.fn() handles the promise it returns, which would hide an unhandled rejection.
      let calls = 0;
      vi.stubGlobal("fetch", () => {
        calls += 1;
        return answer();
      });
      crash();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(calls).toBe(1);
      expect(unhandled).not.toHaveBeenCalled();
      expect(idOnScreen()).toMatch(/^ERR-/);
      broken = false;
      fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
      expect(screen.getByText("Page content")).toBeTruthy();
      expect(screen.queryByText("Something went wrong.")).toBeNull();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("clears itself when the route changes", () => {
    const { rerender } = crash({ resetKey: "/clients" });
    broken = false;
    rerender(<ErrorBoundary resetKey="/clients"><Page /></ErrorBoundary>);
    expect(screen.getByText("Something went wrong.")).toBeTruthy();
    rerender(<ErrorBoundary resetKey="/tasks"><Page /></ErrorBoundary>);
    expect(screen.getByText("Page content")).toBeTruthy();
  });
});
