import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { CheckCircle2, ChevronRight, Circle, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { apiJson } from "@/lib/api-fetch";
import { setupStepInfo } from "./setup-checklist-steps";

interface SetupStatus {
  steps: { id: string; done: boolean }[];
  doneCount: number;
  total: number;
  complete: boolean;
}

const hiddenKey = (userId: string) => `agencyos_setup_hidden:${userId}`;

function readHidden(userId: string): boolean {
  try {
    return localStorage.getItem(hiddenKey(userId)) === "1";
  } catch {
    return false;
  }
}

function saveHidden(userId: string, hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(hiddenKey(userId), "1");
    else localStorage.removeItem(hiddenKey(userId));
  } catch {
    // Storage is blocked or full: the choice lasts until the page is left.
  }
}

/**
 * First steps for a new agency, on the Super Admin dashboard. It is a guide only, so it shows nothing while loading,
 * on any error and once everything is done. Hiding it is remembered per user in this browser.
 */
export function SetupChecklist({ userId }: { userId: string }) {
  const [hidden, setHidden] = useState(() => readHidden(userId));
  // True after a click on Hide or Show: that button is gone, so keyboard focus moves to the one that replaced it.
  const [toggled, setToggled] = useState(false);
  const { data, isError } = useQuery({
    queryKey: ["dashboard", "setup"],
    queryFn: ({ signal }) => apiJson<SetupStatus>("/api/dashboard/setup", { signal }),
    staleTime: 0,
    refetchOnMount: "always",
  });

  if (isError || !data || data.complete || !Array.isArray(data.steps)) return null;
  // Counted from the steps shown, so the numbers always match the list.
  const steps = data.steps.flatMap(({ id, done }) => {
    const info = setupStepInfo(id);
    return info ? [{ id, done, ...info }] : [];
  });
  const doneCount = steps.filter((s) => s.done).length;
  if (doneCount === steps.length) return null;

  const toggle = (next: boolean) => {
    saveHidden(userId, next);
    setHidden(next);
    setToggled(true);
  };

  if (hidden) {
    return (
      <Button variant="outline" size="sm" autoFocus={toggled} onClick={() => toggle(false)} className="gap-1.5 text-xs">
        <ListChecks className="h-3.5 w-3.5" /> Show setup checklist ({doneCount} of {steps.length})
      </Button>
    );
  }

  const percent = Math.round((doneCount / steps.length) * 100);
  return (
    <Card className="bg-card" data-testid="setup-checklist">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <CardTitle className="text-base">
              <h2>Set up your agency</h2>
            </CardTitle>
            <p className="text-sm text-muted-foreground mt-0.5">
              {doneCount} of {steps.length} done
            </p>
          </div>
          <Button variant="ghost" size="sm" autoFocus={toggled} aria-label="Hide setup checklist" onClick={() => toggle(true)} className="text-xs">
            Hide
          </Button>
        </div>
        <Progress
          value={percent}
          aria-label="Setup progress"
          aria-valuenow={percent}
          aria-valuetext={`${doneCount} of ${steps.length} done`}
          className="mt-2"
        />
      </CardHeader>
      <CardContent>
        <ol className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {steps.map((step) => (
            <li key={step.id}>
              {step.done ? (
                <div className="flex items-start gap-3 rounded-lg border border-border/50 bg-muted/30 p-3 h-full">
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                  <p className="text-sm font-medium text-muted-foreground">
                    <span className="sr-only">Done: </span>
                    {step.title}
                  </p>
                </div>
              ) : (
                <Link
                  href={step.href}
                  className="flex items-start gap-3 rounded-lg border border-border p-3 h-full transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <Circle className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium text-foreground">{step.title}</span>
                    <span className="block text-xs text-muted-foreground mt-0.5">{step.hint}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 self-center text-muted-foreground" aria-hidden="true" />
                </Link>
              )}
            </li>
          ))}
        </ol>
      </CardContent>
    </Card>
  );
}
