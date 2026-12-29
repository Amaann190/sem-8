// @vitest-environment jsdom
// The lead and work report forms: every label names its control, and an error is linked to its field (x-a11y-design#6).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { LeadFormDialog } from "../../artifacts/agency-os/src/components/sales/lead-form-dialog";
import { ProjectEntryCard } from "../../artifacts/agency-os/src/components/reports/work-report/ProjectEntryCard";
import { ReportDetailsCard } from "../../artifacts/agency-os/src/components/reports/work-report/ReportDetailsCard";
import { RequestChangesDialog } from "../../artifacts/agency-os/src/components/reports/work-report/ReportDialogs";
import { ConfirmProvider } from "../../artifacts/agency-os/src/components/common/confirm-dialog";

// The new lead form asks whether the AI helper is set up. Here it is not, and nothing goes over the network.
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ configured: false, contexts: [] }), {
    status: 200, headers: { "content-type": "application/json" },
  })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** The texts that aria-describedby of a control points at. */
const describedBy = (el: Element) =>
  (el.getAttribute("aria-describedby") ?? "").split(" ").filter(Boolean).map((id) => document.getElementById(id)?.textContent);

/** The control that the visible label with this text belongs to. */
const controlOf = (text: string) => {
  const label = screen.getByText(text, { selector: "label" }) as HTMLLabelElement;
  expect(label.control, `the label "${text}" has no control`).not.toBeNull();
  return label.control as HTMLElement;
};

function openLeadForm(lead: unknown = null) {
  const onSubmit = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ConfirmProvider>
        <LeadFormDialog open onOpenChange={() => {}} lead={lead as any} saving={false} onSubmit={onSubmit} />
      </ConfirmProvider>
    </QueryClientProvider>,
  );
  return onSubmit;
}

describe("lead form", () => {
  it("marks an empty Lead Title invalid and describes it, until a title is typed", async () => {
    const onSubmit = openLeadForm();
    const title = controlOf("Lead Title") as HTMLInputElement;
    expect(title.getAttribute("aria-invalid")).not.toBe("true");
    expect(describedBy(title)).toEqual([]);

    fireEvent.click(screen.getByTestId("save-lead-btn"));
    expect((await screen.findByRole("alert")).textContent).toBe("Title is required");
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(title)).toEqual(["Title is required"]);
    expect(controlOf("Company Name").getAttribute("aria-invalid")).not.toBe("true");
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(title, { target: { value: "Website for Acme" } });
    await waitFor(() => expect(title.getAttribute("aria-invalid")).not.toBe("true"));
    expect(describedBy(title)).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.click(screen.getByTestId("save-lead-btn"));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
    expect(onSubmit.mock.calls[0][0].title).toBe("Website for Acme");
  });

  it("links the amount and email messages to their own fields", async () => {
    openLeadForm({ id: "l1", title: "Deal", stage: "LEAD", value: -5, email: "not an email" });
    await waitFor(() => expect((controlOf("Email") as HTMLInputElement).value).not.toBe(""));
    fireEvent.submit(screen.getByTestId("save-lead-btn").closest("form")!);
    await waitFor(() => expect(describedBy(controlOf("Email"))).toEqual(["Enter a valid email"]));
    expect(controlOf("Email").getAttribute("aria-invalid")).toBe("true");
    expect(controlOf("Value (₹)").getAttribute("aria-invalid")).toBe("true");
    expect(describedBy(controlOf("Value (₹)"))).toHaveLength(1);
    expect(describedBy(controlOf("Lead Title"))).toEqual([]);
  });

  it("points every label at its own control", () => {
    openLeadForm();
    const labels = Array.from(document.querySelectorAll<HTMLLabelElement>('[role="dialog"] label'));
    expect(labels.length).toBeGreaterThanOrEqual(11);
    const controls = labels.map((l) => l.control);
    expect(controls).not.toContain(null);
    expect(new Set(controls).size).toBe(labels.length);
    expect(screen.getByRole("combobox", { name: "Stage" })).toBe(controlOf("Stage"));
  });

  it("describes the next call date with its help text", () => {
    openLeadForm();
    const nextCall = controlOf("Schedule Next Call");
    expect(nextCall.getAttribute("type")).toBe("date");
    expect(describedBy(nextCall)).toEqual(["On that day, this lead will appear in the Sales Tasks tab with a reminder."]);
  });
});

describe("work report forms", () => {
  const entry = (id: string, projectName: string): any => ({
    id, projectName, clientName: "", taskDescription: "", completionPercentage: 0, hoursSpent: 0, status: "In Progress",
  });

  it("points the labels of the report details at their controls", () => {
    const form: any = { title: "June", period: "Monthly", clientHandled: "", startDate: "", endDate: "", employeeDesignation: "" };
    render(<ReportDetailsCard form={form} disabled={false} onField={() => {}} onPeriodChange={() => {}} />);
    expect((controlOf("Report Title") as HTMLInputElement).value).toBe("June");
    expect(controlOf("Reporting Period")).toBe(screen.getByRole("combobox", { name: "Reporting Period" }));
    for (const text of ["Clients Handled", "Start Date", "End Date", "Employee Designation"]) controlOf(text);
  });

  it("keeps the labels of two project entries apart", () => {
    const onUpdate = vi.fn();
    render(
      <>
        {[entry("a", "First"), entry("b", "Second")].map((e, i) => (
          <ProjectEntryCard key={e.id} entry={e} index={i} disabled={false} systemProjects={[]} onUpdate={onUpdate} onRemove={() => {}} />
        ))}
      </>,
    );
    const labels = screen.getAllByText("Project Name", { selector: "label" }) as HTMLLabelElement[];
    expect(labels.map((l) => (l.control as HTMLInputElement).value)).toEqual(["First", "Second"]);
    fireEvent.change(labels[1].control!, { target: { value: "Renamed" } });
    expect(onUpdate).toHaveBeenCalledWith("b", { projectName: "Renamed" });
  });

  it("names each project comment box by its project", () => {
    const onComment = vi.fn();
    render(
      <RequestChangesDialog
        open onOpenChange={() => {}} projects={[entry("a", "Acme site"), entry("b", "")]} feedback="" onFeedbackChange={() => {}}
        projectComments={{}} onProjectCommentChange={onComment} submitting={false} onSubmit={() => {}}
      />,
    );
    const group = within(screen.getByRole("group", { name: "Project Specific Comments (Optional)" }));
    expect(group.getByRole("textbox", { name: "Acme site" })).toBeTruthy();
    fireEvent.change(group.getByRole("textbox", { name: "Unnamed Project" }), { target: { value: "Add hours" } });
    expect(onComment).toHaveBeenCalledWith("b", "Add hours");
    controlOf("Overall Feedback / Manager Remarks");
  });
});
