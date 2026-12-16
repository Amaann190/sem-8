/** Labels shared by the client list and the client detail page. Values match the API enum (RETAINER ... CHURNED). */
export const CLIENT_CATEGORY_LABELS: Record<string, string> = {
  RETAINER: "Retainer",
  ONE_TIME: "One-Time",
  PARTNER: "Partner",
  LEAD: "Lead",
  INACTIVE: "Inactive",
  CHURNED: "Churned",
};

export const CLIENT_CATEGORY_OPTIONS = Object.entries(CLIENT_CATEGORY_LABELS).map(([value, label]) => ({ value, label }));

export function clientCategoryLabel(category: string | null | undefined): string {
  const key = String(category ?? "RETAINER").toUpperCase();
  return CLIENT_CATEGORY_LABELS[key] ?? String(category);
}
