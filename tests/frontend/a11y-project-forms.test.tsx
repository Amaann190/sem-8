// @vitest-environment jsdom
// Project and workload forms: a label names and focuses its control, and a message is linked to its field (x-a11y-design#6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";
import { ProjectFormDialog } from "../../artifacts/agency-os/src/components/projects/project-form-dialog";
import { ProjectDetailModal } from "../../artifacts/agency-os/src/components/projects/project-detail-modal";
import { ProjectRequestDialog, RejectAssignmentDialog } from "../../artifacts/agency-os/src/components/projects/project-request-dialogs";
import { ProjectSubprojects } from "../../artifacts/agency-os/src/components/projects/subprojects-manager";
import { RevisionRemarksDialog } from "../../artifacts/agency-os/src/components/dashboard/revision-remarks-dialog";
import { DUE_TONE_CLASS } from "../../artifacts/agency-os/src/components/dashboard/employee/employee-task-stats";
import { DeadlinesActivityRow } from "../../artifacts/agency-os/src/components/dashboard/employee/deadlines-activity-row";
import { TasksSummaryCard } from "../../artifacts/agency-os/src/components/dashboard/employee/summary-cards";
import WorkloadPage from "../../artifacts/agency-os/src/pages/workload";

vi.mock("@/App", () => ({ useAuth: () => ({ user: { id: "u1", name: "Asha", systemRole: "ADMIN", role: "ADMIN" } }) }));

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]", { headers: { "content-type": "application/json" } })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const noop = () => {};

function show(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ConfirmProvider>{ui}</ConfirmProvider></QueryClientProvider>);
}

/** The control the visible label with this text points at. */
function controlOf(text: string): HTMLElement {
  const label = screen.getByText(text, { selector: "label" }) as HTMLLabelElement;
  expect(label.control, `the label "${text}" points at no control`).not.toBeNull();
  // The name comes from the visible label, not from a second copy of the text.
  expect(label.control!.getAttribute("aria-label")).toBeNull();
  return label.control!;
}

const describedBy = (el: HTMLElement) =>
  (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent);

describe("the project form", () => {
  const form = (onSubmit: () => void = noop) => (
    <ProjectFormDialog open onOpenChange={noop} project={null} clients={[]} users={[]} saving={false} onSubmit={onSubmit} />
  );

  it("links the message about an empty project name to the Project Name field, and drops it once a name is typed", async () => {
    const onSubmit = vi.fn();
    show(form(onSubmit));
    const name = controlOf("Project Name");
    expect(name).toBe(screen.getByTestId("project-name"));
    expect(name.getAttribute("aria-invalid")).not.toBe("true");
    expect(describedBy(name)).toEqual([]);

    fireEvent.click(screen.getByTestId("save-project-btn"));
    const message = await screen.findByRole("alert");
    expect(message.textContent).toBe("Required");
    expect(name.getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(name)).toEqual(["Required"]);
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: "Website" } });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(name.getAttribute("aria-invalid")).not.toBe("true");
    expect(describedBy(name)).toEqual([]);
  });

  it("links the message about a due date before the start date to the Due Date field only", async () => {
    show(form());
    fireEvent.change(controlOf("Project Name"), { target: { value: "Website" } });
    fireEvent.change(controlOf("Start Date"), { target: { value: "2026-12-20" } });
    fireEvent.change(controlOf("Due Date"), { target: { value: "2026-12-10" } });
    fireEvent.click(screen.getByTestId("save-project-btn"));
    await screen.findByRole("alert");
    expect(describedBy(controlOf("Due Date"))).toEqual(["Due date cannot be before the start date"]);
    expect(controlOf("Due Date").getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(controlOf("Start Date"))).toEqual([]);
  });

  it("gives every label its own control, and a click on a select's label focuses the select without opening it", () => {
    show(form());
    const texts = ["Project Name", "Client", "Primary Assignee", "Status", "Priority", "Start Date", "Due Date",
      "Assignment Description / Notes for Employee", "General Description"];
    const controls = texts.map(controlOf);
    expect(new Set(controls).size).toBe(texts.length);
    for (const text of ["Client", "Primary Assignee", "Status", "Priority"]) {
      const control = controlOf(text);
      expect(control.getAttribute("role")).toBe("combobox");
      fireEvent.click(screen.getByText(text, { selector: "label" }));
      expect(document.activeElement).toBe(control);
      expect(control.getAttribute("aria-expanded")).toBe("false");
    }
  });
});

