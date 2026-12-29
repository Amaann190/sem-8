// @vitest-environment jsdom
// Form dialogs keep typed work on Escape, a backdrop click and the X until the person confirms (x-a11y-design#0).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { Dialog, DialogContent, DialogTitle } from "../../artifacts/agency-os/src/components/ui/dialog";
import { Sheet, SheetContent, SheetTitle } from "../../artifacts/agency-os/src/components/ui/sheet";
import { ProjectFormDialog } from "../../artifacts/agency-os/src/components/projects/project-form-dialog";
import { EditClientDialog } from "../../artifacts/agency-os/src/components/clients/edit-client-dialog";
import { MeetingFormDialog } from "../../artifacts/agency-os/src/components/meetings/meeting-form-dialog";
import { CreateTaskDialog } from "../../artifacts/agency-os/src/components/tasks/dialogs/create-task-dialog";
import { TaskEditDialog } from "../../artifacts/agency-os/src/components/tasks/dialogs/task-edit-dialog";
import { RequestTaskDialog } from "../../artifacts/agency-os/src/components/tasks/employee/request-task-dialog";
import { EditRequestDialog } from "../../artifacts/agency-os/src/components/tasks/employee/edit-request-dialog";
import { LeadFormDialog } from "../../artifacts/agency-os/src/components/sales/lead-form-dialog";
import { EditApprovedTaskDialog } from "../../artifacts/agency-os/src/components/tasks/employee/edit-approved-task-dialog";

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const question = () => screen.queryByText("Discard changes?");
const settle = () => new Promise((r) => setTimeout(r, 50));

function show(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>);
}

