import { MANAGER_ROLES, PAYROLL_MANAGER_ROLES, ROLE_MODULES } from "@workspace/permissions";
import type { Context, DemoUser } from "./context";
import { addDays, istInstant, makePan, monthStart } from "./values";

export const DEMO_EMAIL_DOMAIN = "agencyos.test";

/** Every role the permission library knows. The first one, SUPER_ADMIN, is the admin the app creates at startup. */
export const ALL_ROLES: string[] = [...new Set([...Object.keys(ROLE_MODULES), ...MANAGER_ROLES, ...PAYROLL_MANAGER_ROLES])];

export interface Person {
  key: string;
  name: string;
  role: string;
  title: string;
  department: string;
  salary: number;
  /** Key of the reporting manager. */
  manager?: string;
  modules: string[];
  viewAllClients?: boolean;
}

const EVERYTHING = [
  "dashboard", "clients", "sales", "projects", "tasks", "meetings", "time", "content", "ideation", "finance", "invoices",
  "quotations", "proposals", "purchaseOrders", "expenses", "vendors", "excelReports", "attendance", "leaves", "reports",
  "team", "approvals", "settings", "attachments", "hr",
];
const DELIVERY_LEAD = [
  "dashboard", "clients", "projects", "tasks", "meetings", "time", "content", "ideation", "attendance", "leaves", "reports", "approvals",
];
const CREATIVE_LEAD = ["dashboard", "clients", "tasks", "meetings", "time", "content", "ideation", "attendance", "leaves", "reports", "approvals"];
// A module gives an account the whole workspace of that section (for example "reports" shows everybody's reports), so
// ordinary staff only get what their work needs; their own tasks, posts and reports are visible without a module.
const STAFF = ["dashboard", "tasks", "time", "attendance", "leaves"];

export const PEOPLE: Person[] = [
  { key: "founder", name: "Asha Tamarind", role: "FOUNDER", title: "Founder", department: "Leadership", salary: 180000, modules: EVERYTHING, viewAllClients: true },
  { key: "ceo", name: "Vikram Marigold", role: "CEO", title: "Chief Executive Officer", department: "Leadership", salary: 170000, manager: "founder", modules: EVERYTHING, viewAllClients: true },
  { key: "coo", name: "Leela Cardamom", role: "COO", title: "Chief Operating Officer", department: "Leadership", salary: 160000, manager: "ceo", modules: EVERYTHING, viewAllClients: true },
  { key: "director", name: "Kabir Monsoon", role: "DIRECTOR", title: "Agency Director", department: "Leadership", salary: 140000, manager: "ceo", modules: EVERYTHING, viewAllClients: true },
  { key: "admin", name: "Nisha Lanternwala", role: "ADMIN", title: "Office Administrator", department: "Administration", salary: 60000, manager: "coo", modules: EVERYTHING, viewAllClients: true },
  { key: "hr", name: "Farah Bluebell", role: "HR", title: "HR Manager", department: "People", salary: 65000, manager: "coo", modules: ["dashboard", "hr", "team", "attendance", "leaves", "reports", "approvals", "meetings"] },
  { key: "finance", name: "Omkar Ledgerwood", role: "FINANCE_EXECUTIVE", title: "Finance Executive", department: "Finance", salary: 55000, manager: "coo", modules: ["dashboard", "finance", "invoices", "quotations", "purchaseOrders", "expenses", "vendors", "excelReports", "attendance", "leaves"] },
  { key: "sales", name: "Tara Quickstep", role: "SALES_EXECUTIVE", title: "Sales Executive", department: "Sales", salary: 45000, manager: "director", modules: ["dashboard", "sales", "clients", "quotations", "proposals", "meetings", "tasks", "attendance", "leaves"] },
  { key: "manager", name: "Rohan Pebblewick", role: "MANAGER", title: "Delivery Manager", department: "Delivery", salary: 95000, manager: "director", modules: DELIVERY_LEAD, viewAllClients: true },
  { key: "pm", name: "Ishita Kitefield", role: "PROJECT_MANAGER", title: "Project Manager", department: "Delivery", salary: 80000, manager: "manager", modules: DELIVERY_LEAD, viewAllClients: true },
  { key: "am", name: "Dev Honeycomb", role: "ACCOUNT_MANAGER", title: "Account Manager", department: "Client Services", salary: 70000, manager: "director", modules: ["dashboard", "clients", "sales", "projects", "tasks", "meetings", "content", "quotations", "attendance", "leaves", "reports", "approvals"], viewAllClients: true },
  { key: "lead", name: "Meher Starling", role: "LEAD", title: "Team Lead", department: "Delivery", salary: 72000, manager: "manager", modules: DELIVERY_LEAD },
  { key: "productionCoordinator", name: "Arjun Clapperboard", role: "PRODUCTION_COORDINATOR", title: "Production Coordinator", department: "Production", salary: 48000, manager: "coo", modules: DELIVERY_LEAD, viewAllClients: true },
  { key: "projectCoordinator", name: "Sana Paperboat", role: "PROJECT_COORDINATOR", title: "Project Coordinator", department: "Delivery", salary: 46000, manager: "pm", modules: DELIVERY_LEAD },
  { key: "coordinator", name: "Nikhil Teaspoon", role: "COORDINATOR", title: "Studio Coordinator", department: "Production", salary: 42000, manager: "productionCoordinator", modules: DELIVERY_LEAD },
  { key: "pc", name: "Riya Pinwheel", role: "PC", title: "Content Coordinator", department: "Production", salary: 44000, manager: "productionCoordinator", modules: DELIVERY_LEAD, viewAllClients: true },
  { key: "creativeDirector", name: "Zubin Inkwell", role: "CREATIVE_DIRECTOR", title: "Creative Director", department: "Creative", salary: 110000, manager: "director", modules: CREATIVE_LEAD, viewAllClients: true },
  { key: "contentLead", name: "Pooja Moonstone", role: "CONTENT_LEAD", title: "Content Lead", department: "Content", salary: 68000, manager: "creativeDirector", modules: CREATIVE_LEAD, viewAllClients: true },
  { key: "headOfContent", name: "Imran Storycloud", role: "HEAD_OF_CONTENT", title: "Head of Content", department: "Content", salary: 90000, manager: "creativeDirector", modules: CREATIVE_LEAD, viewAllClients: true },
  { key: "operations", name: "Gauri Clockwork", role: "OPERATIONS", title: "Operations Manager", department: "Operations", salary: 62000, manager: "coo", modules: ["dashboard", "projects", "tasks", "meetings", "time", "attendance", "leaves", "reports", "approvals", "vendors", "expenses", "purchaseOrders"] },
  { key: "designer", name: "Kiran Paintbox", role: "DESIGNER", title: "Graphic Designer", department: "Creative", salary: 40000, manager: "creativeDirector", modules: [...STAFF, "content"] },
  { key: "developer", name: "Yash Semicolon", role: "DEVELOPER", title: "Web Developer", department: "Technology", salary: 58000, manager: "pm", modules: [...STAFF, "projects"] },
  { key: "custom", name: "Maya Umbrella", role: "CUSTOM", title: "Studio Assistant", department: "Administration", salary: 28000, manager: "admin", modules: ["dashboard", "tasks", "attendance", "leaves"] },
  // Three ordinary employees: no manager rights of any kind.
  { key: "strategist", name: "Ira Fireflies", role: "TEAM_MEMBER", title: "Content Strategist", department: "Content", salary: 38000, manager: "contentLead", modules: [...STAFF, "content", "ideation"] },
  { key: "editor", name: "Sameer Jumpcut", role: "TEAM_MEMBER", title: "Video Editor", department: "Production", salary: 36000, manager: "productionCoordinator", modules: STAFF },
  { key: "videographer", name: "Tenzin Lightleak", role: "TEAM_MEMBER", title: "Videographer", department: "Production", salary: 35000, manager: "productionCoordinator", modules: STAFF },
];

