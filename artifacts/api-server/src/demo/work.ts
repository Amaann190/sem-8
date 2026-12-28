import type { Context } from "./context";
import { addDays, istInstant, weekday } from "./values";

interface ProjectSpec {
  key: string;
  name: string;
  client: number;
  status: string;
  priority: string;
  owner: string;
  team: string[];
  start: number;
  due: number;
  progress: number;
  description: string;
  parts: string[];
  /** Milestone title, due day relative to today, status. */
  milestones: Array<[string, number, string]>;
}

const PROJECTS: ProjectSpec[] = [
  { key: "bakery", name: "Festive Menu Campaign", client: 0, status: "IN_PROGRESS", priority: "HIGH", owner: "pm", team: ["designer", "editor", "strategist"], start: -50, due: 20, progress: 60, description: "Launch campaign for the festive menu: shoot, reels and in-store posters.", parts: ["Reels production", "In-store posters"], milestones: [["Concept signed off", -40, "COMPLETED"], ["Main shoot done", -18, "COMPLETED"], ["Campaign live", 12, "IN_PROGRESS"]] },
  { key: "toys", name: "Wonder Box Product Launch", client: 1, status: "IN_PROGRESS", priority: "URGENT", owner: "lead", team: ["designer", "videographer", "strategist"], start: -35, due: 10, progress: 45, description: "Launch film, teaser posts and unboxing reels for the new toy box.", parts: ["Launch film", "Teaser posts"], milestones: [["Storyboard approved", -25, "COMPLETED"], ["First cut", -2, "IN_PROGRESS"], ["Launch day", 9, "PENDING"]] },
  { key: "juice", name: "Mango Season Ads", client: 3, status: "UNDER_REVIEW", priority: "HIGH", owner: "manager", team: ["designer", "editor"], start: -55, due: 3, progress: 90, description: "Paid campaign with six ad variations and weekly reporting.", parts: ["Ad creatives"], milestones: [["Ad account set up", -48, "COMPLETED"], ["Creatives ready", -10, "COMPLETED"], ["Final report", 3, "IN_PROGRESS"]] },
  { key: "interiors", name: "Brand Identity Refresh", client: 5, status: "COMPLETED", priority: "MEDIUM", owner: "pm", team: ["designer", "creativeDirector"], start: -58, due: -12, progress: 100, description: "New logo, colours, type and a guidelines document.", parts: ["Logo design", "Guidelines document"], milestones: [["Logo chosen", -38, "COMPLETED"], ["Guidelines delivered", -13, "COMPLETED"]] },
  { key: "fitness", name: "Membership Website", client: 6, status: "IN_PROGRESS", priority: "HIGH", owner: "pm", team: ["developer", "designer"], start: -42, due: 25, progress: 50, description: "Website with class timetable, membership plans and an enquiry form.", parts: ["Design", "Development"], milestones: [["Wireframes approved", -30, "COMPLETED"], ["Design approved", -8, "COMPLETED"], ["Go live", 24, "PENDING"]] },
  { key: "academy", name: "Course Catalogue Website", client: 7, status: "ON_HOLD", priority: "LOW", owner: "projectCoordinator", team: ["developer"], start: -60, due: 45, progress: 25, description: "Paused with the client's contract until the next academic term.", parts: ["Content collection"], milestones: [["Site map agreed", -45, "COMPLETED"], ["Course data received", 30, "PENDING"]] },
];

