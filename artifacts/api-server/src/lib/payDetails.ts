import { eq } from "drizzle-orm";
import { db } from "@workspace/db";
import { auditLogsTable, usersTable } from "@workspace/db/schema";
import { round2 } from "@workspace/money";
import { createError } from "../middleware/errorHandler";
import { parseCompanyInput } from "./companySettings";
import { maskTail } from "./payrollAccess";

/** What payroll pays an employee, and where. Stored on the users row. */
export interface PayDetails {
  monthlySalary: number;
  bankAccountNo: string | null;
  bankIfsc: string | null;
  panNumber: string | null;
}

export type PayDetailsField = keyof PayDetails;

export const PAY_DETAILS_UPDATED = "PAY_DETAILS_UPDATED";

/** users.monthly_salary is numeric(14,2). */
const MAX_SALARY = 999_999_999_999.99;

function parseSalary(raw: unknown): number {
  if (raw === null || raw === "") return 0; // cleared: 0 is how the app stores "no salary recorded"
  // Text must be a plain decimal amount: Number() alone would also read "0x10" and "1e5".
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw) : NaN;
  if (!Number.isFinite(n)) throw createError("Monthly salary must be a plain amount, for example 42000 or 42000.50", 400, undefined, "monthlySalary");
  if (n < 0) throw createError("Monthly salary cannot be negative", 400, undefined, "monthlySalary");
  if (n > MAX_SALARY) throw createError("Monthly salary is too large", 400, undefined, "monthlySalary");
  return round2(n);
}

/** Bank account, IFSC and PAN follow the same patterns as the company's own (lib/companySettings.ts). */
function parseIdentifier(field: PayDetailsField, companyField: "bankAccountNumber" | "ifsc" | "pan", raw: unknown): string | null {
  if (raw === null) return null;
  // A JSON number would lose the leading zeros of an account number.
  if (typeof raw !== "string") throw createError(`${field} must be text`, 400, undefined, field);
  try {
    return parseCompanyInput({ [companyField]: raw })[companyField] || null;
  } catch (err) {
    throw createError((err as Error).message, 400, undefined, field);
  }
}

/** Validates a PATCH body. Absent fields stay unchanged; null or "" clears one. */
export function parsePayDetailsInput(body: unknown): Partial<PayDetails> {
  const src = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  const out: Partial<PayDetails> = {};
  if (src.monthlySalary !== undefined) out.monthlySalary = parseSalary(src.monthlySalary);
  if (src.bankAccountNo !== undefined) out.bankAccountNo = parseIdentifier("bankAccountNo", "bankAccountNumber", src.bankAccountNo);
  if (src.bankIfsc !== undefined) out.bankIfsc = parseIdentifier("bankIfsc", "ifsc", src.bankIfsc);
  if (src.panNumber !== undefined) out.panNumber = parseIdentifier("panNumber", "pan", src.panNumber);
  if (Object.keys(out).length === 0) {
    throw createError("Send at least one of monthlySalary, bankAccountNo, bankIfsc or panNumber", 400);
  }
  return out;
}

/** The changed fields as they go into the audit log: account and PAN keep only their last four characters. */
function auditPayDetails(values: PayDetails, fields: readonly PayDetailsField[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) {
    out[f] = (f === "bankAccountNo" || f === "panNumber") && values[f] ? maskTail(values[f]) : values[f];
  }
  return out;
}

/** Writes the audit row of a pay change. Call it in the transaction that makes the change, so neither exists alone. */
export async function writePayAudit(
  tx: Pick<typeof db, "select" | "insert">,
  actorId: string,
  target: { id: string; name: string },
  before: PayDetails,
  after: PayDetails,
  changedFields: readonly PayDetailsField[],
): Promise<void> {
  const [actor] = await tx.select({ name: usersTable.name }).from(usersTable).where(eq(usersTable.id, actorId));
  await tx.insert(auditLogsTable).values({
    adminUserId: actorId,
    adminUserName: actor?.name ?? null,
    targetUserId: target.id,
    targetUserName: target.name,
    action: PAY_DETAILS_UPDATED,
    reason: "Pay details updated",
    details: JSON.stringify({
      changedFields,
      before: auditPayDetails(before, changedFields),
      after: auditPayDetails(after, changedFields),
    }),
  });
}

/** The pay columns of a users row, with empty values made uniform. */
export function toPayDetails(row: { [K in keyof PayDetails]: PayDetails[K] | null }): PayDetails {
  return {
    monthlySalary: Number(row.monthlySalary) || 0,
    bankAccountNo: row.bankAccountNo || null,
    bankIfsc: row.bankIfsc || null,
    panNumber: row.panNumber || null,
  };
}

/**
 * The audit list is open to everyone with users.view, who may not see salaries (lib/payrollAccess.ts). They still see
 * that pay details were changed, by whom and which fields, without the values.
 */
export function redactPayAudit<T extends { action: string; details: string | null }>(row: T): T {
  if (row.action !== PAY_DETAILS_UPDATED) return row;
  let changedFields: unknown = [];
  try {
    changedFields = JSON.parse(row.details ?? "{}").changedFields ?? [];
  } catch {
    // Unreadable details are dropped as a whole.
  }
  return { ...row, details: JSON.stringify({ changedFields }) };
}
