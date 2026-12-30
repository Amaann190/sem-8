// @vitest-environment jsdom
// The task dialogs: every visible label belongs to its own control (x-a11y-design#6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { CreateTaskDialog } from "../../artifacts/agency-os/src/components/tasks/dialogs/create-task-dialog";
import { QuickAddSubprojectDialog } from "../../artifacts/agency-os/src/components/tasks/dialogs/quick-add-subproject-dialog";
import { RejectTaskDialog } from "../../artifacts/agency-os/src/components/tasks/dialogs/reject-task-dialog";
import { TaskEditDialog } from "../../artifacts/agency-os/src/components/tasks/dialogs/task-edit-dialog";
import { EditApprovedTaskDialog } from "../../artifacts/agency-os/src/components/tasks/employee/edit-approved-task-dialog";
import { EditRequestDialog } from "../../artifacts/agency-os/src/components/tasks/employee/edit-request-dialog";
import { RequestTaskDialog } from "../../artifacts/agency-os/src/components/tasks/employee/request-task-dialog";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const noop = () => {};
const settle = () => new Promise((r) => setTimeout(r, 50));
const base = { open: true, onOpenChange: noop, isPending: false, onSubmit: noop };
const projects: any[] = [{ id: "p1", name: "Site" }];
const users: any[] = [{ id: "u1", name: "Asha" }];
const task: any = {
  id: "t1", title: "Poster", status: "TODO", priority: "HIGH", projectId: "p1", projectName: "Site", subprojectId: null,
  assigneeId: "u1", coAssignees: [], description: "", dueDate: "2026-12-31T00:00:00.000Z", deliverables: "", attachments: [],
};

async function show(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>);
  await settle();
  return screen.getByRole("dialog");
}

/** The visible label with exactly this text. */
function labelIn(dialog: HTMLElement, text: string): HTMLLabelElement {
  const found = [...dialog.querySelectorAll("label")].filter((l) => l.textContent === text);
  expect(found, text).toHaveLength(1);
  return found[0];
}

const createDialog = (over = {}) => (
  <CreateTaskDialog {...base} defaultStatus="TODO" projects={projects} users={users} {...over} />
);
const editDialog = (isManager: boolean) => (
  <TaskEditDialog {...base} variant="edit" task={task} projects={projects} users={users} isManager={isManager} onAttachmentsChanged={noop} />
);

const LINK = "Design Link / Google Drive / Figma / Canva (Optional)";
const dialogs: Array<[string, () => ReactElement, string[]]> = [
  ["new task", createDialog, [
    "Title", "Status", "Priority", "Project", "Subproject (Module)", "Primary Assignee", "Start Date", "Due Date", "Description",
    "Objective", "Requirements", "Deliverables", "Notes", "Assignment Note (visible to assignee)",
  ]],
  ["edit task", () => editDialog(true), [
    "Title", "Status", "Priority", "Project", "Subproject (Module)", "Primary Assignee", "Start Date", "Due Date", "Description",
    "Objective", "Requirements", LINK, "Deliverables (Notes or External Link)", "Notes", "Assignment Note (reminder for assignee)",
  ]],
  ["request task", () => <RequestTaskDialog {...base} canViewProjects projects={projects} />, [
    "Task Title", "Priority", "Project", "Subproject (Module)", "Due Date", "Description / Motivation",
  ]],
  ["edit request", () => <EditRequestDialog {...base} task={task} canViewProjects projects={projects} />, [
    "Task Title", "Priority", "Project", "Due Date", "Description / Motivation",
  ]],
  ["edit approved task", () => <EditApprovedTaskDialog {...base} task={task} canViewProjects onAttachmentsChanged={noop} />, [
    "Task Title (Locked)", "Priority (Locked)", "Project (Locked)", "Status", "Due Date (Locked)", LINK, "Description & Progress Notes",
  ]],
  ["quick add subproject", () => <QuickAddSubprojectDialog open onOpenChange={noop} project={projects[0]} onCreated={noop} />, ["Subproject Name"]],
  ["reject task", () => <RejectTaskDialog {...base} reason="" onReasonChange={noop} onConfirm={noop} />, ["Rejection Remarks"]],
];