export async function seedProjects(ctx: Context): Promise<void> {
  const root = ctx.as("root");
  for (const p of PROJECTS) {
    const clientId = ctx.clients[p.client].id;
    const project = await root.post("/projects", {
      name: p.name, clientId, status: p.status === "COMPLETED" ? "IN_PROGRESS" : p.status, priority: p.priority,
      startDate: addDays(ctx.today, p.start), dueDate: addDays(ctx.today, p.due), description: p.description,
      assignedTo: ctx.id(p.owner), coAssignees: p.team.map((key) => ctx.id(key)),
      assignmentDescription: "Please review the brief and confirm the plan with the client.",
    });
    ctx.projects.set(p.key, { id: project.id, clientId });
    await root.patch(`/projects/${project.id}`, {
      completionPercentage: p.progress, assignmentStatus: "ACCEPTED", ...(p.status === "COMPLETED" ? { status: "COMPLETED" } : {}),
    });
    for (const [i, part] of p.parts.entries()) {
      await root.post(`/projects/${project.id}/subprojects`, {
        name: part, status: p.status === "COMPLETED" ? "COMPLETED" : "IN_PROGRESS", priority: p.priority,
        startDate: addDays(ctx.today, p.start), dueDate: addDays(ctx.today, p.due), assignedTo: ctx.id(p.team[i % p.team.length]),
      });
    }
    for (const [i, [title, due, status]] of p.milestones.entries()) {
      const milestone = await root.post(`/projects/${project.id}/milestones`, { title, dueDate: addDays(ctx.today, due), orderIndex: i });
      if (status !== "PENDING") await root.patch(`/projects/${project.id}/milestones/${milestone.id}`, { status });
      // Direct write: a milestone completed through the API is always completed "now".
      if (status === "COMPLETED") {
        await ctx.pool.query("UPDATE project_milestones SET completed_at = $2 WHERE id = $1", [milestone.id, istInstant(addDays(ctx.today, due), "17:00")]);
      }
    }
    // Direct write: creation, start and completion times are stamped by the API.
    await ctx.pool.query(
      "UPDATE projects SET created_at = $2, started_at = $3, completed_at = CASE WHEN status = 'COMPLETED' THEN $4::timestamptz END WHERE id = $1",
      [project.id, istInstant(addDays(ctx.today, p.start - 2)), istInstant(addDays(ctx.today, p.start)), istInstant(addDays(ctx.today, p.due - 1), "17:00")],
    );
  }
  await ctx.as("pm").post(`/projects/${ctx.projects.get("fitness")!.id}/requests`, {
    requestType: "SCOPE_CHANGE", title: "Add an online trial class booking form",
    description: "The client asked for a booking form on the home page. About two extra days of work.",
  });
}

type TaskSpec = [title: string, project: string | null, assignee: string, status: string, due: number, priority: string, note: string];