describe("the other project dialogs", () => {
  it("the subproject form: every label has its own control and the name is announced as required", async () => {
    show(<ProjectSubprojects projectId="p1" isAdmin />);
    fireEvent.click(screen.getByTestId("toggle-subprojects-p1"));
    fireEvent.click(await screen.findByTestId("add-subproject-btn-p1"));
    await screen.findByTestId("subproject-name-input");
    const texts = ["Subproject Name", "Status", "Priority", "Assigned Employee", "Start Date", "Due Date",
      "Description", "Objective", "Requirements", "Deliverables", "Notes"];
    expect(new Set(texts.map(controlOf)).size).toBe(texts.length);
    const name = controlOf("Subproject Name") as HTMLInputElement;
    expect(name).toBe(screen.getByTestId("subproject-name-input"));
    expect(name.getAttribute("aria-required")).toBe("true");
    expect(name.required).toBe(false);
  });

  it("the resource request and the rejection reason", () => {
    show(<ProjectRequestDialog open onOpenChange={noop} project={{ id: "p1", name: "Site" }} />);
    expect(controlOf("Request Type").getAttribute("role")).toBe("combobox");
    expect(controlOf("Subject / Title (Optional)").tagName).toBe("INPUT");
    expect(controlOf("Details / Justification").getAttribute("aria-required")).toBe("true");
    cleanup();

    const onConfirm = vi.fn();
    show(<RejectAssignmentDialog open onOpenChange={noop} busy={false} onConfirm={onConfirm} />);
    fireEvent.change(controlOf("Rejection Reason"), { target: { value: " Too busy " } });
    fireEvent.click(screen.getByText("Confirm Rejection"));
    expect(onConfirm).toHaveBeenCalledWith("Too busy");
  });

  it("the project details: the status buttons are a named group, and the completion notes are described by their help text", async () => {
    show(<ProjectDetailModal project={{ id: "p1", name: "Site", status: "IN_PROGRESS", description: "About it" } as any} open onOpenChange={noop} />);
    expect(within(screen.getByRole("group", { name: "Project Status & Workflow" })).getAllByRole("button")).toHaveLength(3);
    expect(document.querySelectorAll("label")).toHaveLength(0); // headings are not labels

    fireEvent.click(screen.getByText("Mark as Completed"));
    await screen.findByText("Confirm & Complete");
    expect(describedBy(controlOf("Completion Summary / Notes"))).toEqual([
      "Summarize what was accomplished. This will be visible to managers.",
    ]);
  });
});

describe("dashboard and workload", () => {
  it.each([[true, "Feedback / Rejection Remarks (required):", "true"], [false, "Feedback / Rejection Remarks (Optional):", null]] as const)(
    "the revision remarks (reason required: %s)",
    (requireReason, text, required) => {
      show(<RevisionRemarksDialog task={{ id: "t1", title: "Poster" } as any} requireReason={requireReason} onCancel={noop} onConfirm={noop} />);
      const remarks = controlOf(text);
      expect(remarks.getAttribute("aria-required")).toBe(required);
      expect(describedBy(remarks)[0]).toContain("moved back to In Progress");
    },
  );

  it("the reassign form links its three labels", () => {
    show(<WorkloadPage />);
    expect(controlOf("Task").tagName).toBe("SELECT");
    expect(controlOf("New Assignee").tagName).toBe("SELECT");
    expect(controlOf("Task")).not.toBe(controlOf("New Assignee"));
    expect(controlOf("Reassignment Reason").getAttribute("aria-required")).toBe("true");
  });
});

describe("the employee dashboard", () => {
  it("gives every due date a colour that also reads on the white card", () => {
    // A pale 300 to 500 shade is only for dark mode; "text-warning" has its own value in each theme (theme-contrast.test.ts).
    for (const [tone, classes] of Object.entries(DUE_TONE_CLASS)) {
      expect(classes.split(" ").filter((name) => /^text-[a-z]+-[345]00$/.test(name)), tone).toEqual([]);
    }
    expect(DUE_TONE_CLASS.tomorrow).toBe("text-warning");
  });

  it("writes the date and the word Overdue in a colour that reads on the pale pink row", () => {
    const late = { id: "d1", type: "task", title: "Poster", date: "2026-12-10", overdue: true } as any;
    show(<DeadlinesActivityRow deadlines={[late]} activity={[]} />);
    for (const text of ["10 Dec", "Overdue"]) {
      // The token passes on a tint in both themes (theme-contrast.test.ts); rose-600 is only 4.2:1 on this row.
      const { className, classList } = screen.getByText(text);
      expect(classList.contains("text-destructive"), text).toBe(true);
      expect(className, text).not.toMatch(/text-rose-/);
    }
  });

  it("lays the five My Tasks numbers out as 3 + 2 in even columns, not five narrow ones or one left over", () => {
    // jsdom has no layout, so this checks the classes that decide it.
    const stats = { totalTasks: 11, doneTasks: 2, runningTasks: 7, approvedTasks: 11, overdueTasks: 1, dueToday: 0, progressPct: 18 };
    show(<TasksSummaryCard stats={stats} onClick={noop} />);
    const row = screen.getByText("Approved").parentElement!.parentElement!;
    expect([...row.children].map((item) => item.textContent)).toEqual(["11Approved", "7Running", "0Due Today", "1Overdue", "2Complete"]);
    expect(row.classList.contains("grid")).toBe(true);
    expect(row.className.match(/\S*grid-cols-\S+/g)).toEqual(["grid-cols-3"]);
  });
});
