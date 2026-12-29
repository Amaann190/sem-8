// @vitest-environment jsdom
// The content screens against a small stand-in server that counts versions and answers 409 like the real one.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import ContentPage from "../../artifacts/agency-os/src/pages/content";
import EmployeeContentPage from "../../artifacts/agency-os/src/pages/employee/content";
import { DayPostsDialog } from "../../artifacts/agency-os/src/components/content/page/day-posts-dialog";
import { DeliveryLifecyclePanel } from "../../artifacts/agency-os/src/components/content/DeliveryLifecyclePanel";

const session = vi.hoisted(() => ({ user: {} as any }));
const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/App", () => ({ useAuth: () => ({ user: session.user }) }));
vi.mock("sonner", () => ({ toast: toasts }));

const MANAGER = { id: "me", name: "Mira", systemRole: "MANAGER", allowedModules: ["content", "clients"] };
const EMPLOYEE = { id: "me", name: "Eli", systemRole: "EMPLOYEE", allowedModules: ["content"] };

let store: Map<string, any>;
let unlisted: Set<string>;
let writes: Array<{ method: string; path: string; body: any }>;
/** Answers to writes wait for this. */
let hold: Promise<void> | null;
/** Writes are stored at once, but their answers wait for this. */
let holdAnswer: Promise<void> | null;
/** The next loads of the post list wait for this. */
let holdList: Promise<void> | null;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const conflict = () => json({ error: { message: "Someone else changed this post after you opened it.", code: "VERSION_CONFLICT" } }, 409);

const post = (id: string, over: object = {}) => {
  const row = { id, title: `Post ${id}`, caption: "old caption", status: "PRODUCTION", clientId: "c1", clientName: "Acme", platform: "INSTAGRAM", contentType: "POST", version: 1, ...over };
  store.set(id, row);
  return row;
};
const changeByOther = (id: string, over: object) => store.set(id, { ...store.get(id), ...over, version: store.get(id).version + 1 });

beforeEach(() => {
  store = new Map();
  unlisted = new Set();
  writes = [];
  hold = null;
  holdAnswer = null;
  holdList = null;
  session.user = MANAGER;
  sessionStorage.setItem("agencyos_content_view", "list");
  window.history.replaceState(null, "", "/content");
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
    const { pathname: path, searchParams } = new URL(String(input?.url ?? input), "http://x");
    const method = init.method ?? "GET";
    const [, id, action] = path.match(/^\/api\/content(?:-posts)?\/([^/]+)(?:\/(.+))?$/) ?? [];
    if (method === "GET") {
      if (path === "/api/content-posts" && holdList) await holdList;
      const month = searchParams.get("month");
      if (path === "/api/content-posts") return json([...store.values()].filter((p) => !unlisted.has(p.id) && (!month || p.scheduledAt?.startsWith(month))));
      if (id && !action && store.has(id)) return json(store.get(id));
      if (path === "/api/clients") return json([{ id: "c1", companyName: "Acme", status: "ACTIVE" }]);
      return json([]);
    }
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    writes.push({ method, path, body });
    if (hold) await hold;
    if (path === "/api/content-posts") return json(post("new", body), 201);
    const row = store.get(id);
    if (body?.version !== undefined && body.version !== row.version) return conflict();
    const next = { ...row, ...body, ...(action === "client-approve" ? { status: "ADMIN_APPROVED", approvalStatus: "APPROVED" } : {}), version: row.version + 1 };
    store.set(id, next);
    if (holdAnswer) await holdAnswer;
    if (action === "versions") return json({ version: { versionNumber: 1 }, post: next, approvalInvalidated: false }, 201);
    return json(action ? { success: true, post: next } : next);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

let client: QueryClient;
const show = (ui: ReactNode, staleTime = 0) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime } } });
  return render(<QueryClientProvider client={client}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>);
};
const openByLink = async (id: string, staleTime?: number) => {
  window.history.replaceState(null, "", `/content?postId=${id}`);
  show(<ContentPage />, staleTime);
  await screen.findByText(/Edit Content Post|Post Deliverables/);
};
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const escape = () => fireEvent.keyDown(screen.getByText(/Edit Content Post|New Content Post|Post Deliverables/), { key: "Escape" });
const patches = () => writes.filter((w) => w.method === "PATCH").map((w) => w.body);
const settle = (ms = 80) => new Promise((r) => setTimeout(r, ms));