// Status COMPLETED in the past, IN_REVIEW waiting for a manager, and open work with a due date in the past (overdue).
const TASKS: TaskSpec[] = [
  ["Write the festive campaign concept note", "bakery", "strategist", "COMPLETED", -44, "HIGH", "Keep it to one page; the client reads on the phone."],
  ["Design the campaign colour board", "bakery", "designer", "COMPLETED", -40, "MEDIUM", "Warm tones, no red."],
  ["Plan the bakery shoot day", "bakery", "coordinator", "COMPLETED", -22, "HIGH", "The kitchen is free only before 11 am."],
  ["Film the menu shots", "bakery", "videographer", "COMPLETED", -18, "HIGH", "Shoot vertical first, then wide."],
  ["Edit reel: midnight brownie", "bakery", "editor", "COMPLETED", -9, "HIGH", "First three seconds must show the pour."],
  ["Edit reel: baker's morning", "bakery", "editor", "IN_REVIEW", 1, "HIGH", "Use the ambient sound, no music."],
  ["Design in-store poster set", "bakery", "designer", "IN_PROGRESS", 4, "MEDIUM", "Three sizes; ask for the print template."],
  ["Collect customer quotes", "bakery", "am", "TODO", 7, "LOW", "Five short quotes are enough."],
  ["Prepare the campaign launch checklist", "bakery", "pc", "TODO", 10, "MEDIUM", "Share it one day before launch."],
  ["Storyboard for the launch film", "toys", "strategist", "COMPLETED", -26, "HIGH", "Twelve frames, one line of text each."],
  ["Book the studio for the launch film", "toys", "coordinator", "COMPLETED", -20, "MEDIUM", "Half day, natural light."],
  ["Film the unboxing sequence", "toys", "videographer", "COMPLETED", -8, "URGENT", "Two camera angles."],
  ["First cut of the launch film", "toys", "editor", "IN_PROGRESS", -2, "URGENT", "Target length 45 seconds."],
  ["Teaser post designs (set of 4)", "toys", "designer", "IN_REVIEW", 0, "HIGH", "Do not show the full box yet."],
  ["Write captions for the teaser week", "toys", "strategist", "IN_PROGRESS", 2, "MEDIUM", "Playful tone, short lines."],
  ["Get product safety text from the client", "toys", "am", "BLOCKED", -3, "HIGH", "Waiting for the client's compliance team."],
  ["Launch day posting plan", "toys", "pc", "TODO", 6, "HIGH", "Hour-by-hour plan."],
  ["Set up the ad account structure", "juice", "manager", "COMPLETED", -48, "HIGH", "One campaign per flavour."],
  ["Design ad variations 1 to 3", "juice", "designer", "COMPLETED", -30, "HIGH", "Same layout, different hook."],
  ["Design ad variations 4 to 6", "juice", "designer", "COMPLETED", -16, "HIGH", "Try a plain background."],
  ["Cut a 15-second product video", "juice", "editor", "COMPLETED", -12, "MEDIUM", "Subtitles are required."],
  ["Weekly performance summary", "juice", "strategist", "IN_REVIEW", -1, "MEDIUM", "Compare with last week."],
  ["Prepare the final campaign report", "juice", "lead", "IN_PROGRESS", 3, "HIGH", "Use the agreed report outline."],
  ["Archive the ad source files", "juice", "designer", "TODO", 8, "LOW", "Shared drive, by flavour."],
  ["Brand discovery workshop notes", "interiors", "creativeDirector", "COMPLETED", -52, "MEDIUM", "Summarise in ten bullet points."],
  ["Draw three logo directions", "interiors", "designer", "COMPLETED", -42, "HIGH", "Black and white only at this stage."],
  ["Refine the chosen logo", "interiors", "designer", "COMPLETED", -34, "HIGH", "Check it at 16 pixels."],
  ["Write the brand voice page", "interiors", "contentLead", "COMPLETED", -22, "MEDIUM", "Include do and don't examples."],
  ["Deliver the guidelines document", "interiors", "pm", "COMPLETED", -13, "HIGH", "Export print and screen versions."],
  ["Wireframes for the five main pages", "fitness", "designer", "COMPLETED", -31, "HIGH", "Mobile first."],
  ["Set up the website project", "fitness", "developer", "COMPLETED", -27, "MEDIUM", "Use the standard starter."],
  ["Build the home page", "fitness", "developer", "COMPLETED", -9, "HIGH", "Match the approved design."],
  ["Build the class timetable", "fitness", "developer", "IN_PROGRESS", 3, "HIGH", "Filter by day and trainer."],
  ["Build the membership plans page", "fitness", "developer", "TODO", 9, "MEDIUM", "Prices come from the client sheet."],
  ["Enquiry form with email alert", "fitness", "developer", "IN_REVIEW", -1, "HIGH", "Test on a slow connection."],
  ["Collect trainer photos", "fitness", "projectCoordinator", "IN_PROGRESS", -5, "LOW", "Eight trainers; two are still missing."],
  ["Accessibility check of the design", "fitness", "designer", "TODO", 5, "MEDIUM", "Contrast and focus states."],
  ["Site map for the course catalogue", "academy", "projectCoordinator", "COMPLETED", -46, "MEDIUM", "Group by age."],
  ["Import the course list", "academy", "developer", "BLOCKED", -14, "LOW", "On hold until the contract resumes."],
  ["Update the studio equipment list", null, "coordinator", "COMPLETED", -15, "LOW", "Note the serial numbers."],
  ["Clean up the shared drive", null, "custom", "IN_PROGRESS", 2, "LOW", "Move finished work to the archive folder."],
  ["Order printer paper and labels", null, "custom", "COMPLETED", -6, "LOW", "Two boxes of each."],
  ["Prepare the monthly team meeting", null, "admin", "TODO", 4, "MEDIUM", "Book the large room."],
  ["Follow up on overdue invoices", null, "finance", "IN_PROGRESS", -1, "HIGH", "Call first, then email."],
  ["Update the holiday notice", null, "hr", "COMPLETED", -11, "LOW", "Pin it to the board."],
  ["Interview two video editors", null, "productionCoordinator", "TODO", 6, "MEDIUM", "Ask for a short test edit."],
  ["Back up last month's camera cards", null, "videographer", "IN_REVIEW", -2, "MEDIUM", "Two copies on separate drives."],
  ["Draft the caption style guide", null, "headOfContent", "TODO", 12, "LOW", "One page with examples."],
];

