import { db } from "@workspace/db";
import { agencySettings } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { createError } from "../middleware/errorHandler";
import { stateCodeOf } from "./money";

/**
 * Company (issuer) details: the one source for prints, exports and the GST state decision
 * (decisions.md "Phase 4 contracts"). Stored in the existing agency_settings row. Unset values are "".
 * There is no placeholder anywhere: an empty GSTIN stays empty and the UI shows a warning.
 */
export interface CompanySettings {
  legalName: string;
  address: string;
  city: string;
  state: string;
  stateCode: string;
  pincode: string;
  gstin: string;
  pan: string;
  email: string;
  phone: string;
  website: string;
  logoUrl: string;
  bankName: string;
  bankAccountName: string;
  bankAccountNumber: string;
  ifsc: string;
  upiId: string;
}

export const COMPANY_FIELDS = [
  "legalName", "address", "city", "state", "stateCode", "pincode", "gstin", "pan", "email", "phone", "website",
  "logoUrl", "bankName", "bankAccountName", "bankAccountNumber", "ifsc", "upiId",
] as const satisfies ReadonlyArray<keyof CompanySettings>;

/** API field -> agency_settings column property. */
const COLUMN: Record<keyof CompanySettings, string> = {
  legalName: "legalName",
  address: "address",
  city: "companyCity",
  state: "companyState",
  stateCode: "companyStateCode",
  pincode: "companyPincode",
  gstin: "gstin",
  pan: "businessPan",
  email: "email",
  phone: "phone",
  website: "website",
  logoUrl: "logoUrl",
  bankName: "bankName",
  bankAccountName: "bankAccountName",
  bankAccountNumber: "bankAccountNumber",
  ifsc: "bankIfsc",
  upiId: "upiId",
};

export const EMPTY_COMPANY: CompanySettings = {
  legalName: "", address: "", city: "", state: "", stateCode: "", pincode: "", gstin: "", pan: "", email: "",
  phone: "", website: "", logoUrl: "", bankName: "", bankAccountName: "", bankAccountNumber: "", ifsc: "", upiId: "",
};

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UPI_PATTERN = /^[A-Za-z0-9._-]{2,256}@[A-Za-z][A-Za-z0-9.-]{1,63}$/;

const MAX_LENGTH: Partial<Record<keyof CompanySettings, number>> = {
  legalName: 200, address: 500, city: 100, state: 100, website: 300, logoUrl: 1000, bankName: 150,
  bankAccountName: 150, phone: 30, email: 200,
};

async function readRow() {
  let row = await db.query.agencySettings.findFirst({ where: eq(agencySettings.id, "default") });
  if (!row) {
    const [created] = await db.insert(agencySettings).values({ id: "default" }).onConflictDoNothing().returning();
    row = created ?? (await db.query.agencySettings.findFirst({ where: eq(agencySettings.id, "default") }));
  }
  return row as Record<string, any> | undefined;
}

export async function getCompanySettings(): Promise<CompanySettings> {
  const row = await readRow();
  const out = { ...EMPTY_COMPANY };
  if (!row) return out;
  for (const field of COMPANY_FIELDS) {
    const v = row[COLUMN[field]];
    out[field] = v === null || v === undefined ? "" : String(v);
  }
  return out;
}

/** Validates a PUT body. Only known string fields are read; absent fields stay unchanged; "" clears a field. */
export function parseCompanyInput(body: unknown): Partial<CompanySettings> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw createError("Request body is required", 400);
  const src = body as Record<string, unknown>;
  const out: Partial<CompanySettings> = {};
  for (const field of COMPANY_FIELDS) {
    if (!(field in src)) continue;
    const raw = src[field];
    if (raw === null || raw === undefined) { out[field] = ""; continue; }
    if (typeof raw !== "string" && typeof raw !== "number") throw createError(`${field} must be a string`, 400, undefined, field);
    let v = String(raw).trim();
    const max = MAX_LENGTH[field] ?? 100;
    if (v.length > max) throw createError(`${field} is too long (max ${max} characters)`, 400, undefined, field);
    if (field === "gstin" || field === "pan" || field === "ifsc") v = v.toUpperCase();
    if (v) {
      if (field === "gstin" && !GSTIN_PATTERN.test(v)) throw createError("Invalid GSTIN format", 400, undefined, field);
      if (field === "pan" && !PAN_PATTERN.test(v)) throw createError("Invalid PAN format", 400, undefined, field);
      if (field === "ifsc" && !IFSC_PATTERN.test(v)) throw createError("Invalid IFSC format", 400, undefined, field);
      if (field === "email" && !EMAIL_PATTERN.test(v)) throw createError("Invalid email address", 400, undefined, field);
      if (field === "pincode" && !/^[0-9]{6}$/.test(v)) throw createError("Pincode must be 6 digits", 400, undefined, field);
      if (field === "stateCode" && !/^[0-9]{2}$/.test(v)) throw createError("State code must be 2 digits", 400, undefined, field);
      if (field === "bankAccountNumber" && !/^[0-9A-Za-z]{6,34}$/.test(v)) throw createError("Invalid bank account number", 400, undefined, field);
      if (field === "upiId" && !UPI_PATTERN.test(v)) throw createError("Invalid UPI id", 400, undefined, field);
      if (field === "logoUrl" && !/^(https?:\/\/|\/)/i.test(v)) throw createError("logoUrl must be an http(s) URL or a path starting with /", 400, undefined, field);
      if (field === "website" && !/^(https?:\/\/)/i.test(v)) throw createError("website must start with http:// or https://", 400, undefined, field);
    }
    out[field] = v;
  }
  return out;
}

/** Applies a validated patch. Rejects a state code that disagrees with the GSTIN or the state name. */
export async function saveCompanySettings(patch: Partial<CompanySettings>): Promise<CompanySettings> {
  const current = await getCompanySettings();
  const next = { ...current, ...patch };
  const codeFromGstin = next.gstin ? next.gstin.slice(0, 2) : "";
  if (next.stateCode && codeFromGstin && next.stateCode !== codeFromGstin) {
    throw createError("State code does not match the first two digits of the GSTIN", 400, undefined, "stateCode");
  }
  const codeFromName = next.state ? stateCodeOf(next.state) : null;
  if (next.stateCode && codeFromName && next.stateCode !== codeFromName) {
    throw createError("State code does not match the state name", 400, undefined, "stateCode");
  }
  if (codeFromGstin && codeFromName && codeFromGstin !== codeFromName) {
    throw createError("State does not match the first two digits of the GSTIN", 400, undefined, "state");
  }

  await readRow(); // make sure the row exists
  const set: Record<string, unknown> = { updatedAt: new Date() };
  for (const field of COMPANY_FIELDS) {
    if (field in patch) set[COLUMN[field]] = (patch as any)[field] === "" ? null : (patch as any)[field];
  }
  await db.update(agencySettings).set(set as any).where(eq(agencySettings.id, "default"));
  return getCompanySettings();
}
