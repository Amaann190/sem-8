/**
 * Company (issuer) details for every print and export: legal name, address, GSTIN, PAN,
 * bank account, IFSC, UPI and logo. Source of truth is `GET /api/settings/company`
 * (decisions.md, "Phase 4 contracts"); `PUT /api/settings/company` needs `settings.update`.
 * Nothing issuer-related is hard-coded or cached in the browser.
 */
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { getAuthToken } from "../lib/auth-session";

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

export const COMPANY_FIELDS: ReadonlyArray<keyof CompanySettings> = [
  "legalName", "address", "city", "state", "stateCode", "pincode", "gstin", "pan", "email", "phone",
  "website", "logoUrl", "bankName", "bankAccountName", "bankAccountNumber", "ifsc", "upiId",
];

export const EMPTY_COMPANY: CompanySettings = {
  legalName: "", address: "", city: "", state: "", stateCode: "", pincode: "", gstin: "", pan: "",
  email: "", phone: "", website: "", logoUrl: "", bankName: "", bankAccountName: "",
  bankAccountNumber: "", ifsc: "", upiId: "",
};

/** The visible warning printed in place of a GSTIN while the company GSTIN is empty. */
export const COMPANY_GSTIN_WARNING = "Company GSTIN not set: Settings > Company";

export const COMPANY_SETTINGS_QUERY_KEY = ["settings", "company"] as const;
export const COMPANY_SETTINGS_STALE_MS = 10 * 60 * 1000;

/** Coerce an API payload into the strict all-strings shape ("" when unset). */
export function normalizeCompany(raw: unknown): CompanySettings {
  const src = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = { ...EMPTY_COMPANY };
  for (const key of COMPANY_FIELDS) {
    const v = src[key];
    out[key] = v === null || v === undefined ? "" : String(v);
  }
  return out;
}

async function readError(res: Response, fallback: string): Promise<Error> {
  const body = await res.json().catch(() => ({}));
  return new Error((body && typeof body.error === "string" && body.error) || fallback);
}

function authInit(extra?: RequestInit): RequestInit {
  const token = getAuthToken();
  const headers: Record<string, string> = { ...(extra?.headers as Record<string, string> | undefined) };
  if (token) headers.Authorization = `Bearer ${token}`;
  return { ...extra, headers };
}

export async function fetchCompanySettings(): Promise<CompanySettings> {
  const res = await fetch("/api/settings/company", authInit());
  if (!res.ok) throw await readError(res, "Could not load company details");
  return normalizeCompany(await res.json());
}

export async function saveCompanySettings(values: CompanySettings): Promise<CompanySettings> {
  const res = await fetch("/api/settings/company", authInit({
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(values),
  }));
  if (!res.ok) throw await readError(res, "Could not save company details");
  return normalizeCompany(await res.json());
}

export function useCompanySettings(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: COMPANY_SETTINGS_QUERY_KEY,
    queryFn: fetchCompanySettings,
    staleTime: COMPANY_SETTINGS_STALE_MS,
    retry: 1,
    enabled: options.enabled ?? true,
  });
}

/**
 * For click handlers that print or export: returns the cached company details, fetching them
 * first when needed, so a document is never printed with the issuer block half-empty.
 */
export function ensureCompanySettings(qc: QueryClient): Promise<CompanySettings> {
  return qc.ensureQueryData({
    queryKey: COMPANY_SETTINGS_QUERY_KEY,
    queryFn: fetchCompanySettings,
    staleTime: COMPANY_SETTINGS_STALE_MS,
  });
}

export function useSaveCompanySettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: saveCompanySettings,
    onSuccess: (saved) => {
      qc.setQueryData(COMPANY_SETTINGS_QUERY_KEY, saved);
    },
  });
}

/** "Street, City, State, PIN" with empty parts dropped. */
export function companyAddressLine(c: CompanySettings): string {
  return [c.address, c.city, c.state, c.pincode].map((p) => p.trim()).filter(Boolean).join(", ");
}
