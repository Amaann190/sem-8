import { toast } from "sonner";
import { openAuthenticatedHtml } from "@/lib/secure-open";

/** Opens the printable report in a sandboxed window (openAuthenticatedHtml toasts its own failures). */
export async function downloadWorkReportPdf(reportId: string, title?: string | null): Promise<void> {
  toast.info("Preparing printable report...");
  await openAuthenticatedHtml(`/api/work-reports/${encodeURIComponent(reportId)}/pdf`, title || "Work Report");
}
