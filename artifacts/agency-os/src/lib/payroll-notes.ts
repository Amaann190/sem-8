/**
 * The notes printed with payroll figures (Phase 6 decision B-28): payroll is gross minus loss of pay plus approved
 * overtime, and statutory deductions are not calculated. The server sends the list as `notes` on the payroll
 * month summary and the payslip; when an older server does not, this text is shown instead.
 */
export const STATUTORY_DEDUCTIONS_NOTE = "Statutory deductions (PF/ESI/PT/TDS) are not calculated by this app.";

/** The server's `notes` when it sent any (trimmed, non-empty strings), otherwise the fixed statutory note. */
export function payrollNotes(notes: unknown): string[] {
  if (Array.isArray(notes)) {
    const clean = notes.filter((n): n is string => typeof n === "string").map((n) => n.trim()).filter(Boolean);
    if (clean.length > 0) return clean;
  }
  return [STATUTORY_DEDUCTIONS_NOTE];
}
