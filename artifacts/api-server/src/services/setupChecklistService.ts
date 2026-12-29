import { db } from "@workspace/db";
import { agencySettings, clientsTable, holidaysTable, invoicesTable, quotationsTable, usersTable } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";
import { FIXED_DATE_HOLIDAYS } from "../lib/bootstrap";
import { stateCodeOf } from "../lib/money";

/** The first-run steps, in the order the dashboard card shows them. */
export const SETUP_STEP_IDS = ["company", "team", "salary", "holidays", "client", "quotation"] as const;
export type SetupStepId = (typeof SETUP_STEP_IDS)[number];
export type SetupFacts = Record<SetupStepId, boolean>;

export interface SetupChecklist {
  steps: { id: SetupStepId; done: boolean }[];
  doneCount: number;
  total: number;
  complete: boolean;
}

export function buildSetupSteps(facts: SetupFacts): SetupChecklist {
  const steps = SETUP_STEP_IDS.map((id) => ({ id, done: facts[id] }));
  const doneCount = steps.filter((s) => s.done).length;
  return { steps, doneCount, total: steps.length, complete: doneCount === steps.length };
}

/**
 * Which first-run steps are done. Read-only: it does not use getCompanySettings(), which creates the settings row.
 * Soft-deleted rows count, so deleting something later does not reopen a step.
 */
export async function getSetupChecklist(): Promise<SetupChecklist> {
  // A public sign-up waiting for approval is inactive and has no creator: it is not a team member yet.
  const teamMember = sql`${usersTable.systemRole} NOT IN ('SUPER_ADMIN', 'CLIENT')
    AND (${usersTable.createdBy} IS NOT NULL OR ${usersTable.isActive})`;
  // Bootstrap adds these to every install, so they do not show that anyone entered this agency's holidays.
  const builtInHoliday = sql.join(
    FIXED_DATE_HOLIDAYS.map((h) => sql`(${holidaysTable.name} = ${h.name} AND to_char(${holidaysTable.date}, 'MM-DD') = ${h.monthDay})`),
    sql` OR `,
  );

  const [[company], found] = await Promise.all([
    db
      .select({
        legalName: agencySettings.legalName,
        stateCode: agencySettings.companyStateCode,
        state: agencySettings.companyState,
        gstin: agencySettings.gstin,
      })
      .from(agencySettings)
      .where(eq(agencySettings.id, "default")),
    db.execute<Omit<SetupFacts, "company">>(sql`
      SELECT EXISTS (SELECT 1 FROM ${usersTable} WHERE ${teamMember}) AS team,
             EXISTS (SELECT 1 FROM ${usersTable} WHERE ${teamMember} AND ${usersTable.monthlySalary} > 0) AS salary,
             EXISTS (SELECT 1 FROM ${holidaysTable} WHERE NOT (${builtInHoliday})) AS holidays,
             EXISTS (SELECT 1 FROM ${clientsTable}) AS client,
             EXISTS (SELECT 1 FROM ${quotationsTable}) OR EXISTS (SELECT 1 FROM ${invoicesTable}) AS quotation`),
  ]);

  // The GSTIN is only one way to know the state: an agency that is not GST registered can still finish.
  const stateKnown = [company?.stateCode, company?.state, company?.gstin].some((v) => stateCodeOf(v) !== null);
  return buildSetupSteps({ ...found.rows[0], company: Boolean(company?.legalName?.trim()) && stateKnown });
}