describe("a save the server refuses because the post changed", () => {
  it.each([["outside", true], ["in", false]])("loads the latest version of a post %s the list, keeps the typed work, and then saves", async (_where, hidden) => {
    post("A");
    post("B");
    if (hidden) unlisted.add("A");
    await openByLink("A");
    changeByOther("A", { caption: "their caption" });

    type("Content Title / Name", "Mine");
    press("Save Changes");
    await waitFor(() => expect(field("Caption / Copy Notes").value).toBe("their caption"));
    expect(field("Content Title / Name").value).toBe("Mine");
    expect(toasts.error).toHaveBeenCalledTimes(1);

    press("Save Changes");
    await waitFor(() => expect(store.get("A")).toMatchObject({ title: "Mine", caption: "their caption", version: 3 }));
    expect(patches()).toEqual([{ title: "Mine", version: 1 }, { title: "Mine", version: 2 }]);
  });

  it("does not let an employee replace a link somebody else just stored", async () => {
    session.user = EMPLOYEE;
    post("A", { assetsLink: "https://x.com/old.mp4" });
    unlisted.add("A");
    await openByLink("A");
    changeByOther("A", { assetsLink: "https://x.com/theirs.mp4" });
    type("Asset link", "https://x.com/mine.mp4");
    press("Save Deliverables");
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(patches()).toEqual([{ assetsLink: "https://x.com/mine.mp4", version: 1 }]);
    expect(store.get("A").assetsLink).toBe("https://x.com/theirs.mp4");
  });

  it("approving for the client names the version on screen when the question opened, and loads the new one on a conflict", async () => {
    post("A", { status: "IN_REVIEW" });
    unlisted.add("A");
    await openByLink("A");
    press(/Approve as Client/);
    const dialog = await screen.findByRole("alertdialog");
    changeByOther("A", { caption: "their caption" });
    fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Approve as Client")!);
    await waitFor(() => expect(field("Caption / Copy Notes").value).toBe("their caption"));
    expect(writes.map((w) => [w.path, w.body])).toEqual([["/api/content/A/client-approve", { version: 1 }]]);
    expect(store.get("A").status).toBe("IN_REVIEW");
  });
});

it("approving for the client right after your own save names the saved version, also while the list still reloads", async () => {
  post("A", { status: "IN_REVIEW" });
  await openByLink("A");
  await waitFor(() => expect(screen.getAllByText("Post A").length).toBeGreaterThan(0)); // in the list too
  let release = () => {};
  holdList = new Promise<void>((r) => { release = r; });
  type("Caption / Copy Notes", "new caption");
  press("Save Changes");
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
  press(/Approve as Client/);
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Approve as Client")!);
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[0].body).toEqual({ caption: "new caption", version: 1 });
  expect([writes[1].path, writes[1].body]).toEqual(["/api/content/A/client-approve", { version: 2 }]);
  await waitFor(() => expect(store.get("A").status).toBe("ADMIN_APPROVED"));
  expect(toasts.error).not.toHaveBeenCalled();
  release();
});

describe("approving right after your own change, while the list still reloads", () => {
  const holdTheList = () => {
    let release = () => {};
    holdList = new Promise<void>((r) => { release = r; });
    return release;
  };

  it("as the client, after a new version was uploaded in the drawer", async () => {
    post("A", { status: "IN_REVIEW" });
    await openByLink("A");
    await waitFor(() => expect(screen.getAllByText("Post A").length).toBeGreaterThan(0));
    const release = holdTheList();
    type("File URL *", "https://x.com/v2.mp4");
    press("Upload New Version");
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Uploaded V1"));
    press(/Approve as Client/);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Approve as Client")!);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect([writes[1].path, writes[1].body]).toEqual(["/api/content/A/client-approve", { version: 2 }]);
    await waitFor(() => expect(store.get("A").status).toBe("ADMIN_APPROVED"));
    expect(toasts.error).not.toHaveBeenCalled();
    release();
  });

  it("as the manager in the studio, after a save in the drawer", async () => {
    sessionStorage.setItem("agencyos_content_view", "studio");
    post("A", { status: "IN_REVIEW", createdAt: "2031-01-02T00:00:00.000Z" });
    await openByLink("A");
    await screen.findByText(/Step 1: Approve as Manager/);
    const release = holdTheList();
    type("Caption / Copy Notes", "new caption");
    press("Save Changes");
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
    escape();
    await waitFor(() => expect(screen.queryByText("Edit Content Post")).toBeNull());
    press(/Step 1: Approve as Manager/);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === "Approve")!);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect([writes[1].path, writes[1].body]).toEqual(["/api/content/A/internal-approve", { version: 2 }]);
    await waitFor(() => expect(store.get("A").version).toBe(3));
    expect(toasts.error).not.toHaveBeenCalled();
    release();
  });
});

