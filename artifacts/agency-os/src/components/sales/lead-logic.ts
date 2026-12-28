/** Pure lead rules: call-date buckets (IST calendar days) and form <-> API payload conversion. */
import { todayIST } from "../../lib/ist";

export type CallBucket = "OVERDUE" | "TODAY" | "UPCOMING";

/** "YYYY-MM-DD" part of a stored call/close date, or "" when unset. */
export function dayOf(value?: string | null): string {
  return value ? String(value).slice(0, 10) : "";
}

/** Which bucket a next-call date falls in, comparing calendar days against today in IST. Null when unset. */
export function callBucket(nextCallDate?: string | null, today: string = todayIST()): CallBucket | null {
  const day = dayOf(nextCallDate);
  if (!day) return null;
  if (day < today) return "OVERDUE";
  if (day === today) return "TODAY";
  return "UPCOMING";
}

/** A lead in Won that has not produced its client yet: its card offers "Convert to client". */
export function isUnconvertedWin(lead: { stage?: string | null; convertedClientId?: string | null }): boolean {
  return lead.stage === "WON" && !lead.convertedClientId;
}

/** Did this save move the lead into Won without a client? Then the conversion dialog opens, as after a drag to Won. */
export function shouldOfferConversion(
  previousStage: string | null | undefined,
  saved: { stage?: string | null; convertedClientId?: string | null },
): boolean {
  return previousStage !== "WON" && isUnconvertedWin(saved);
}

export interface LeadFormValues {
  title: string;
  stage: string;
  companyName: string;
  contactName: string;
  email: string;
  phone: string;
  value: string;
  probability: string;
  source: string;
  expectedCloseDate: string;
  nextCallDate: string;
  description: string;
  notes: string;
}

export const EMPTY_LEAD_FORM: LeadFormValues = {
  title: "", stage: "LEAD", companyName: "", contactName: "", email: "", phone: "", value: "",
  probability: "", source: "", expectedCloseDate: "", nextCallDate: "", description: "", notes: "",
};

interface LeadLike {
  title?: string | null;
  stage?: string | null;
  companyName?: string | null;
  contactName?: string | null;
  email?: string | null;
  phone?: string | null;
  value?: number | null;
  probability?: number | null;
  source?: string | null;
  expectedCloseDate?: string | null;
  nextCallDate?: string | null;
  description?: string | null;
  notes?: string | null;
}

export function leadToForm(lead: LeadLike): LeadFormValues {
  return {
    title: lead.title ?? "",
    stage: lead.stage ?? "LEAD",
    companyName: lead.companyName ?? "",
    contactName: lead.contactName ?? "",
    email: lead.email ?? "",
    phone: lead.phone ?? "",
    value: lead.value != null ? String(lead.value) : "",
    probability: lead.probability != null ? String(lead.probability) : "",
    source: lead.source ?? "",
    expectedCloseDate: dayOf(lead.expectedCloseDate),
    nextCallDate: dayOf(lead.nextCallDate),
    description: lead.description ?? "",
    notes: lead.notes ?? "",
  };
}

/** Error text for a non-numeric or negative value, else null. Blank is fine. */
export function validateLeadValue(value: string): string | null {
  const t = value.trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return "Enter an amount of 0 or more";
  return null;
}

/**
 * API body from the form. Blank optional fields are `null` when editing (so they are really cleared) and
 * omitted when creating.
 */
export function leadFormToPayload(f: LeadFormValues, mode: "create" | "edit") {
  const blank = mode === "edit" ? null : undefined;
  const text = (v: string) => (v.trim() ? v.trim() : blank);
  const num = (v: string) => (v.trim() && Number.isFinite(Number(v)) ? Number(v) : blank);
  return {
    title: f.title.trim(),
    stage: f.stage || "LEAD",
    companyName: text(f.companyName),
    contactName: text(f.contactName),
    email: text(f.email),
    phone: text(f.phone),
    value: num(f.value),
    probability: num(f.probability),
    source: text(f.source),
    expectedCloseDate: f.expectedCloseDate || blank,
    nextCallDate: f.nextCallDate || blank,
    description: f.description.trim() ? f.description : blank,
    notes: f.notes.trim() ? f.notes : blank,
  };
}
