import { describe, it, expect } from "vitest";
import {
  approvedTasks,
  buildDailyFeeds,
  buildTeamWorkload,
  countTasks,
  isPendingApproval,
  isTaskAssignedTo,
  matchesTaskFilters,
} from "../../artifacts/agency-os/src/components/tasks/task-filters";
import {
  buildProgressPatch,
  buildRequestPatch,
  buildTaskPatch,
  hasChanges,
  normalizeCreateInput,
  statusPatch,
} from "../../artifacts/agency-os/src/components/tasks/task-form-payload";
import type { TaskRow } from "../../artifacts/agency-os/src/components/tasks/task-types";

const TODAY = "2026-12-16";
let n = 0;
const task = (over: Partial<TaskRow>): TaskRow => ({ id: `t${++n}`, title: "Task", approvalStatus: "APPROVED", status: "TODO", priority: "MEDIUM", ...over });

describe("which tasks count (workload feeds and stat chips agree)", () => {
  const tasks = [
    task({ id: "a", assigneeId: "u1", dueDate: "2026-12-16T00:00:00.000Z" }),
    task({ id: "b", assigneeId: "u1", dueDate: "2026-12-10T00:00:00.000Z", approvalStatus: "MODIFIED" }),
    task({ id: "c", assigneeId: "u1", dueDate: "2026-12-16T00:00:00.000Z", approvalStatus: "PENDING" }),
    task({ id: "d", assigneeId: "u1", dueDate: "2026-12-10T00:00:00.000Z", approvalStatus: "REJECTED" }),
    task({ id: "e", assigneeId: "u1", status: "DONE", dueDate: "2026-12-01T00:00:00.000Z" }),
    task({ id: "f", assigneeId: "u2", approvalStatus: null }),
    task({ id: "g", assigneeId: "u2", approvalStatus: "MANAGER_APPROVED" }),
  ];

  it("keeps pending, manager-approved and rejected requests out of the real work", () => {
    expect(approvedTasks(tasks).map((t) => t.id)).toEqual(["a", "b", "e", "f"]);
    expect(tasks.filter(isPendingApproval).map((t) => t.id)).toEqual(["c", "g"]);
  });

  it("counts chips and feeds from the same approved tasks", () => {
    const active = approvedTasks(tasks);
    const counts = countTasks(active, TODAY);
    expect(counts).toEqual({ approved: 4, done: 1, inProgress: 0, dueToday: 1, overdue: 1 });
    const feeds = buildDailyFeeds(active, TODAY);
    expect(feeds.todaysTasks.map((t) => t.id)).toEqual(["a"]);
    expect(feeds.overdueTasks.map((t) => t.id)).toEqual(["b"]);
    expect(feeds.pendingTasks.map((t) => t.id)).toEqual(["a", "b", "f"]);
    expect(feeds.todaysTasks.length).toBe(counts.dueToday);
    expect(feeds.overdueTasks.length).toBe(counts.overdue);
  });

  it("builds the team matrix from approved tasks, busiest first", () => {
    const members = buildTeamWorkload([{ id: "u2" }, { id: "u1" }], approvedTasks(tasks), TODAY);
    expect(members.map((m) => m.user.id)).toEqual(["u1", "u2"]);
    const u1 = members[0];
    expect(u1.totalCount).toBe(3);
    expect(u1.todayTasks.length).toBe(1);
    expect(u1.overdueTasks.length).toBe(1);
    expect(u1.completedTasks.length).toBe(1);
    expect(u1.completionRate).toBe(33);
  });

  it("matches co-assignees stored as an array or as JSON text", () => {
    expect(isTaskAssignedTo(task({ coAssignees: ["u9"] }), "u9")).toBe(true);
    expect(isTaskAssignedTo(task({ coAssignees: '["u9"]' as unknown as string[] }), "u9")).toBe(true);
    expect(isTaskAssignedTo(task({ assigneeId: "u1" }), "u9")).toBe(false);
    expect(isTaskAssignedTo(task({ assigneeId: "u1" }), undefined)).toBe(false);
  });

  it("filters by priority and search text", () => {
    const t = task({ title: "Reel edit", priority: "HIGH", clientName: "Acme", assigneeName: "Asha" });
    expect(matchesTaskFilters(t, { priority: "ALL", query: "acme" })).toBe(true);
    expect(matchesTaskFilters(t, { priority: "LOW", query: "" })).toBe(false);
    expect(matchesTaskFilters(t, { priority: "ALL", query: "asha" })).toBe(true);
    expect(matchesTaskFilters(t, { priority: "ALL", query: "asha" }, false)).toBe(false);
  });
});