describe("saving in the drawer while the list still reloads", () => {
  const holdTheList = () => {
    let release = () => {};
    holdList = new Promise<void>((r) => { release = r; });
    return release;
  };
  const inTheList = (title = "Post A") => waitFor(() => expect(screen.getAllByText(title).length).toBeGreaterThan(0));
  const confirmWith = async (label: string) => {
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click([...dialog.querySelectorAll("button")].find((b) => b.textContent === label)!);
  };
  const editAndSave = async (label: string, value: string) => {
    await screen.findByText("Edit Content Post");
    type(label, value);
    press("Save Changes");
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
  };

  it("goes through after your own manager approval in the studio", async () => {
    sessionStorage.setItem("agencyos_content_view", "studio");
    post("A", { status: "IN_REVIEW", createdAt: "2031-01-02T00:00:00.000Z" });
    show(<ContentPage />);
    await screen.findByText(/Step 1: Approve as Manager/);
    const release = holdTheList();
    press(/Step 1: Approve as Manager/);
    await confirmWith("Approve");
    await waitFor(() => expect(store.get("A").version).toBe(2));
    await waitFor(() => expect(toasts.success).toHaveBeenCalled());
    press(/Edit Details/);
    await editAndSave("Caption / Copy Notes", "mine");
    expect(patches()).toEqual([{ caption: "mine", version: 2 }]);
    expect(toasts.error).not.toHaveBeenCalled();
    release();
  });

  it("goes through after your own batch approval in the studio", async () => {
    sessionStorage.setItem("agencyos_content_view", "studio");
    post("A", { status: "IN_REVIEW", createdAt: "2031-01-02T00:00:00.000Z" });
    const server = fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
      if (!String(input?.url ?? input).endsWith("/batch-approve")) return server(input, init);
      expect(JSON.parse(String(init.body))).toEqual({ ids: ["A"], versions: { A: 1 } });
      changeByOther("A", { status: "ADMIN_APPROVED", approvalStatus: "APPROVED" });
      return json({ success: true, count: 1, posts: [store.get("A")], skipped: [], changed: [] });
    }));
    show(<ContentPage />);
    await screen.findByText(/Step 1: Approve as Manager/);
    const release = holdTheList();
    press("Select for batch approval");
    press(/Approve Selected \(1\)/);
    await confirmWith("Approve");
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Approved 1 post(s)."));
    press(/Edit Details/);
    await editAndSave("Caption / Copy Notes", "mine");
    expect(patches()).toEqual([{ caption: "mine", version: 2 }]);
    expect(toasts.error).not.toHaveBeenCalled();
    release();
  });

  it("goes through after your own approval for the client in the drawer", async () => {
    post("A", { status: "IN_REVIEW" });
    await openByLink("A");
    await inTheList();
    const release = holdTheList();
    press(/Approve as Client/);
    await confirmWith("Approve as Client");
    await waitFor(() => expect(screen.queryByText("Edit Content Post")).toBeNull());
    fireEvent.click(screen.getAllByText("Post A")[0]);
    await editAndSave("Content Title / Name", "Mine");
    expect(patches()).toEqual([{ title: "Mine", version: 2 }]);
    expect(toasts.error).not.toHaveBeenCalled();
    release();
  });

  it("shows somebody else's change after the refusal, and the next save goes through", async () => {
    post("A");
    await openByLink("A");
    await inTheList();
    const release = holdTheList();
    changeByOther("A", { caption: "their caption" });
    type("Content Title / Name", "Mine");
    press("Save Changes");
    await waitFor(() => expect(field("Caption / Copy Notes").value).toBe("their caption"));
    expect(field("Content Title / Name").value).toBe("Mine");
    press("Save Changes");
    await waitFor(() => expect(store.get("A")).toMatchObject({ title: "Mine", caption: "their caption", version: 3 }));
    expect(patches()).toEqual([{ title: "Mine", version: 1 }, { title: "Mine", version: 2 }]);
    expect(toasts.error).toHaveBeenCalledTimes(1);
    release();
  });

  it("opens a post by link in its newest version, not the older row of the list", async () => {
    post("A");
    show(<ContentPage />);
    await inTheList();
    const release = holdTheList();
    changeByOther("A", { caption: "their caption" });
    window.history.pushState(null, "", "/content?postId=A");
    await screen.findByText("Edit Content Post");
    expect(field("Caption / Copy Notes").value).toBe("their caption");
    await editAndSave("Content Title / Name", "Mine");
    expect(patches()).toEqual([{ title: "Mine", version: 2 }]);
    release();
  });
});

