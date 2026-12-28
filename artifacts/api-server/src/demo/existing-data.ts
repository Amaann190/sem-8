import type { ClientBase } from "pg";
import { PERMISSION_KEYS, RBAC_ACTIONS, RBAC_LEGACY_MATRIX_MODULES, permissionResource } from "@workspace/permissions";

/**
 * Finds everything in the database that the app did not put there itself. Every table of the public schema is looked
 * at (the list comes from the database, so tables of later migrations are covered), and any row counts as data except
 * what the app writes without being told to, on a database nobody has worked in:
 *  - at startup (`bootstrapDatabase()`): the first admin, the standard roles, the fixed-date holidays;
 *  - when a screen first reads them: the default settings row, the permission catalogue and its system roles;
 *  - on its timers (`startServing()` in index.ts): one ABSENT day per working day for the first admin, one empty daily
 *    operations report per evening, the timers' own locks, and the position of the Telegram poller.
 * Those rows are only accepted while they still say what the app wrote.
 */

/** Same rows as FIXED_DATE_HOLIDAYS in lib/bootstrap.ts. Importing that file here would open the app's database pool. */
const BOOTSTRAP_HOLIDAYS = [
  ["Republic Day", "01-26", "NATIONAL"],
  ["Independence Day", "08-15", "NATIONAL"],
  ["Gandhi Jayanti", "10-02", "NATIONAL"],
  ["Christmas", "12-25", "FESTIVAL"],
];

/**
 * Same rows as STANDARD_ROLES in services/userService.ts (not exported there), then those that the roles screen adds
 * (STANDARD_ROLES in services/rbacService.ts, which opens the database pool). A difference only makes the seed refuse.
 */
const BOOTSTRAP_ROLES = [
  ["SUPER_ADMIN", "Full system control and administrative access"],
  ["ADMIN", "Administrative access for system management"],
  ["MANAGER", "Managerial access for teams and operations"],
  ["ACCOUNT_MANAGER", "Client relationship and project oversight"],
  ["CREATIVE_STRATEGIST", "Creative planning and campaign strategy"],
  ["DESIGNER", "Visual design and creative assets production"],
  ["DEVELOPER", "Software development and technical execution"],
  ["CONTENT_CREATOR", "Content generation and copy writing"],
  ["SALES_EXECUTIVE", "Lead generation and sales pipeline management"],
  ["FINANCE_EXECUTIVE", "Invoicing, payments, and financial tracking"],
  ["HR", "Human resources, leaves, and team management"],
  ["CLIENT", "External client portal access"],
  ["EMPLOYEE", "Standard employee team member access"],
];
const SYSTEM_ROLES = [
  ["OWNER", "Owner / Super Admin with full organizational authority"],
  ["ADMINISTRATOR", "System Administrator"],
  ["OPERATIONS_MANAGER", "Operations Manager overseeing delivery & capacity"],
  ["HR_MANAGER", "HR Manager overseeing attendance, leaves & payroll"],
  ["DEPARTMENT_HEAD", "Department Head managing department team & approvals"],
  ["PROJECT_MANAGER", "Project Manager managing timelines, tasks & milestones"],
  ["CONTENT_STRATEGIST", "Content Strategist planning monthly calendars & pillars"],
  ["IDEATION_SPECIALIST", "Ideation Specialist creating ideas and reference packs"],
  ["COPYWRITER", "Copywriter preparing scripts, captions & hooks"],
  ["GRAPHIC_DESIGNER", "Graphic Designer creating static posts, carousels & thumbnails"],
  ["VIDEO_EDITOR", "Video Editor editing reels & video deliverables"],
  ["CREATIVE_DIRECTOR", "Creative Director reviewing & approving creative direction"],
  ["QUALITY_REVIEWER", "Quality Reviewer checking brand guidelines & QC checklists"],
  ["SOCIAL_MEDIA_MANAGER", "Social Media Manager coordinating schedules & channels"],
  ["PUBLISHER", "Publisher / Upload Executive uploading final assets & live URLs"],
  ["CLIENT_APPROVER", "External Client Approver reviewing client-ready deliverables"],
  ["FREELANCER", "External Freelancer with assigned-only scope"],
];

/** Same rows as ensureRbacSeeded() in services/rbacService.ts: code, name, module, action, description. */
const PERMISSION_ROWS = [
  ...RBAC_LEGACY_MATRIX_MODULES.flatMap((module) => RBAC_ACTIONS.map((action) => [`${module}.${action}`, module, action])),
  ...PERMISSION_KEYS.map((key) => [key, permissionResource(key), key.slice(key.indexOf(".") + 1)]),
].map(([code, module, action]) => [code, `${module.replace(/_/g, " ")} — ${action}`, module, action, `Allow ${action} on ${module}`]);

const inList = (rows: string[][]) => rows.map((row) => `(${row.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ")})`).join(", ");

interface AppWrittenTable {
  /** True for a row that the app writes by itself. $1 is the email of the first admin. */
  row: string;
  /** Columns that `row` checks, or that differ per installation. Every other column must hold its database default. */
  columns: string[];
  /** The app writes at most one row. */
  single?: boolean;
}

