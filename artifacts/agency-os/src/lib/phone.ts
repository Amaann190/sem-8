/** A phone number as people type it: optional +, then digits with spaces, dashes or brackets (7 to 15 digits). */
export function isValidPhone(value: string): boolean {
  const v = value.trim();
  if (!v) return true; // phone is optional everywhere it is used
  if (!/^\+?[\d\s()-]+$/.test(v)) return false;
  const digits = v.replace(/\D/g, "").length;
  return digits >= 7 && digits <= 15;
}

export const PHONE_ERROR = "Enter a valid phone number (digits, spaces, + and - only)";