it("a late answer to an upload does not put the older copy back into the form", async () => {
  post("A");
  unlisted.add("A");
  await openByLink("A");
  let release = () => {};
  holdAnswer = new Promise<void>((r) => { release = r; });
  type("File URL *", "https://x.com/v2.mp4");
  press("Upload New Version");
  await waitFor(() => expect(store.get("A").version).toBe(2));
  holdAnswer = null;
  type("Content Title / Name", "Mine");
  press("Save Changes");
  await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
  await settle();
  press("Save Changes");
  await waitFor(() => expect(store.get("A")).toMatchObject({ title: "Mine", version: 3 }));
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
  release();
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Uploaded V1"));
  await settle();
  expect(field("Content Title / Name").value).toBe("Mine");
  type("Caption / Copy Notes", "next");
  press("Save Changes");
  await waitFor(() => expect(store.get("A")).toMatchObject({ title: "Mine", caption: "next", version: 4 }));
  expect(toasts.error).toHaveBeenCalledTimes(1);
});

it("a late answer to an upload does not put the older copy back after the post was closed and opened again", async () => {
  post("A");
  unlisted.add("A");
  await openByLink("A");
  let release = () => {};
  holdAnswer = new Promise<void>((r) => { release = r; });
  type("File URL *", "https://x.com/v2.mp4");
  press("Upload New Version");
  await waitFor(() => expect(store.get("A").version).toBe(2));
  holdAnswer = null;
  escape();
  const discard = await screen.findByText("Discard").catch(() => null); // only if the drawer asks
  if (discard) fireEvent.click(discard);
  await waitFor(() => expect(screen.queryByText("Edit Content Post")).toBeNull());
  window.history.pushState(null, "", "/content?postId=A");
  await screen.findByText("Edit Content Post");
  type("Content Title / Name", "Mine");
  press("Save Changes");
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
  await settle();
  release();
  await settle();
  expect(field("Content Title / Name").value).toBe("Mine");
  type("Caption / Copy Notes", "next");
  press("Save Changes");
  await waitFor(() => expect(patches()).toEqual([{ title: "Mine", version: 2 }, { caption: "next", version: 3 }]));
  await waitFor(() => expect(store.get("A")).toMatchObject({ title: "Mine", caption: "next", version: 4 }));
  expect(toasts.error).not.toHaveBeenCalled();
});

it("a post somebody else moved to another month shows in that month after the refused save", async () => {
  sessionStorage.setItem("agencyos_content_view", "calendar");
  post("A", { scheduledAt: "2031-01-10" });
  post("B", { scheduledAt: "2031-02-10" });
  const close = async () => {
    escape();
    await waitFor(() => expect(screen.queryByText("Edit Content Post")).toBeNull());
  };
  await openByLink("A", 30_000); // the app's own staleTime
  await close();
  press("Next month");
  await screen.findByText(/Post B/);
  press("Previous month");
  fireEvent.click(await screen.findByText(/Post A/));
  await screen.findByText("Edit Content Post");
  changeByOther("A", { scheduledAt: "2031-02-20" });
  type("Caption / Copy Notes", "mine");
  press("Save Changes");
  await waitFor(() => expect(toasts.error).toHaveBeenCalledTimes(1));
  await settle();
  escape();
  fireEvent.click(await screen.findByText("Discard"));
  await waitFor(() => expect(screen.queryByText("Edit Content Post")).toBeNull());
  press("Next month");
  await screen.findByText(/Post B/);
  expect(await screen.findByText(/Post A/)).toBeTruthy();
});

it("a save answered after the list already shows somebody else's later change keeps that change and saves again", async () => {
  post("A");
  await openByLink("A");
  await waitFor(() => expect(screen.getAllByText("Post A").length).toBeGreaterThan(0));
  let release = () => {};
  holdAnswer = new Promise<void>((r) => { release = r; });
  type("Content Title / Name", "Mine");
  press("Save Changes");
  await waitFor(() => expect(store.get("A").version).toBe(2));
  changeByOther("A", { caption: "their caption" });
  await client.invalidateQueries({ queryKey: ["/api/content-posts"] });
  await waitFor(() => expect(field("Caption / Copy Notes").value).toBe("their caption"));
  release();
  holdAnswer = null;
  await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
  await settle();
  expect(field("Caption / Copy Notes").value).toBe("their caption");
  type("Content Title / Name", "Mine 2");
  press("Save Changes");
  await waitFor(() => expect(patches()).toHaveLength(2));
  expect(patches()[1]).toEqual({ title: "Mine 2", version: 3 });
  await waitFor(() => expect(store.get("A")).toMatchObject({ title: "Mine 2", caption: "their caption", version: 4 }));
  expect(toasts.error).not.toHaveBeenCalled();
});

