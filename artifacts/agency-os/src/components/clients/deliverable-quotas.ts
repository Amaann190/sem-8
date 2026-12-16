/**
 * Monthly deliverable progress for a client: counts approved content posts of the current month against the
 * quotas configured on the client (`deliverableQuotas`). Nothing is invented: a client without configured
 * quotas shows counts only, with no target.
 */
import { monthKeyIST } from "../../lib/ist";

export type QuotaKind = "REEL" | "CAROUSEL" | "STORY" | "STATIC";

export interface QuotaConfig {
  type?: string;
  label?: string;
  monthlyQuota?: number;
}

export interface QuotaPost {
  status?: string | null;
  approvalStatus?: string | null;
  format?: string | null;
  contentType?: string | null;
  scheduledAt?: string | null;
  shootDate?: string | null;
  createdAt?: string | null;
}

export interface QuotaRow {
  kind: QuotaKind;
  label: string;
  approved: number;
  /** Planned posts of this kind this month (any status). */
  planned: number;
  /** Configured monthly quota, or null when the client has none for this kind. */
  target: number | null;
  /** 0-100, null when there is no target. */
  percent: number | null;
}

export interface QuotaSummary {
  rows: QuotaRow[];
  totalApproved: number;
  totalTarget: number | null;
  totalPercent: number | null;
  /** True when at least one quota is configured on the client. */
  configured: boolean;
}

const DEFAULT_ROWS: Array<{ kind: QuotaKind; label: string }> = [
  { kind: "REEL", label: "Reels & Short-Form Videos" },
  { kind: "CAROUSEL", label: "Carousels, Graphics & Stills" },
  { kind: "STORY", label: "Stories & Daily Snaps" },
];

/** Which quota bucket a post counts in, from its format or content type. */
export function postKind(p: QuotaPost): QuotaKind | null {
  const f = String(p.format ?? "").toUpperCase();
  const c = String(p.contentType ?? "").toUpperCase();
  const has = (...names: string[]) => names.includes(f) || names.includes(c);
  if (has("REEL", "VIDEO", "SHORT")) return "REEL";
  if (has("STORY")) return "STORY";
  if (has("CAROUSEL", "GRAPHIC", "PHOTO")) return "CAROUSEL";
  if (has("STATIC", "POST", "IMAGE")) return "STATIC";
  return null;
}

/** Quota type string stored on the client (REEL, CAROUSEL, STATIC, STORY, ...) as a bucket. */
export function quotaKind(type: string | undefined): QuotaKind {
  const t = String(type ?? "").toUpperCase();
  if (t.includes("REEL") || t.includes("VIDEO") || t.includes("SHORT")) return "REEL";
  if (t.includes("STORY") || t.includes("STORIES")) return "STORY";
  if (t.includes("CAROUSEL")) return "CAROUSEL";
  return "STATIC";
}

export function isApprovedPost(p: QuotaPost): boolean {
  return (
    p.status === "ADMIN_APPROVED" ||
    p.status === "SCHEDULED" ||
    p.status === "PUBLISHED" ||
    p.approvalStatus === "APPROVED"
  );
}

/** "YYYY-MM" of a stored date string: an instant with a zone is read in IST, a plain local string as written. */
export function postMonth(p: QuotaPost): string {
  const d = p.scheduledAt || p.shootDate || p.createdAt || "";
  if (!d) return "";
  if (/(?:z|[+-]\d{2}:?\d{2})$/i.test(d) && d.includes("T")) return monthKeyIST(d);
  return d.slice(0, 7);
}

const pct = (n: number, d: number) => (d > 0 ? Math.min(100, Math.round((n / d) * 100)) : 0);

export function summarizeQuotas(
  posts: readonly QuotaPost[],
  quotas: readonly QuotaConfig[] | null | undefined,
  month: string,
): QuotaSummary {
  const inMonth = posts.filter((p) => postMonth(p) === month);
  const configuredQuotas = (quotas ?? []).filter((q) => Number(q.monthlyQuota) > 0);
  const configured = configuredQuotas.length > 0;

  const rows: QuotaRow[] = configured
    ? configuredQuotas.map((q) => {
        const kind = quotaKind(q.type);
        const ofKind = inMonth.filter((p) => postKind(p) === kind);
        const approved = ofKind.filter(isApprovedPost).length;
        const target = Number(q.monthlyQuota);
        return {
          kind,
          label: q.label?.trim() || q.type || kind,
          approved,
          planned: ofKind.length,
          target,
          percent: pct(approved, target),
        };
      })
    : DEFAULT_ROWS.map(({ kind, label }) => {
        const ofKind = inMonth.filter((p) => postKind(p) === kind);
        return { kind, label, approved: ofKind.filter(isApprovedPost).length, planned: ofKind.length, target: null, percent: null };
      });

  const totalApproved = rows.reduce((s, r) => s + r.approved, 0);
  const totalTarget = configured ? rows.reduce((s, r) => s + (r.target ?? 0), 0) : null;
  return {
    rows,
    totalApproved,
    totalTarget,
    totalPercent: totalTarget != null ? pct(totalApproved, totalTarget) : null,
    configured,
  };
}