export async function seedTasks(ctx: Context): Promise<void> {
  const creator = ctx.as("pm");
  const root = ctx.as("root");
  const reviewTasks: Array<{ id: string; title: string; assignee: string }> = [];

  for (const [title, projectKey, assignee, status, due, priority, note] of TASKS) {
    const startDay = due - ctx.random.int(4, 9);
    const task = await creator.post("/tasks", {
      title, priority, assigneeId: ctx.id(assignee), assignmentNote: note, status: "TODO",
      ...(projectKey ? { projectId: ctx.projects.get(projectKey)!.id } : {}),
      startDate: addDays(ctx.today, startDay), dueDate: addDays(ctx.today, due),
      description: `${title}. ${note}`,
    });
    // Walk through the statuses the way people do, so the task history is complete.
    const steps = { TODO: [], IN_PROGRESS: ["IN_PROGRESS"], BLOCKED: ["IN_PROGRESS", "BLOCKED"], IN_REVIEW: ["IN_PROGRESS", "IN_REVIEW"], COMPLETED: ["IN_PROGRESS", "IN_REVIEW", "COMPLETED"] }[status]!;
    for (const step of steps) {
      await (step === "COMPLETED" ? root : ctx.as(assignee)).patch(`/tasks/${task.id}`, { status: step });
    }
    if (status === "IN_REVIEW") reviewTasks.push({ id: task.id, title, assignee });
    await backdateTask(ctx, task.id, Math.min(startDay - 1, -1), status === "COMPLETED" ? due - ctx.random.int(-1, 2) : null);
  }

  // A checklist and a dependency on two open tasks.
  const byTitle = async (title: string) => (await ctx.pool.query("SELECT id FROM tasks WHERE title = $1", [title])).rows[0].id as string;
  const timetable = await byTitle("Build the class timetable");
  for (const [i, title] of ["Data model", "Filters", "Mobile layout"].entries()) {
    const item = await root.post(`/tasks/${timetable}/checklists`, { title, sortOrder: i });
    if (i === 0) await ctx.as("developer").patch(`/tasks/${timetable}/checklists/${item.id}`, { isCompleted: true });
  }
  await root.post(`/tasks/${await byTitle("Launch day posting plan")}/dependencies`, { dependsOnTaskId: await byTitle("First cut of the launch film") });

  // Employees ask for tasks of their own; these wait for a manager.
  for (const [who, title, due] of [
    ["editor", "Build a reusable subtitle template", 5],
    ["designer", "Refresh the icon library", 8],
    ["strategist", "Research short-form trends for toys", 3],
  ] as const) {
    await ctx.as(who).post("/tasks", { title, priority: "MEDIUM", dueDate: addDays(ctx.today, due), description: `${title} (my suggestion).` });
  }

  // Work waiting for review also goes to the Approval Centre.
  for (const task of reviewTasks.slice(0, 4)) {
    await ctx.as(task.assignee).post("/approvals", {
      entityType: "TASK", entityId: task.id, title: `Review: ${task.title}`, approverId: ctx.id("manager"), dueDate: addDays(ctx.today, 2),
    });
  }
}

/**
 * Direct write: the API stamps creation, approval, update and history times itself. This spreads them between the day
 * the task was given and the day it was finished (null = still open), without changing any state.
 */
async function backdateTask(ctx: Context, id: string, createdDay: number, completedDay: number | null): Promise<void> {
  const from = istInstant(addDays(ctx.today, createdDay), "10:00").getTime();
  const lastDay = Math.max(createdDay, Math.min(-1, completedDay ?? -1));
  const to = istInstant(addDays(ctx.today, lastDay), "16:30").getTime();
  const { rows } = await ctx.pool.query("SELECT id FROM task_events WHERE task_id = $1 ORDER BY occurred_at, id", [id]);
  for (const [i, event] of rows.entries()) {
    const at = rows.length < 2 ? from : from + ((to - from) * i) / (rows.length - 1);
    await ctx.pool.query("UPDATE task_events SET occurred_at = $2 WHERE id = $1", [event.id, new Date(at)]);
  }
  await ctx.pool.query(
    `UPDATE tasks SET created_at = $2, requested_at = $2, approved_at = $2, updated_at = $3,
            manager_approved_at = CASE WHEN manager_approved_at IS NULL THEN NULL ELSE $3::timestamptz END WHERE id = $1`,
    [id, new Date(from), new Date(to)],
  );
}

/** The latest working day (Monday to Friday) on or before the date. */
export function workingDayOnOrBefore(date: string): string {
  let d = date;
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, -1);
  return d;
}