describe("a save that finishes after the drawer moved on", () => {
  const saveThenDiscard = async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    post("A");
    post("B");
    await openByLink("A");
    await screen.findByText("Post B");
    type("Content Title / Name", "Mine");
    press("Save Changes");
    await waitFor(() => expect(patches()).toHaveLength(1));
    escape();
    fireEvent.click(await screen.findByText("Discard"));
    await waitFor(() => expect(screen.queryByText("Edit Content Post")).toBeNull());
    return release;
  };

  it("does not reopen a drawer that was discarded", async () => {
    const release = await saveThenDiscard();
    release();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
    await settle();
    expect(screen.queryByText("Edit Content Post")).toBeNull();
  });

  it("leaves the form of another post alone", async () => {
    const release = await saveThenDiscard();
    fireEvent.click(screen.getByText("Post B"));
    await screen.findByText("Edit Content Post");
    type("Content Title / Name", "TB my draft");
    release();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
    await settle();
    expect(field("Content Title / Name").value).toBe("TB my draft");
    type("Caption / Copy Notes", "for B");
    press("Save Changes");
    await waitFor(() => expect(store.get("B")).toMatchObject({ title: "TB my draft", caption: "for B" }));
  });

  it("keeps what was typed while the save was running", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    post("A");
    await openByLink("A");
    type("Content Title / Name", "Mine");
    press("Save Changes");
    await waitFor(() => expect(patches()).toHaveLength(1));
    type("Caption / Copy Notes", "typed meanwhile");
    release();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
    await settle();
    expect(field("Caption / Copy Notes").value).toBe("typed meanwhile");
    hold = null;
    press("Save Changes");
    await waitFor(() => expect(patches()[1]).toEqual({ caption: "typed meanwhile", version: 2 }));
  });

  it("keeps a field that was put back to its old value while the save was running", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    post("A");
    await openByLink("A");
    await waitFor(() => expect(screen.getAllByText("Post A").length).toBeGreaterThan(0));
    type("Content Title / Name", "Mine");
    press("Save Changes");
    await waitFor(() => expect(patches()).toHaveLength(1));
    type("Content Title / Name", "Post A");
    release();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post saved"));
    await settle();
    expect(field("Content Title / Name").value).toBe("Post A");
    hold = null;
    press("Save Changes");
    await waitFor(() => expect(patches()[1]).toEqual({ title: "Post A", version: 2 }));
  });

  it("does not close a second new post when the first one is stored", async () => {
    let release = () => {};
    hold = new Promise<void>((r) => { release = r; });
    show(<ContentPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Add Post/ }))[0]);
    await screen.findByText("New Content Post");
    type("Content Title / Name", "First");
    press("Create Post");
    await waitFor(() => expect(writes).toHaveLength(1));
    escape();
    fireEvent.click(await screen.findByText("Discard"));
    await waitFor(() => expect(screen.queryByText("New Content Post")).toBeNull());
    fireEvent.click(screen.getAllByRole("button", { name: /Add Post/ })[0]);
    await screen.findByText("New Content Post");
    type("Content Title / Name", "Second");
    release();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledWith("Post created"));
    await settle();
    expect(field("Content Title / Name").value).toBe("Second");
  });
});

