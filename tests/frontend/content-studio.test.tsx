// @vitest-environment jsdom
// The approval studio names the version it saw, so it never approves or overwrites a change nobody looked at.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { PCApprovalStudio } from "../../artifacts/agency-os/src/components/content/pc-approval-studio";

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", systemRole: "MANAGER" } }) }));
vi.mock("sonner", () => ({ toast: toasts }));

let store: Map<string, any>;
let writes: Array<{ path: string; body: any }>;
let refreshes: number;
/** False: the list on screen stays as it was, as while a refresh is still on its way. */
let listFollows: boolean;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const change = (id: string, over: object) => {
  const next = { ...store.get(id), ...over, version: store.get(id).version + 1 };
  store.set(id, next);
  return next;
};

beforeEach(() => {
  store = new Map();
  writes = [];
  refreshes = 0;
  listFollows = true;
  vi.stubGlobal("fetch", vi.fn(async (input: any, init: RequestInit = {}) => {
    const path = String(input);
    if (path === "/api/uploads") return json({ url: `/api/uploads/new${writes.length}.png` });
    if (path.endsWith("/ai-script-generate")) return json({ success: true, conceptHook: "h", scriptBody: "b", scriptScenes: [], shotList: [] });
    const body = JSON.parse(String(init.body));
    writes.push({ path, body });
    if (path.endsWith("/batch-approve")) {
      const changed = body.ids.filter((id: string) => body.versions?.[id] !== store.get(id).version);
      if (changed.length === body.ids.length) return json({ error: { message: "Nothing was approved", code: "VERSION_CONFLICT" } }, 409);
      return json({ success: true, count: body.ids.length - changed.length, skipped: changed, changed });
    }
    const [, id, action] = path.match(/^\/api\/content\/([^/]+)(?:\/(.+))?$/)!;
    if (body.version !== undefined && body.version !== store.get(id).version) return json({ error: { message: "Someone else changed this post", code: "VERSION_CONFLICT" } }, 409);
    const { version: _v, action: _a, payload: _p, ...fields } = body;
    const row = change(id, action === "internal-approve" ? { internalApprovalStatus: "APPROVED" } : action === "client-approve" ? { approvalStatus: "APPROVED", status: "ADMIN_APPROVED" } : fields);
    return json(action ? { success: true, post: row } : row);
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function open(...posts: object[]) {
  posts.forEach((p, i) => {
    const row = { id: `p${i + 1}`, title: `Post ${i + 1}`, status: "PRODUCTION", contentType: "POST", clientId: "c1", clientName: "Acme", scheduledAt: "2099-01-02", version: 5, ...p };
    store.set(row.id, row);
  });
  function Host() {
    const [list, setList] = useState([...store.values()]);
    return <PCApprovalStudio posts={list} clients={[]} onRefresh={() => { refreshes += 1; if (listFollows) setList([...store.values()]); }} onOpenEdit={() => {}} />;
  }
  render(<QueryClientProvider client={new QueryClient()}><ConfirmProvider><Host /></ConfirmProvider></QueryClientProvider>);
}
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const confirmWith = async (name: string, before = () => {}) => {
  const dialog = await screen.findByRole("alertdialog");
  before();
  fireEvent.click(within(dialog).getByRole("button", { name }));
};
const upload = (name = "cut.png") =>
  fireEvent.change(document.querySelectorAll('input[type="file"]')[0], { target: { files: [new File(["x"], name, { type: "image/png" })] } });
const versions = () => writes.map((w) => w.body.version);

describe("saves", () => {
  it("does not lose the slide somebody else replaced, and saves after the refresh", async () => {
    open({ mediaFiles: ["/s1.png", "/s2.png"], mediaUrls: ["/s1.png", "/s2.png"], assetsLink: "/s1.png" });
    change("p1", { mediaFiles: ["/s1.png", "/theirs.png"] });
    upload();
    await waitFor(() => expect(toasts.error).toHaveBeenCalledWith("Someone else changed this post"));
    expect(versions()).toEqual([5]);
    expect(refreshes).toBe(1);
    upload();
    await waitFor(() => expect(store.get("p1").mediaFiles).toEqual(["/api/uploads/new1.png", "/theirs.png"]));
    expect(versions()).toEqual([5, 6]);
  });

  it("two uploads in a row keep both slides, also before the list was refreshed", async () => {
    listFollows = false;
    open({ mediaFiles: ["/s1.png", "/s2.png"], mediaUrls: ["/s1.png", "/s2.png"], assetsLink: "/s1.png" });
    upload();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    press("Next slide");
    upload();
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(2));
    expect(store.get("p1").mediaFiles).toEqual(["/api/uploads/new0.png", "/api/uploads/new1.png"]);
    expect(versions()).toEqual([5, 6]);
  });

  it("quick clicks on the shot list and the QC bar follow each other instead of conflicting", async () => {
    open({ shotList: [{ id: "a", shotNumber: 1 }, { id: "b", shotNumber: 2 }] });
    press("Shot List");
    const shots = screen.getAllByRole("button", { name: "Mark shot as captured" });
    fireEvent.click(shots[0]);
    fireEvent.click(shots[1]);
    press("Hook (3s)");
    await waitFor(() => expect(writes).toHaveLength(3));
    await waitFor(() => expect(store.get("p1").version).toBe(8));
    expect(versions().sort()).toEqual([5, 6, 7]);
    expect(store.get("p1").shotList.every((s: any) => s.isCaptured)).toBe(true);
    expect(store.get("p1").qcChecklist).toEqual({ hookChecked: true });
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it("a QC click on an outdated post is refused and shows what is stored", async () => {
    open({ qcChecklist: {} });
    change("p1", { qcChecklist: { ctaIncluded: true } });
    press("Hook (3s)");
    await waitFor(() => expect(toasts.error).toHaveBeenCalled());
    expect(store.get("p1").qcChecklist).toEqual({ ctaIncluded: true });
    expect(refreshes).toBe(1);
    press("Hook (3s)");
    await waitFor(() => expect(store.get("p1").qcChecklist).toEqual({ ctaIncluded: true, hookChecked: true }));
  });

  it("the external link and the script template send the version", async () => {
    open({});
    fireEvent.change(screen.getByLabelText("Or paste Drive / Dropbox URL"), { target: { value: "https://x.com/a.mp4" } });
    press("Save");
    await waitFor(() => expect(writes).toHaveLength(1));
    cleanup();
    open({});
    press("Hook Template");
    fireEvent.click(await screen.findByRole("button", { name: "Insert Template" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[0].body).toMatchObject({ assetsLink: "https://x.com/a.mp4", version: 5 });
    expect(writes[1].body).toMatchObject({ conceptHook: "h", version: 5 });
  });
});

describe("replacing an approved file", () => {
  const approved = { status: "SCHEDULED", approvalStatus: "APPROVED", internalApprovalStatus: "APPROVED" };

  it("asks first: nothing is sent until it is confirmed", async () => {
    open({ ...approved, mediaFiles: ["/s1.png"] });
    upload();
    await confirmWith("Cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(fetch).not.toHaveBeenCalled();
    upload();
    await confirmWith("Replace file");
    await waitFor(() => expect(writes).toHaveLength(1));
  });

  it("asks for an external link too", async () => {
    open(approved);
    fireEvent.change(screen.getByLabelText("Or paste Drive / Dropbox URL"), { target: { value: "https://x.com/a.mp4" } });
    press("Save");
    expect((await screen.findByRole("alertdialog")).textContent).toContain("withdraws the approval");
    expect(writes).toEqual([]);
  });

  it("does not ask on a post in production", async () => {
    open({ mediaFiles: ["/s1.png"] });
    upload();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

describe("approvals", () => {
  it("name the version from when the question opened, and refresh on a conflict", async () => {
    open({ status: "IN_REVIEW" });
    press(/Approve as Manager/);
    await confirmWith("Approve", () => change("p1", { assetsLink: "https://x.com/b.mp4" }));
    await waitFor(() => expect(refreshes).toBe(1));
    expect(writes).toEqual([{ path: "/api/content/p1/internal-approve", body: { version: 5 } }]);
    expect(store.get("p1").internalApprovalStatus).toBeUndefined();
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it("manager and client approval one after the other do not conflict", async () => {
    listFollows = false;
    open({ status: "IN_REVIEW" });
    press(/Approve as Manager/);
    await confirmWith("Approve");
    await waitFor(() => expect(writes).toHaveLength(1));
    await waitFor(() => expect(toasts.success).toHaveBeenCalledTimes(1));
    press(/Approve as Client/);
    await confirmWith("Approve as Client");
    await waitFor(() => expect(store.get("p1").status).toBe("ADMIN_APPROVED"));
    expect(versions()).toEqual([5, 6]);
  });

  it("a batch says which posts were not approved because they changed", async () => {
    open({ status: "IN_REVIEW" }, { status: "IN_REVIEW", version: 9 });
    screen.getAllByRole("button", { name: "Select for batch approval" }).forEach((b) => fireEvent.click(b));
    press(/Approve Selected \(2\)/);
    await confirmWith("Approve", () => change("p2", { caption: "x" }));
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    expect(writes[0].body.versions).toEqual({ p1: 5, p2: 9 });
    expect(toasts.warning.mock.calls[0][0]).toContain("Post 2");
    expect(toasts.warning.mock.calls[0][0]).not.toContain("Post 1");
    expect(toasts.success).toHaveBeenCalledWith("Approved 1 post(s).");
  });
});

it("says why the buttons are off on a published post", () => {
  open({ status: "PUBLISHED", mediaFiles: ["/s1.png"] });
  expect((screen.getByRole("button", { name: "Editor" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/cannot be sent back into production/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "Replace" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText(/its creative cannot be replaced/)).toBeTruthy();
  press(/Grid/);
  expect(document.querySelectorAll('[title*="its creative cannot be replaced"]').length).toBeGreaterThan(0);
});