function form(values: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(values)) f.append(k, v);
  return f;
}

describe("edit forms send only what changed", () => {
  const base = task({
    id: "x",
    title: "Poster",
    description: "Old",
    deliverables: "https://drive.example/abc",
    priority: "HIGH",
    status: "IN_PROGRESS",
    assigneeId: "u1",
    projectId: "p1",
    dueDate: "2026-12-20T00:00:00.000Z",
    coAssignees: ["u2", "u3"],
  });
  const unchanged = {
    title: "Poster", description: "Old", objective: "", requirements: "", deliverables: "https://drive.example/abc",
    notes: "", assignmentNote: "", priority: "HIGH", status: "IN_PROGRESS", projectId: "p1", subprojectId: "none",
    assigneeId: "u1", coAssignees: JSON.stringify(["u3", "u2"]), startDate: "", dueDate: "2026-12-20",
  };

  it("saving an untouched form is an empty update (no dueDate, no false deadline notice)", () => {
    const patch = buildTaskPatch(base, form(unchanged), { canMarkDone: true });
    expect(patch).toEqual({});
    expect(hasChanges(patch)).toBe(false);
  });

  it("sends the edited deliverables and nothing else", () => {
    const patch = buildTaskPatch(base, form({ ...unchanged, deliverables: "https://new.example" }), { canMarkDone: true });
    expect(patch).toEqual({ deliverables: "https://new.example" });
  });

  it("clears a link with an empty string and a date with null", () => {
    const patch = buildTaskPatch(base, form({ ...unchanged, deliverables: "", dueDate: "" }), { canMarkDone: true });
    expect(patch).toEqual({ deliverables: "", dueDate: null });
  });

  it("changing the project resets the subproject", () => {
    const withSub = { ...base, subprojectId: "s1" };
    const patch = buildTaskPatch(withSub, form({ ...unchanged, subprojectId: "s1", projectId: "p2" }), { canMarkDone: true });
    expect(patch).toEqual({ projectId: "p2" });
    const patch2 = buildTaskPatch(withSub, form({ ...unchanged, subprojectId: "none", projectId: "p2" }), { canMarkDone: true });
    expect(patch2).toEqual({ projectId: "p2", subprojectId: null });
  });

  it("a completed task is not reopened by a non-manager's edit", () => {
    const done = { ...base, status: "DONE" };
    const patch = buildTaskPatch(done, form({ ...unchanged, status: "DONE", description: "Edited" }), { canMarkDone: false });
    expect(patch).toEqual({ description: "Edited" });
    expect(statusPatch("COMPLETED", "DONE", true)).toBeUndefined();
  });

  it("only managers can set Done; others send for review", () => {
    expect(statusPatch("IN_PROGRESS", "DONE", true)).toBe("DONE");
    expect(statusPatch("IN_PROGRESS", "DONE", false)).toBe("IN_REVIEW");
    expect(statusPatch("IN_PROGRESS", "IN_PROGRESS", false)).toBeUndefined();
  });

  it("an employee can clear the deliverables link", () => {
    const patch = buildProgressPatch(base, { description: "Old", status: "IN_PROGRESS", deliverables: "" });
    expect(patch).toEqual({ deliverables: "" });
    expect(buildProgressPatch(base, { description: "Old", status: "IN_PROGRESS", deliverables: "https://drive.example/abc" })).toEqual({});
  });

  it("an employee request edit sends only changed fields", () => {
    const req = task({ title: "Req", description: "d", priority: "LOW", projectId: null, dueDate: "2026-12-20T00:00:00.000Z" });
    const f = form({ title: "Req", description: "d2", priority: "LOW", projectId: "none", dueDate: "2026-12-20" });
    expect(buildRequestPatch(req, f, true)).toEqual({ description: "d2" });
  });

  it("the create form drops blank ids and dates and turns a day into an ISO value", () => {
    const out = normalizeCreateInput(
      { title: "T", projectId: "", subprojectId: "", assigneeId: "u1", startDate: "", dueDate: "2026-12-20" },
      ["u2"],
    );
    expect(out).toEqual({ title: "T", assigneeId: "u1", dueDate: "2026-12-20T00:00:00.000Z", coAssignees: ["u2"] });
  });
});