describe("the post form", () => {
  it("asks before a new post that holds only a comment is thrown away", async () => {
    show(<ContentPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: /Add Post/ }))[0]);
    await screen.findByText("New Content Post");
    const comment = screen.getByPlaceholderText(/comment/i);
    fireEvent.change(comment, { target: { value: "Use the blue logo" } });
    fireEvent.keyDown(comment, { key: "Enter" });
    await screen.findByText("Use the blue logo");
    escape();
    expect(await screen.findByText("Discard changes?")).toBeTruthy();
  });

  it("shows custom properties read-only to an employee", async () => {
    session.user = EMPLOYEE;
    post("A", { customProperties: [{ key: "Mood", value: "calm" }] });
    await openByLink("A");
    expect(screen.queryByRole("button", { name: "Add Property" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove property" })).toBeNull();
    expect(field("Property name").disabled).toBe(true);
    expect(field("Value").disabled).toBe(true);
  });

  it.each([
    ["ADMIN_APPROVED", {}, true, /move it back to a production stage/],
    ["COMPLETED", {}, true, /already published, so it cannot be reopened/],
    ["ADMIN_APPROVED", { needsRevision: "true" }, false, /move it back to a production stage/], // an older flag can be taken off
    ["IN_REVIEW", {}, false, null],
  ])("revision flag on a post that is %s %j: locked %s", async (status, over, locked, text) => {
    post("A", { status, approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", ...over });
    await openByLink("A");
    const flag = screen.getByLabelText("Needs revision flag");
    expect(flag.hasAttribute("disabled") || flag.getAttribute("aria-disabled") === "true").toBe(locked);
    if (text) expect(screen.getByText(text)).toBeTruthy();
    else expect(screen.queryByText(/To reopen an approved post/)).toBeNull();
    expect(Boolean(screen.queryByText(/stays with its client/))).toBe(status === "COMPLETED");
  });
});

it("the employee's Editing tab leaves out posts that cannot be handed in", async () => {
  session.user = EMPLOYEE;
  post("approved", { status: "ADMIN_APPROVED", needsRevision: "true", editorId: "me" });
  show(<EmployeeContentPage />);
  await screen.findByText(/My Active Queue \(1\)/);
  expect(screen.getByText(/Editing & Post-Production \(0\)/)).toBeTruthy();
  cleanup();
  post("review", { status: "IN_REVIEW", needsRevision: "true", editorId: "me" });
  show(<EmployeeContentPage />);
  expect(await screen.findByText(/Editing & Post-Production \(1\)/)).toBeTruthy();
});

describe("Done in the day dialog", () => {
  const dialog = (over: object, props: object = {}) => {
    const noop = () => {};
    show(
      <DayPostsDialog date="2099-01-02" posts={[post("A", { scheduledAt: "2099-01-02", ...over })] as any} users={[]} clients={[]} activeClientId="" currentUserId="me"
        canManage onClose={noop} onOpen={noop} onCreateOn={noop} onAssign={noop} onAssignPublisher={noop} onMarkDone={noop} onPreview={noop} {...props} />,
    );
    return screen.queryByRole("button", { name: "Done" }) as HTMLButtonElement | null;
  };

  it("is off with the reason until the post is approved", () => {
    expect(dialog({ status: "IN_REVIEW" })?.disabled).toBe(true);
    expect(screen.getByText(/once it is approved/)).toBeTruthy();
    cleanup();
    expect(dialog({ status: "SCHEDULED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED" })?.disabled).toBe(false);
    expect(screen.queryByText(/approved/i)).toBeNull();
    cleanup();
    expect(dialog({ status: "IN_REVIEW" }, { canManage: false })).toBeNull();
    expect(screen.queryByText(/once it is approved/)).toBeNull();
  });
});

describe("the delivery panel", () => {
  const approved = { status: "SCHEDULED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED", assetsLink: "https://x.com/a.mp4" };

  it("sends a final file only with a real link", async () => {
    show(<DeliveryLifecyclePanel post={post("A", approved)} />);
    type("File Name", "Final cut");
    type("Link to the Final File", "Google Drive > Client > January");
    press("Mark Final Asset Uploaded");
    expect(toasts.error).toHaveBeenCalledWith("The link to the final file must be a full link that starts with https://");
    expect(writes).toEqual([]);
    type("Link to the Final File", "https://x.com/a.mp4");
    press("Mark Final Asset Uploaded");
    await waitFor(() => expect(writes[0]?.body).toMatchObject({ finalStorageLocation: "https://x.com/a.mp4" }));
  });

  it("checks the live and the proof link before sending", async () => {
    show(<DeliveryLifecyclePanel post={post("A", { ...approved, finalUploadStatus: "UPLOADED" })} />);
    type("Client Account", "@acme");
    type("Live Published URL", "instagram.com/p/1");
    type("Proof Screenshot URL", "/api/uploads/proof.png");
    press("Submit Live URL");
    expect(toasts.error).toHaveBeenCalledWith("The live post link must be a full link that starts with https://");
    expect(writes).toEqual([]);
    type("Live Published URL", "https://instagram.com/p/1");
    press("Submit Live URL");
    await waitFor(() => expect(writes).toHaveLength(1));
  });
});