export async function seedTimeMeetingsAndShoots(ctx: Context): Promise<void> {
  // Time logged by the delivery team over the last weeks (the API accepts past start and end times).
  const work: Array<[string, string, string]> = [
    ["designer", "bakery", "Poster design"], ["designer", "toys", "Teaser posts"], ["editor", "bakery", "Reel editing"],
    ["editor", "juice", "Product video"], ["developer", "fitness", "Page development"], ["videographer", "toys", "Unboxing shoot"],
    ["strategist", "toys", "Captions and storyboard"], ["pm", "fitness", "Client review and planning"],
  ];
  for (let i = 0; i < 40; i++) {
    const [who, project, description] = work[i % work.length];
    const day = workingDayOnOrBefore(addDays(ctx.today, -1 - i));
    const minutes = ctx.random.int(4, 14) * 15;
    const start = istInstant(day, "10:00", ctx.random.int(0, 8) * 15);
    await ctx.as(who).post("/time/timer", {
      projectId: ctx.projects.get(project)!.id, description, minutes, billable: true,
      startedAt: start.toISOString(), endedAt: new Date(start.getTime() + minutes * 60_000).toISOString(),
    });
  }

  const meetings: Array<[string, number, string, number, number | null, string | null, string[], string]> = [
    ["Festive campaign kick-off", -48, "11:00", 60, 0, "bakery", ["am", "strategist", "designer"], "COMPLETED"],
    ["Launch film storyboard review", -27, "15:00", 45, 1, "toys", ["lead", "strategist", "videographer"], "COMPLETED"],
    ["Monthly ads review", -14, "12:00", 45, 3, "juice", ["manager", "lead", "designer"], "COMPLETED"],
    ["Website design walkthrough", -8, "16:00", 60, 6, "fitness", ["developer", "designer"], "COMPLETED"],
    ["Hotel photo day planning", -5, "11:30", 30, 4, null, ["am", "coordinator"], "CANCELLED"],
    ["Weekly production stand-up", 1, "10:00", 30, null, null, ["pc", "editor", "designer", "videographer"], "SCHEDULED"],
    ["Launch week check-in", 2, "15:30", 45, 1, "toys", ["lead", "am", "pc"], "SCHEDULED"],
    ["Retainer renewal talk", 6, "12:00", 60, 4, null, ["am", "director"], "SCHEDULED"],
  ];
  const organizer = ctx.as("coo"); // inviting colleagues needs the Team module
  for (const [title, day, time, minutes, client, project, people, status] of meetings) {
    const date = addDays(ctx.today, day);
    const body = {
      title, description: `Agenda: ${title.toLowerCase()}.`, location: "Meeting room 1",
      startTime: istInstant(date, time).toISOString(), endTime: istInstant(date, time, minutes).toISOString(),
      ...(client === null ? {} : { clientId: ctx.clients[client].id }),
      ...(project === null ? {} : { projectId: ctx.projects.get(project)!.id }),
      attendeeUserIds: people.map((key) => ctx.id(key)),
    };
    const meeting = await organizer.post("/meetings", body);
    if (status !== "SCHEDULED") await organizer.put(`/meetings/${meeting.id}`, { ...body, status });
    // Direct write: the meeting would otherwise look as if it had been planned today.
    if (day < 0) await ctx.pool.query("UPDATE meetings SET created_at = $2 WHERE id = $1", [meeting.id, istInstant(addDays(ctx.today, day - 3))]);
  }

  const shoots: Array<[string, number, string | null, number, string, string, string]> = [
    ["Festive menu shoot", 0, "bakery", -18, "07:30", "11:00", "COMPLETED"],
    ["Wonder Box unboxing shoot", 1, "toys", -8, "10:00", "14:00", "COMPLETED"],
    ["Hotel lobby and rooms shoot", 4, null, 5, "09:00", "16:00", "CONFIRMED"],
    ["Cafe weekend stories", 2, null, 11, "16:00", "19:00", "PLANNED"],
  ];
  for (const [title, client, project, day, startTime, endTime, status] of shoots) {
    await ctx.as("productionCoordinator").post("/shoots", {
      title, clientId: ctx.clients[client].id, ...(project ? { projectId: ctx.projects.get(project)!.id } : {}),
      shootDate: addDays(ctx.today, day), startTime, endTime, status, locationName: `${ctx.clients[client].name}, main location`,
      crewAssignees: [{ userId: ctx.id("videographer"), role: "Camera" }, { userId: ctx.id("coordinator"), role: "Coordination" }],
      equipmentList: ["Camera body", "Two lenses", "LED light", "Lapel microphone"],
      shotList: ["Wide establishing shot", "Product close-up", "Team at work"],
      callSheetNotes: "Reach 30 minutes early. Carry spare batteries.",
    });
  }
}
