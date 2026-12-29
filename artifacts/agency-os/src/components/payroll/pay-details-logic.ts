import { isValidIfsc, isValidPan } from "@/lib/money";

/** GET and PATCH /api/payroll/:userId/pay-details. The account number is masked, so it is never sent back. */
export interface PayDetails {
  userId: string;
  name: string;
  monthlySalary: number;
  bankAccountNo: string | null;
  bankIfsc: string | null;
  panNumber: string | null;
  /** Only a Super Admin may change a salary. */
  canEditSalary: boolean;
  /** False on somebody else's account with a manager-level role or admin access, unless you are Super Admin. */
  canEditBank: boolean;
}

export interface PayForm {
  monthlySalary: string;
  /** A new account number; empty keeps the saved one. */
  bankAccountNo: string;
  removeAccount: boolean;
  bankIfsc: string;
  panNumber: string;
}

export type PayFormErrors = Partial<Record<keyof PayForm, string>>;

export function toPayForm(d: PayDetails): PayForm {
  return {
    monthlySalary: d.monthlySalary > 0 ? String(d.monthlySalary) : "",
    bankAccountNo: "",
    removeAccount: false,
    bankIfsc: d.bankIfsc ?? "",
    panNumber: d.panNumber ?? "",
  };
}

const compact = (v: string) => v.replace(/\s+/g, "");
const code = (v: string) => compact(v).toUpperCase();

export function validatePayForm(f: PayForm): PayFormErrors {
  const errors: PayFormErrors = {};
  const salary = f.monthlySalary.trim();
  if (salary && !/^\d+(\.\d+)?$/.test(salary)) errors.monthlySalary = "Enter a plain amount of 0 or more, for example 42000";
  if (!f.removeAccount && compact(f.bankAccountNo) && !/^[0-9A-Za-z]{6,34}$/.test(compact(f.bankAccountNo))) {
    errors.bankAccountNo = "Enter 6 to 34 letters and digits";
  }
  if (!isValidIfsc(code(f.bankIfsc))) errors.bankIfsc = "Enter a valid 11-character IFSC (e.g. HDFC0001234)";
  if (!isValidPan(code(f.panNumber))) errors.panNumber = "Enter a valid 10-character PAN (e.g. ABCDE1234F)";
  return errors;
}

/** Only the fields that differ from what was loaded; null clears one. Empty when there is nothing to save. */
export function payPatch(before: PayDetails, f: PayForm): Record<string, string | number | null> {
  const patch: Record<string, string | number | null> = {};
  const salary = Number(f.monthlySalary.trim() || 0);
  if (before.canEditSalary && salary !== before.monthlySalary) patch.monthlySalary = salary;
  if (!before.canEditBank) return patch;
  if (f.removeAccount) {
    if (before.bankAccountNo) patch.bankAccountNo = null;
  } else if (compact(f.bankAccountNo)) {
    patch.bankAccountNo = compact(f.bankAccountNo);
  }
  if (code(f.bankIfsc) !== (before.bankIfsc ?? "")) patch.bankIfsc = code(f.bankIfsc) || null;
  if (code(f.panNumber) !== (before.panNumber ?? "")) patch.panNumber = code(f.panNumber) || null;
  return patch;
}

/** Names on the register without a salary: finalizing would save a payslip of 0 for them. */
export function zeroSalaryNames(
  rows: readonly { name?: string | null; userName?: string | null; email?: string | null; monthlySalary?: number | null; baseSalary?: number | null }[],
): string[] {
  return rows
    .filter((e) => !(Number(e.monthlySalary ?? e.baseSalary) > 0))
    .map((e) => e.name || e.userName || e.email || "Employee");
}