describe.each([
  ["Dialog", Dialog, DialogContent, DialogTitle, "dialog"],
  ["Sheet", Sheet, SheetContent, SheetTitle, "sheet"],
] as any[])("%s with unsavedChanges", (_name, Root, Content, Title, slot) => {
  const onChange = vi.fn();
  function Form({ dirty }: { dirty?: boolean | (() => boolean) }) {
    const [open, setOpen] = useState(true);
    return (
      <Root open={open} onOpenChange={(next: boolean) => { onChange(next); setOpen(next); }} unsavedChanges={dirty}>
        <Content>
          <Title>Form</Title>
          <input aria-label="Field" />
          <button onClick={() => setOpen(false)}>Cancel form</button>
        </Content>
      </Root>
    );
  }
  beforeEach(() => onChange.mockClear());

  const dismissals: Array<[string, () => void]> = [
    ["Escape", () => fireEvent.keyDown(screen.getByText("Form"), { key: "Escape" })],
    ["the X", () => fireEvent.click(screen.getByText("Close"))],
    ["the backdrop", () => {
      const backdrop = document.querySelector(`[data-slot="${slot}-overlay"]`)!;
      fireEvent.pointerDown(backdrop); fireEvent.mouseDown(backdrop); fireEvent.mouseUp(backdrop); fireEvent.click(backdrop);
    }],
  ];

  it.each(dismissals)("%s asks, stays open on Keep editing, closes on Discard", async (_how, dismiss) => {
    show(<Form dirty />);
    await settle();
    dismiss();
    fireEvent.click(await screen.findByText("Keep editing"));
    await waitFor(() => expect(question()).toBeNull());
    expect(screen.queryByText("Form")).not.toBeNull();
    expect(onChange).not.toHaveBeenCalled();

    await settle();
    dismiss();
    fireEvent.click(await screen.findByText("Discard"));
    await waitFor(() => expect(screen.queryByText("Form")).toBeNull());
    expect(onChange.mock.calls).toEqual([[false]]);
  });

  it.each(dismissals)("%s closes at once when nothing was changed", async (_how, dismiss) => {
    for (const dirty of [false, undefined]) {
      show(<Form dirty={dirty} />);
      await settle();
      dismiss();
      await waitFor(() => expect(screen.queryByText("Form")).toBeNull());
      expect(question()).toBeNull();
      cleanup();
    }
  });

  it.each(dismissals)("%s, then Keep editing: focus goes back to the field", async (_how, dismiss) => {
    show(<Form dirty />);
    await settle();
    const field = screen.getByLabelText("Field");
    field.focus();
    if (_how === "the backdrop") field.blur(); // what a real press on the backdrop does
    dismiss();
    fireEvent.click(await screen.findByText("Keep editing"));
    await waitFor(() => expect(document.activeElement).toBe(field));
  });

  it("drops the question when the form closes underneath it, as after a finished save", async () => {
    show(<Form dirty />);
    await settle();
    dismissals[0][1]();
    await screen.findByText("Discard changes?");
    fireEvent.click(screen.getByText("Cancel form"));
    await waitFor(() => expect(question()).toBeNull());
    expect(screen.queryByText("Form")).toBeNull();
  });

  it.each([["a value", (d: boolean) => d], ["a function", (d: boolean) => () => d]])(
    "drops the question when the work is saved underneath it and the form stays open (%s)",
    async (_kind, dirty) => {
      function Saved() {
        const [unsaved, setUnsaved] = useState(true);
        return <><button onClick={() => setUnsaved(false)}>save finishes</button><Form dirty={dirty(unsaved)} /></>;
      }
      show(<Saved />);
      await settle();
      dismissals[0][1]();
      await screen.findByText("Discard changes?");
      fireEvent.click(screen.getByText("save finishes"));
      await waitFor(() => expect(question()).toBeNull());
      expect(screen.queryByText("Form")).not.toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("never asks for the form's own Cancel button", async () => {
    show(<Form dirty />);
    fireEvent.click(screen.getByText("Cancel form"));
    await waitFor(() => expect(screen.queryByText("Form")).toBeNull());
    expect(question()).toBeNull();
  });
});

const noop = () => {};
const task: any = {
  id: "t1", title: "Old title", status: "TODO", priority: "HIGH", projectId: null, assigneeId: "u1", coAssignees: ["u2"],
  description: "line one\r\nline two", dueDate: "2026-12-31T00:00:00.000Z", deliverables: "", attachments: [],
};
const users: any[] = [{ id: "u1", name: "Asha" }, { id: "u2", name: "Ravi" }];
const client: any = { id: "c1", companyName: "Acme", notes: "a\r\nb", deliverableQuotas: [] };
const meeting: any = {
  id: "m1", title: "[SHOOT] Launch", description: "", startTime: "2026-12-30T05:00:00.000Z", endTime: "2026-12-30T06:00:00.000Z",
  meetingType: "SHOOT", attendees: [{ id: "u1", name: "Asha" }],
};
const meetingProps = { clients: [], projects: [], usersList: [], canViewClients: true, canViewProjects: true, canViewTeam: true, onSave: async () => {} };

type Common = { open: boolean; onOpenChange: (open: boolean) => void };
const forms: Array<[string, string, (p: Common) => ReactElement]> = [
  ["new project", "Project Name", (p) => <ProjectFormDialog {...p} project={null} clients={[]} users={[]} saving={false} onSubmit={noop} />],
  ["edit project", "General Description", (p) => (
    <ProjectFormDialog {...p} project={{ id: "p1", name: "Site", description: "x", assignmentDescription: "a\r\nb", coAssignees: ["u2"] } as any} clients={[]} users={users} saving={false} onSubmit={noop} />
  )],
  ["edit client", "Notes & Directives", (p) => <EditClientDialog {...p} client={client} saving={false} onSave={noop} />],
  ["new meeting", "Meeting title", (p) => <MeetingFormDialog {...p} {...meetingProps} modalMode="CREATE" />],
  ["edit shoot", "Equipment notes", (p) => <MeetingFormDialog {...p} {...meetingProps} modalMode="EDIT" meetingToEdit={meeting} />],
  ["new lead", "Lead Title", (p) => <LeadFormDialog {...p} lead={null} saving={false} onSubmit={noop} />],
  ["edit lead", "Company Name", (p) => (
    <LeadFormDialog {...p} lead={{ id: "l1", title: "Deal", companyName: "Acme", value: 5000, stage: "LEAD" } as any} saving={false} onSubmit={noop} />
  )],
  ["new task", "Title", (p) => <CreateTaskDialog {...p} defaultStatus="TODO" projects={[]} users={users} onSubmit={noop} isPending={false} />],
  ["edit task", "Description", (p) => (
    <TaskEditDialog {...p} variant="edit" task={task} projects={[]} users={users} isManager isPending={false} onSubmit={noop} onAttachmentsChanged={noop} />
  )],
  ["edit task, deliverables", "Deliverables (Notes or External Link)", (p) => (
    <TaskEditDialog {...p} variant="modify" task={task} projects={[]} users={users} isManager isPending={false} onSubmit={noop} onAttachmentsChanged={noop} />
  )],
  ["request task", "Task Title", (p) => <RequestTaskDialog {...p} canViewProjects projects={[]} isPending={false} onSubmit={noop} />],
  ["edit request", "Task Title", (p) => <EditRequestDialog {...p} task={task} canViewProjects projects={[]} isPending={false} onSubmit={noop} />],
  ["edit approved task", "Description & Progress Notes", (p) => (
    <EditApprovedTaskDialog {...p} task={task} canViewProjects isPending={false} onSubmit={noop} onAttachmentsChanged={noop} />
  )],
];

describe("the wired forms", () => {
  function Host({ form }: { form: (p: Common) => ReactElement }) {
    const [open, setOpen] = useState(false);
    return <><button onClick={() => setOpen(true)}>open it</button>{form({ open, onOpenChange: setOpen })}</>;
  }

  it.each(forms)("%s: closes freely when only opened, asks once something was typed", async (_name, label, form) => {
    show(<Host form={form} />);
    const openIt = async () => {
      fireEvent.click(screen.getByText("open it"));
      await settle();
      return (await screen.findAllByLabelText(label)).find((el) => /INPUT|TEXTAREA/.test(el.tagName)) as HTMLInputElement;
    };

    const untouched = await openIt();
    fireEvent.keyDown(untouched, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText(label)).toBeNull());
    expect(question()).toBeNull();

    const field = await openIt();
    const before = field.value;
    fireEvent.change(field, { target: { value: "typed work" } });
    fireEvent.keyDown(field, { key: "Escape" });
    fireEvent.click(await screen.findByText("Keep editing"));
    await waitFor(() => expect(question()).toBeNull());
    expect(field.isConnected).toBe(true);
    expect(field.value).toBe("typed work");

    // Undoing the change leaves nothing to lose.
    await settle();
    fireEvent.change(field, { target: { value: before } });
    fireEvent.keyDown(field, { key: "Escape" });
    await waitFor(() => expect(screen.queryByLabelText(label)).toBeNull());
    expect(question()).toBeNull();
  });
});