const APP_WRITTEN_TABLES: Record<string, AppWrittenTable> = {
  // Signing in, out, or changing the password moves the last four; none of that is business data.
  users: {
    row: "lower(email) = lower($1) AND role = 'SUPER_ADMIN' AND system_role = 'SUPER_ADMIN'",
    columns: ["id", "name", "email", "role", "system_role", "created_at", "updated_at", "password_hash", "token_version", "refresh_sessions", "must_change_password"],
    single: true,
  },
  employees: {
    row: "designation = 'Super Admin' AND employee_code LIKE 'EMP-%' AND user_id IN (SELECT id FROM public.users WHERE lower(email) = lower($1))",
    columns: ["id", "user_id", "employee_code", "designation", "joining_date", "created_at", "updated_at"],
    single: true,
  },
  user_roles: {
    row: "user_id IN (SELECT id FROM public.users WHERE lower(email) = lower($1)) AND role_id IN (SELECT id FROM public.roles WHERE name = 'SUPER_ADMIN')",
    columns: ["user_id", "role_id", "created_at"],
    single: true,
  },
  roles: {
    row: `((name, description) IN (${inList(BOOTSTRAP_ROLES)}) AND NOT is_system) OR ((name, description) IN (${inList(SYSTEM_ROLES)}) AND is_system)`,
    columns: ["id", "name", "description", "is_system", "created_at", "updated_at"],
  },
  // What a role may do is in role_permissions, which stays empty until a person grants something.
  permissions: {
    row: `(code, name, module, action, description) IN (${inList(PERMISSION_ROWS)})`,
    columns: ["id", "code", "name", "module", "action", "description", "created_at", "updated_at"],
  },
  // Any year: the database may have been started in an earlier one.
  holidays: {
    row: `(name, to_char(date::date, 'MM-DD'), type) IN (${inList(BOOTSTRAP_HOLIDAYS)}) AND is_paid`,
    columns: ["id", "name", "date", "type", "is_paid", "created_at"],
  },
  // The Telegram poller keeps its position in this row; messages it acted on are rows in other tables.
  agency_settings: { row: "id = 'default'", columns: ["id", "telegram_update_offset", "updated_at"], single: true },
  // services/attendanceScheduler.ts marks everybody without a row absent, once per past working day. Only the first
  // admin exists. A check-in, note, break or overtime is in a column that is not listed here, so it must be empty.
  attendance: {
    row: "status = 'ABSENT' AND user_id IN (SELECT id FROM public.users WHERE lower(email) = lower($1))",
    columns: ["id", "user_id", "date", "status"],
  },
  // services/dailyOpsScheduler.ts saves one report every evening. With no tasks, no clients and nobody but the first
  // admin it is empty, and without recipients it is not sent. A report that a person makes is MANUAL or a CORRECTION.
  daily_ops_reports: {
    row: `trigger_type = 'SCHEDULED' AND generated_by = 'SYSTEM_SCHEDULER' AND delivery_status IN ('PENDING', 'SKIPPED')
      AND client_metrics = '[]'::jsonb AND employee_reports = '[]'::jsonb
      AND source_metadata->'totalActiveTasksEvaluated' = '0'::jsonb AND source_metadata->'excludedArchivedOrTest' = '0'::jsonb
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(employee_metrics) e
                       WHERE e->>'employeeId' NOT IN (SELECT id FROM public.users WHERE lower(email) = lower($1)))`,
    columns: [
      "id", "reporting_date", "cutoff_timestamp", "trigger_type", "agency_metrics", "employee_metrics", "client_metrics",
      "consolidated_text", "employee_reports", "source_metadata", "delivery_status", "generated_by", "generated_at",
    ],
  },
};

/** Bookkeeping of the timers in index.ts (who runs which job, and the last day done). It never holds anybody's work. */
const IGNORED_TABLES = new Set(["scheduler_locks"]);

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Emails of all accounts, or an empty list when the users table does not exist yet. */
export async function readUserEmails(client: ClientBase): Promise<string[]> {
  const { rows } = await client.query("SELECT to_regclass('public.users') IS NOT NULL AS found");
  if (!rows[0].found) return [];
  return (await client.query("SELECT email FROM public.users ORDER BY created_at")).rows.map((r) => r.email);
}

/** One entry per table that holds data, for example "3 in invoices". Empty means the database is as good as new. */
export async function findExistingData(client: ClientBase, adminEmail: string): Promise<string[]> {
  const { rows: tables } = await client.query(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'f') ORDER BY 1`,
  );
  const found: string[] = [];
  for (const { name } of tables) {
    if (IGNORED_TABLES.has(name)) continue;
    const table = `public.${quote(name)}`;
    const total: number = (await client.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n;
    if (total === 0) continue;
    const known = Object.hasOwn(APP_WRITTEN_TABLES, name) ? APP_WRITTEN_TABLES[name] : undefined;
    if (!known) {
      found.push(`${total} in ${name}`);
      continue;
    }
    const usesEmail = known.row.includes("$1");
    const other: number = (
      await client.query(`SELECT count(*) FILTER (WHERE (${known.row}) IS NOT TRUE)::int AS n FROM ${table}`, usesEmail ? [adminEmail] : [])
    ).rows[0].n;
    if (other > 0 || (known.single && total > 1)) {
      found.push(`${other || total - 1} in ${name}`);
      continue;
    }
    const changed = await changedColumns(client, name, known.columns);
    if (changed.length > 0) found.push(`changed values in ${name}: ${changed.join(", ")}`);
  }
  return found;
}

/** Columns in which some row differs from the column's default in the database (no default = empty). */
async function changedColumns(client: ClientBase, table: string, except: string[]): Promise<string[]> {
  const { rows } = await client.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, pg_get_expr(d.adbin, d.adrelid) AS def
       FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attname <> ALL($2::text[])
      ORDER BY a.attnum`,
    [`public.${quote(table)}`, except],
  );
  if (rows.length === 0) return [];
  const checks = rows.map((c, i) => `bool_or(${quote(c.name)}::text IS DISTINCT FROM ((${c.def ?? "NULL"})::${c.type})::text) AS c${i}`);
  const result = (await client.query(`SELECT ${checks.join(", ")} FROM public.${quote(table)}`)).rows[0];
  return rows.filter((_, i) => result[`c${i}`]).map((c) => c.name);
}
