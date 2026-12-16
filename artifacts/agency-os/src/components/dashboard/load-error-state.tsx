import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { errorMessage } from "@/lib/api-fetch";

/** Shown when a query failed, so a failure is never mistaken for "no data". */
export function LoadErrorState({
  title = "Could not load this page",
  error,
  onRetry,
  className = "",
}: {
  title?: string;
  error?: unknown;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div role="alert" className={`text-center py-16 border border-destructive/30 rounded-2xl bg-destructive/5 space-y-3 ${className}`}>
      <AlertTriangle className="h-8 w-8 text-destructive mx-auto" aria-hidden="true" />
      <p className="text-base font-semibold text-foreground">{title}</p>
      <p className="text-xs text-muted-foreground max-w-md mx-auto">{errorMessage(error, "Please try again in a moment.")}</p>
      {onRetry && (
        <Button variant="outline" size="sm" onClick={onRetry} className="text-xs">
          <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
        </Button>
      )}
    </div>
  );
}