describe.each(dialogs)("%s", (_name, ui, labels) => {
  it("links every label to a control of its own", async () => {
    const dialog = await show(ui());
    const controls = labels.map((text) => {
      const control = labelIn(dialog, text).control;
      expect(control, text).not.toBeNull();
      expect(within(dialog).getAllByLabelText(text), text).toEqual([control]);
      return control;
    });
    expect(new Set(controls).size).toBe(labels.length);
    // No label is left without a control, whether it is listed above or not.
    expect([...dialog.querySelectorAll("label")].filter((l) => !l.control).map((l) => l.textContent)).toEqual([]);
  });
});

describe("new task", () => {
  it.each(["Status", "Priority", "Project", "Primary Assignee"])("a click on %s focuses its select and leaves the list closed", async (text) => {
    const dialog = await show(createDialog());
    fireEvent.click(labelIn(dialog, text));
    await settle();
    const select = within(dialog).getByRole("combobox", { name: text });
    expect(document.activeElement).toBe(select);
    expect(select.getAttribute("aria-expanded")).toBe("false");
  });

  it.each(["Title", "Due Date", "Description", "Assignment Note (visible to assignee)"])("a click on %s goes to its field", async (text) => {
    const dialog = await show(createDialog());
    const label = labelIn(dialog, text);
    // jsdom clicks the control but does not move the focus the way a browser does, so the click is what is checked.
    const clicked = vi.fn();
    label.control!.addEventListener("click", clicked);
    expect(fireEvent.click(label)).toBe(true);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("tells a screen reader that the title is required, without the browser's own message", async () => {
    const dialog = await show(createDialog());
    const title = within(dialog).getByRole("textbox", { name: "Title" }) as HTMLInputElement;
    expect(title.getAttribute("aria-required")).toBe("true");
    expect(title.required).toBe(false);
  });
});

describe("a title that is missing", () => {
  it.each([
    ["new task", (onSubmit: () => void) => createDialog({ onSubmit }), "Title"],
    ["request task", (onSubmit: () => void) => <RequestTaskDialog {...base} onSubmit={onSubmit} canViewProjects projects={projects} />, "Task Title"],
  ] as const)("%s says so at the field, also for blanks", async (_name, ui, label) => {
    const onSubmit = vi.fn();
    const dialog = await show(ui(onSubmit));
    const title = within(dialog).getByRole("textbox", { name: label });
    for (const value of ["", "   "]) {
      fireEvent.change(title, { target: { value } });
      fireEvent.submit(dialog.querySelector("form")!);
      await settle();
      expect(title.getAttribute("aria-invalid")).toBe("true");
      expect(within(dialog).getByRole("alert").textContent).toBe("Required");
    }
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("edit task", () => {
  it("names the status select Status, and describes it with the approval note for people who cannot approve", async () => {
    const dialog = await show(editDialog(false));
    const status = within(dialog).getByRole("combobox", { name: "Status" });
    expect(document.getElementById(status.getAttribute("aria-describedby")!)?.textContent).toMatch(/require manager approval/);
    cleanup();
    const manager = await show(editDialog(true));
    expect(within(manager).getByRole("combobox", { name: "Status" }).hasAttribute("aria-describedby")).toBe(false);
  });

  it("still submits the values of the selects and the typed text", async () => {
    const onSubmit = vi.fn();
    const dialog = await show(
      <TaskEditDialog {...base} onSubmit={onSubmit} variant="edit" task={task} projects={projects} users={users} isManager onAttachmentsChanged={noop} />,
    );
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Poster 2" } });
    fireEvent.submit(dialog.querySelector("form")!);
    expect(Object.fromEntries(onSubmit.mock.calls[0][0])).toEqual({
      title: "Poster 2", status: "TODO", priority: "HIGH", projectId: "p1", subprojectId: "none", assigneeId: "u1", coAssignees: "[]",
      startDate: "", dueDate: "2026-12-31", description: "", objective: "", requirements: "", deliverables: "", notes: "", assignmentNote: "",
    });
  });
});
