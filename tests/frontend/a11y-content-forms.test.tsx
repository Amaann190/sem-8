// @vitest-environment jsdom
// The labels of the content forms belong to their controls (x-a11y-design#6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { ContentShareDialog } from "../../artifacts/agency-os/src/components/content/content-share-dialog";
import { DeliveryLifecyclePanel } from "../../artifacts/agency-os/src/components/content/DeliveryLifecyclePanel";
import { PCApprovalStudio } from "../../artifacts/agency-os/src/components/content/pc-approval-studio";
import ContentPage from "../../artifacts/agency-os/src/pages/content";
import EmployeeContentPage from "../../artifacts/agency-os/src/pages/employee/content";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "me", name: "Mira", systemRole: "MANAGER", allowedModules: ["content", "clients"] } }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

const POST = {
  id: "A", title: "Post A", caption: "", status: "PRODUCTION", contentType: "POST", platform: "INSTAGRAM", clientId: "c1", clientName: "Acme",
  scheduledAt: "2099-01-02", currentOwnerId: "me", version: 1,
};
const CLIENT = { id: "c1", companyName: "Acme", status: "ACTIVE" };
let post: typeof POST & Record<string, unknown>;
let clients: Array<typeof CLIENT>;

beforeEach(() => {
  post = POST;
  clients = [CLIENT];
  sessionStorage.setItem("agencyos_content_view", "list");
  window.history.replaceState(null, "", "/content");
  vi.stubGlobal("fetch", vi.fn(async (input: any) => {
    const { pathname } = new URL(String(input?.url ?? input), "http://x");
    const body = pathname === "/api/content-posts" ? [post] : /^\/api\/content(-posts)?\/A$/.test(pathname) ? post : pathname === "/api/clients" ? clients : [];
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (ui: ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>);
const showStudio = () => show(<PCApprovalStudio posts={[post] as any} clients={clients as any} onRefresh={() => {}} onOpenEdit={() => {}} />);
const settle = () => new Promise((r) => setTimeout(r, 50));

/** The control that the visible label with this text belongs to. */
function controlOf(text: string, inside: HTMLElement = document.body): HTMLElement {
  const label = within(inside).getByText(text, { selector: "label" }) as HTMLLabelElement;
  expect(label.control, text).not.toBeNull();
  return label.control!;
}
/** A click on the label of a select focuses it and does not open its list. */
async function focusesSelect(text: string, inside?: HTMLElement) {
  const trigger = controlOf(text, inside);
  expect(trigger.getAttribute("role"), text).toBe("combobox");
  fireEvent.click(within(inside ?? document.body).getByText(text, { selector: "label" }));
  await settle();
  expect(document.activeElement, text).toBe(trigger);
  expect(trigger.getAttribute("aria-expanded"), text).toBe("false");
}
const hintOf = (control: HTMLElement) =>
  (control.getAttribute("aria-describedby") ?? "").split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
/** jsdom does not move the focus for a click on the label of a text field, so its control is what is checked. */
const labelsFields = (labels: string[], inside?: HTMLElement) => {
  const found = labels.map((text) => controlOf(text, inside));
  for (const control of found) expect(["INPUT", "TEXTAREA"]).toContain(control.tagName);
  expect(new Set(found).size).toBe(labels.length);
};

describe("the approval studio", () => {
  it("the labels in the fast-track dialog focus their fields", async () => {
    showStudio();
    fireEvent.click(screen.getByRole("button", { name: "Fast-Track Upload" }));
    const dialog = await screen.findByRole("dialog");
    for (const label of ["Client", "Platform", "Format"]) await focusesSelect(label, dialog);
  });

  it("the labels of the role choices focus them, and the template topic is labelled", async () => {
    showStudio();
    for (const label of ["Strategist / Scriptwriter:", "Videographer (Shoot):", "Video Editor / Designer:"]) await focusesSelect(label);
    fireEvent.click(screen.getByRole("button", { name: "Script Template" }));
    labelsFields(["Topic or Inspiration Reference"], await screen.findByRole("dialog"));
  });

  // The theme colour is under 4.5:1 on these two surfaces (x-a11y-design#5).
  it("the format name on the dark phone overlay does not use the theme colour", () => {
    showStudio();
    fireEvent.click(screen.getByRole("button", { name: /Grid/ }));
    const overlay = screen.getAllByText("Post A").map((el) => el.closest<HTMLElement>("[class*='bg-black/80']")).find(Boolean)!;
    const format = within(overlay).getByText("POST");
    expect(format.classList).toContain("text-violet-300");
    expect(format.classList).not.toContain("text-primary");
  });

  it("the client initials on the tinted header of the empty post stand on the lighter tint", () => {
    showStudio();
    const initials = screen.getByText("AC", { selector: ".text-primary" });
    expect(initials.closest("[class*='bg-muted/20']")).not.toBeNull();
    expect(initials.classList).toContain("bg-primary/10");
  });
});

describe("the content drawer", () => {
  const open = async () => {
    window.history.replaceState(null, "", "/content?postId=A");
    show(<ContentPage />);
    await screen.findByText("Edit Content Post");
  };

  it("links every label to its own field", async () => {
    await open();
    labelsFields(["Content Title / Name", "Post Date", "Task Due Date", "Shoot Date", "Media File / Assets Link", "Caption / Copy Notes"]);
    for (const label of ["Status", "Format", "Client", "Assign Task Directly To", "Publisher / Upload Authority (Who Posts Live)"]) await focusesSelect(label);
    expect(screen.getByLabelText("Task Due Date")).toBe(controlOf("Task Due Date"));
    expect(hintOf(controlOf("Assign Task Directly To"))).toContain("creates and updates a linked task");
    expect(hintOf(controlOf("Client"))).toBe("");
  });

  // As labels these headings had the normal line height of small text: text-xs replaced leading-none in the class merge.
  it("keeps the line height of the section headings", async () => {
    await open();
    for (const heading of ["Content Activity & Approval History", "Team & Client Comments", "Custom Properties"]) {
      expect(screen.getByText(heading, { selector: "p" }).classList, heading).not.toContain("leading-none");
    }
  });

  it("says why the client of a published post is locked, and what else is wrong", async () => {
    post = { ...POST, status: "COMPLETED" };
    await open();
    await waitFor(() => expect(hintOf(controlOf("Client"))).toBe("This post is already published, so it stays with its client."));
    cleanup();
    clients = [];
    await open();
    await waitFor(() => expect(hintOf(controlOf("Client"))).toMatch(/stays with its client\.No clients are available/));
  });
});

it("the delivery panel labels its fields and marks them required", () => {
  show(<DeliveryLifecyclePanel post={post as any} />);
  const labels = ["File Name", "File Type / Version", "Link to the Final File", "Platform", "Client Account", "Live Published URL", "Proof Screenshot URL"];
  labelsFields(labels);
  for (const label of labels) {
    expect(controlOf(label).getAttribute("aria-required"), label).toBe("true");
    expect((controlOf(label) as HTMLInputElement).required, label).toBe(false); // the panel keeps its own messages
  }
});

it("the share dialog labels its fields and ties the notes to the client choice", async () => {
  const props = { open: true, onOpenChange: () => {}, clientId: "", onClientIdChange: () => {}, clientsLoading: false, shareMutation: { isPending: false } } as any;
  show(<ContentShareDialog {...props} clients={clients} />);
  labelsFields(["Link Label", "Expiration Date (Optional)"]);
  await focusesSelect("Client calendar");
  expect(hintOf(controlOf("Client calendar"))).toBe("Each secure link is limited to one client’s calendar.");
  cleanup();
  show(<ContentShareDialog {...props} clients={[]} />);
  expect(hintOf(controlOf("Client calendar"))).toContain("No clients are available to share.");
});

describe("the employee content page", () => {
  it("labels the fast-track form", async () => {
    show(<EmployeeContentPage />);
    fireEvent.click(await screen.findByRole("tab", { name: /Fast-Track/ }));
    for (const label of ["Client", "Platform", "Format"]) await focusesSelect(label);
  });

  it("labels the hand-off and the approval dialog", async () => {
    post = { ...POST, status: "SHOOTING" };
    show(<EmployeeContentPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Hand Off Footage" }));
    const handOff = await screen.findByRole("dialog");
    labelsFields(["Raw Footage Link (Google Drive / NAS)", "On-Set Notes & Best Takes"], handOff);
    await focusesSelect("Assign Video Editor", handOff);
    cleanup();

    post = POST;
    show(<EmployeeContentPage />);
    fireEvent.click(await screen.findByRole("tab", { name: /Editing & Post-Production/ }));
    fireEvent.click(await screen.findByRole("button", { name: /Upload Finished Edit/ }));
    labelsFields(["Deliverable Video / File URL", "Version Notes"], await screen.findByRole("dialog"));
  });
});