/** Creates one user per role (plus ordinary employees) through POST /users, then the reporting lines and salaries. */
export async function seedPeople(ctx: Context, admin: DemoUser, password: string): Promise<void> {
  ctx.users.set("root", admin);
  const missing = ALL_ROLES.filter((role) => role !== "SUPER_ADMIN" && !PEOPLE.some((p) => p.role === role));
  if (missing.length > 0) throw new Error(`No demo person for the role(s) ${missing.join(", ")}; add them to demo/people.ts`);

  const root = ctx.as("root");
  for (const p of PEOPLE) {
    const email = `${p.name.toLowerCase().replace(/[^a-z]+/g, ".")}@${DEMO_EMAIL_DOMAIN}`;
    const created = await root.post("/users", {
      name: p.name, email, password, systemRole: p.role, department: p.department, allowedModules: p.modules,
      viewAllClients: p.viewAllClients ?? false,
    });
    ctx.users.set(p.key, { key: p.key, id: created.id, email, name: p.name, role: p.role, tokenVersion: 0 });
  }
  for (const [index, p] of PEOPLE.entries()) {
    await root.patch(`/users/${ctx.id(p.key)}`, {
      designation: p.title,
      managerId: p.manager ? ctx.id(p.manager) : null,
      capacityHoursPerWeek: 40,
      hourlyCostRate: Math.round(p.salary / 176),
    });
    // Made-up bank and PAN details in a valid format: no bank has the IFSC prefix DEMO.
    await root.patch(`/payroll/${ctx.id(p.key)}/pay-details`, {
      monthlySalary: p.salary,
      bankAccountNo: `00000000${1000 + index}`,
      bankIfsc: "DEMO0000001",
      panNumber: makePan("P", index),
    });
  }

  // Direct write: the API always creates an account "now", but payroll only pays people who had joined by the end of
  // the month, so the joining dates are moved into the past.
  for (const [index, p] of PEOPLE.entries()) {
    const joined = addDays(monthStart(ctx.today, -8), -index * 23);
    await ctx.pool.query("UPDATE users SET created_at = $2 WHERE id = $1", [ctx.id(p.key), istInstant(joined)]);
    await ctx.pool.query("UPDATE employees SET joining_date = $2, created_at = $3 WHERE user_id = $1", [ctx.id(p.key), joined, istInstant(joined)]);
  }
  await refreshTokenVersions(ctx);
}

/** Access changes raise a user's token version; the seed signs tokens itself, so it reads the current one back. */
export async function refreshTokenVersions(ctx: Context): Promise<void> {
  const { rows } = await ctx.pool.query("SELECT id, token_version FROM users");
  const versions = new Map(rows.map((r) => [r.id, r.token_version]));
  for (const user of ctx.users.values()) user.tokenVersion = versions.get(user.id) ?? user.tokenVersion;
}
