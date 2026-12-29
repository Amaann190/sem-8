// @vitest-environment jsdom
// The screens that read the content list, against a stand-in server that answers `fields`, `queue` and `/clients` like the real one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { hashKey, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import ContentPage from "../../artifacts/agency-os/src/pages/content";
import DashboardPage from "../../artifacts/agency-os/src/pages/dashboard";
import EmployeeContentPage from "../../artifacts/agency-os/src/pages/employee/content";
import ClientDetailPage from "../../artifacts/agency-os/src/pages/clients/detail";

interface SessionUser { id: string; name: string; systemRole: string; allowedModules: string[] }
type Row = Record<string, unknown> & { id: string };

const session = vi.hoisted(() => ({ user: undefined as SessionUser | undefined }));
vi.mock("@/App", () => ({ useAuth: () => ({ user: session.user, token: "t" }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
// Of the dashboard only the week strip's input matters here.
vi.mock("@/components/dashboard/dashboard-admin-sections", () => {
  const none = () => null;
  return {
    DashboardSkeleton: none, BusinessSummaryCards: none, TasksInReviewAdminSection: none, RevenueAndOperationsSection: none,
    PipelineAndHealthSection: none, MonthOverviewAndInsightsSection: none,
    DeadlinesAndContentSection: ({ postsByDay }: { postsByDay: unknown }) => <output data-testid="week">{JSON.stringify(postsByDay)}</output>,
  };
});

const ADMIN: SessionUser = { id: "me", name: "Asha", systemRole: "SUPER_ADMIN", allowedModules: [] };
const EMPLOYEE: SessionUser = { id: "me", name: "Eli", systemRole: "EMPLOYEE", allowedModules: ["content"] };
const EMPTY_WEEK = "{}";

let posts: Row[];
let clientRows: Array<{ clientId: string; clientName: string; clientStatus: string; clientCategory: string | null }>;
/** The query string of every GET /api/content-posts, and "/clients" for the picker's list. */
let asked: string[];
let writes: string[];

const add = (id: string, over: Record<string, unknown> = {}) => {
  posts.push({ id, title: `Post ${id}`, caption: `Caption ${id}`, status: "IDEA", clientId: "c1", clientName: "Acme", clientStatus: "ACTIVE", clientCategory: null, platform: "INSTAGRAM", contentType: "POST", version: 1, ...over });
};
/** The server's rule for `queue=mine` (inQueueOf in the API's routes/content.ts). */
const inMyQueue = (p: Row) =>
  [p.currentOwnerId, p.assigneeId, p.videographerId, p.editorId, p.ideationAssignedTo].includes("me") ||
  ["SHOOTING", "PRODUCTION", "DESIGNING"].includes(String(p.status)) ||
  (Boolean(p.shootDate) && !["IN_REVIEW", "ADMIN_APPROVED", "SCHEDULED", "SCHEDULING", "PUBLISHED", "POSTED", "COMPLETED"].includes(String(p.status)));

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

function answer(url: URL): unknown {
  const { pathname: path, searchParams: q } = url;
  if (path === "/api/content-posts/clients") {
    asked.push("/clients");
    return clientRows;
  }
  if (path === "/api/content-posts") {
    asked.push(decodeURIComponent(url.search));
    const month = q.get("month");
    const rows = posts.filter((p) =>
      (!month || String(p.scheduledAt ?? "").startsWith(month)) &&
      (!q.get("clientId") || p.clientId === q.get("clientId")) &&
      (q.get("queue") !== "mine" || inMyQueue(p)));
    const fields = q.get("fields")?.split(",");
    return fields ? rows.map((p) => Object.fromEntries(Object.entries(p).filter(([k]) => k === "id" || fields.includes(k)))) : rows;
  }
  if (path === "/api/dashboard/stats") return { outstandingRevenue: 0 };
  if (path === "/api/clients/c1") return { id: "c1", companyName: "Acme", status: "ACTIVE" };
  if (path === "/api/clients") return [{ id: "c1", companyName: "Acme", status: "ACTIVE" }];
  return [];
}

beforeEach(() => {
  // A Wednesday whose week (29 June to 5 July) lies in two months.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-01T06:00:00Z") });
  posts = [];
  clientRows = [];
  asked = [];
  writes = [];
  session.user = ADMIN;
  sessionStorage.setItem("agencyos_content_view", "calendar");
  window.history.replaceState(null, "", "/content");
  vi.stubGlobal("fetch", vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://x");
    if ((init?.method ?? "GET") !== "GET") {
      writes.push(url.pathname);
      return Promise.resolve(json({ success: true }));
    }
    return Promise.resolve(json(answer(url)));
  }));
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

// As in the app: what was loaded less than 30 seconds ago is shown without asking again.
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
const show = (ui: ReactNode, client = newClient()) => ({
  client,
  ...render(<QueryClientProvider client={client}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>),
});
const listKeys = (client: QueryClient) =>
  client.getQueryCache().getAll().filter((q) => q.queryKey[0] === "/api/content-posts" && q.state.status === "success").map((q) => q.queryKey);

describe("the dashboard's content of the week", () => {
  const openDashboard = async (client?: QueryClient) => {
    const shown = show(<DashboardPage />, client);
    await waitFor(() => expect(listKeys(shown.client)).toHaveLength(2));
    return shown;
  };

  it("new: asks both months for the date and the platform only, and counts the same posts", async () => {
    add("mon", { scheduledAt: "2026-06-29", platform: "YOUTUBE" });
    add("wed", { scheduledAt: "2026-07-01" });
    add("later", { scheduledAt: "2026-07-20" });
    await openDashboard();
    expect([...asked].sort()).toEqual(["?month=2026-06&fields=scheduledAt,platform", "?month=2026-07&fields=scheduledAt,platform"]);
    await waitFor(() => expect(screen.getByTestId("week").textContent).not.toBe(EMPTY_WEEK));
    expect(JSON.parse(screen.getByTestId("week").textContent ?? "")).toEqual({
      "2026-06-29": [{ platform: "YOUTUBE" }],
      "2026-07-01": [{ platform: "INSTAGRAM" }],
    });
  });

  it("new: is cached apart from the calendar's list, so the calendar and its edit drawer open on full posts", async () => {
    add("A", { scheduledAt: "2026-07-01" });
    const { client, unmount } = await openDashboard();
    const dashboardKeys = listKeys(client).map((k) => hashKey(k));
    // Both keys name the fields. In most weeks the start month is the only one asked for, and it is the calendar's month.
    expect([...dashboardKeys].sort()).toEqual(["2026-06", "2026-07"].map((month) => hashKey(["/api/content-posts", { month, fields: "scheduledAt,platform" }])));
    unmount();

    show(<ContentPage />, client);
    const calendarKey = hashKey(["/api/content-posts", { month: "2026-07" }]);
    expect(dashboardKeys).not.toContain(calendarKey);
    await waitFor(() => expect(listKeys(client).map((k) => hashKey(k)).filter((k) => !dashboardKeys.includes(k))).toEqual([calendarKey]));
    expect(asked.at(-1)).toBe("?month=2026-07");

    fireEvent.click(await screen.findByText("Post A (Acme)"));
    const caption = await screen.findByLabelText<HTMLTextAreaElement>("Caption / Copy Notes");
    expect(caption.value).toBe("Caption A");
  });
});

describe("the employee content page", () => {
  const tab = (name: RegExp) => {
    fireEvent.click(screen.getByRole("tab", { name }));
    return screen.queryAllByText(/^Post /).map((el) => el.textContent?.replace("Post ", "")).sort();
  };

  it("new: asks for its own queue with every column, and shows the same posts per tab", async () => {
    session.user = EMPLOYEE;
    add("owner", { currentOwnerId: "me", status: "IN_REVIEW" });
    add("assignee", { assigneeId: "me", status: "PUBLISHED" });
    add("videographer", { videographerId: "me" });
    add("ideation", { ideationAssignedTo: "me" });
    add("revision", { editorId: "me", status: "SCRIPTING", needsRevision: "true" });
    add("shooting", { status: "SHOOTING", videographerId: "other" });
    add("shootDate", { status: "SCRIPTING", shootDate: "2026-07-03" });
    add("shotAlready", { status: "PUBLISHED", shootDate: "2026-06-03" });
    add("production", { status: "PRODUCTION", editorId: "other" });
    add("designing", { status: "DESIGNING" });
    add("notMine", { currentOwnerId: "other" });
    show(<EmployeeContentPage />);
    await screen.findByText("Post owner");
    expect(asked).toEqual(["?queue=mine"]);

    expect(tab(/My Active Queue \(5\)/)).toEqual(["assignee", "ideation", "owner", "revision", "videographer"]);
    expect(tab(/Shoot & Reference Hub \(2\)/)).toEqual(["shootDate", "shooting"]);
    expect(tab(/Editing & Post-Production \(3\)/)).toEqual(["designing", "production", "revision"]);
  });

  it("new: loads the queue again after a hand-off", async () => {
    session.user = EMPLOYEE;
    add("A", { currentOwnerId: "me", status: "SHOOTING" });
    show(<EmployeeContentPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Hand Off Footage" }));
    fireEvent.change(await screen.findByLabelText("Raw Footage Link (Google Drive / NAS)"), { target: { value: "https://x.com/raw" } });
    fireEvent.click(screen.getByRole("button", { name: "Hand Off to Editor" }));
    await waitFor(() => expect(asked).toEqual(["?queue=mine", "?queue=mine"]));
    expect(writes).toEqual(["/api/content/A/handoff"]);
  });
});

describe("the client choice on the content page", () => {
  const all = [
    { clientId: "c2", clientName: "Birch", clientStatus: "ACTIVE", clientCategory: null },
    { clientId: "c3", clientName: "Gone", clientStatus: "INACTIVE", clientCategory: null },
    { clientId: "c4", clientName: "Left", clientStatus: "ACTIVE", clientCategory: "CHURNED" },
    { clientId: "c1", clientName: "Acme", clientStatus: "ACTIVE", clientCategory: null },
  ];
  const choices = () => screen.queryAllByRole("button", { name: /^(Acme|Birch|Gone|Left)$/ }).map((b) => b.textContent);

  it("new: comes from the list of clients with posts when the user may not open the client list", async () => {
    session.user = EMPLOYEE;
    clientRows = all;
    const { client } = show(<ContentPage />);
    await waitFor(() => expect(choices()).toEqual(["Birch", "Acme"]));
    expect([...asked].sort()).toEqual(["/clients", "?month=2026-07"]);

    // Whatever refreshes the posts refreshes the choice too: a first post of a new client brings that client in.
    clientRows = [...all, { clientId: "c5", clientName: "Left", clientStatus: "ACTIVE", clientCategory: null }];
    await client.invalidateQueries({ queryKey: ["/api/content-posts"] });
    await waitFor(() => expect(choices()).toEqual(["Birch", "Acme", "Left"]));
  });

  it("new: is not asked from there when the user has the client list", async () => {
    clientRows = all;
    show(<ContentPage />);
    await waitFor(() => expect(choices()).toEqual(["Acme"]));
    expect(asked).toEqual(["?month=2026-07"]);
  });
});

describe("the client page", () => {
  it("new: asks only for what the monthly count reads, and counts the same", async () => {
    add("approved", { contentType: "REEL", approvalStatus: "APPROVED", scheduledAt: "2026-07-10" });
    add("published", { contentType: "POST", format: "REEL", status: "PUBLISHED", shootDate: "2026-07-10" });
    add("open", { contentType: "REEL", createdAt: "2026-07-01T05:00:00.000Z" });
    add("lastMonth", { contentType: "REEL", scheduledAt: "2026-06-10", createdAt: "2026-07-01T05:00:00.000Z" });
    show(<ClientDetailPage id="c1" />);
    const label = await screen.findByText("Reels & Short-Form Videos");
    await waitFor(() => expect(label.parentElement?.textContent).toBe("Reels & Short-Form Videos2approved of 3 planned"));
    expect(asked).toEqual(["?clientId=c1&fields=status,approvalStatus,format,contentType,scheduledAt,shootDate,createdAt"]);
  });
});
