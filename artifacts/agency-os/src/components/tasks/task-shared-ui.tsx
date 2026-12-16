import type { ReactElement } from "react";
import { AlertCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Wraps a card in a hover tooltip that shows the task description (no tooltip when there is none). */
export function DescriptionTooltip({ description, children }: { description?: string | null; children: ReactElement }) {
  if (!description?.trim()) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent className="z-50 bg-slate-900 border border-slate-800 text-slate-100 dark:bg-slate-950 dark:border-slate-850 p-3 max-w-sm whitespace-pre-wrap rounded-lg shadow-xl leading-relaxed text-xs font-normal">
        <div className="font-semibold text-slate-600 dark:text-slate-400 mb-1 border-b border-slate-800 pb-1">Description</div>
        {description}
      </TooltipContent>
    </Tooltip>
  );
}

/** The request-tracker badge for a task's approval status. */
export function TaskApprovalBadge({ status, pendingLabel = "Pending" }: { status?: string | null; pendingLabel?: string }) {
  switch (status) {
    case "PENDING":
      return <Badge className="bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400 dark:border-amber-900">{pendingLabel}</Badge>;
    case "REJECTED":
      return <Badge className="bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/40 dark:text-rose-400 dark:border-rose-900">Rejected</Badge>;
    case "MODIFIED":
      return <Badge className="bg-blue-100 text-blue-800 border-blue-200 dark:bg-blue-950/40 dark:text-blue-400 dark:border-blue-900">Modified</Badge>;
    case "MANAGER_APPROVED":
      return <Badge className="bg-violet-100 text-violet-800 border-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:border-violet-900">Manager Approved</Badge>;
    default:
      return <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-900">Approved</Badge>;
  }
}

/** Shown instead of an empty board when the task list could not be loaded. */
export function TaskLoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-2 py-12 text-center border border-dashed border-rose-300 rounded-xl bg-rose-50/40 dark:bg-rose-950/10">
      <AlertCircle className="h-8 w-8 text-rose-600 dark:text-rose-400" />
      <p className="text-sm font-semibold text-foreground">Could not load tasks</p>
      <p className="text-xs text-muted-foreground max-w-md">{message}</p>
      <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>
    </div>
  );
}
