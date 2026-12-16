import { Link } from "wouter";
import { format } from "date-fns";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Video, Layers, CheckCircle2, Sparkles, ExternalLink, Image as ImageIcon } from "lucide-react";
import type { QuotaKind, QuotaSummary } from "./deliverable-quotas";

const ICONS: Record<QuotaKind, { Icon: typeof Video; color: string }> = {
  REEL: { Icon: Video, color: "text-rose-600 dark:text-rose-400" },
  CAROUSEL: { Icon: Layers, color: "text-violet-600 dark:text-violet-400" },
  STORY: { Icon: CheckCircle2, color: "text-amber-700 dark:text-amber-400" },
  STATIC: { Icon: ImageIcon, color: "text-sky-700 dark:text-sky-400" },
};

export function DeliverableQuotasCard({ summary, monthLabel }: { summary: QuotaSummary; monthLabel?: string }) {
  const month = monthLabel ?? format(new Date(), "MMMM yyyy");
  return (
    <Card className="border-primary/20 bg-gradient-to-br from-card via-card to-primary/[0.03] shadow-xs">
      <CardHeader className="pb-3 flex flex-row items-center justify-between space-y-0">
        <div className="space-y-0.5">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            Monthly Retainer Deliverable Quotas
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            {summary.configured
              ? `${month} Pipeline • ${summary.totalApproved} of ${summary.totalTarget} deliverables approved (${summary.totalPercent}%)`
              : `${month} Pipeline • ${summary.totalApproved} deliverables approved. No monthly quota is configured for this client.`}
          </p>
        </div>
        <Link href="/content">
          <Button size="sm" variant="outline" className="h-7 text-xs gap-1 border-primary/30 text-primary hover:bg-primary/10">
            <span>Open Studio</span>
            <ExternalLink className="h-3 w-3" />
          </Button>
        </Link>
      </CardHeader>
      <CardContent className="space-y-4">
        {summary.rows.map((row) => {
          const { Icon, color } = ICONS[row.kind];
          return (
            <div key={`${row.kind}-${row.label}`} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold flex items-center gap-1.5 text-foreground">
                  <Icon className={`h-3.5 w-3.5 ${color}`} />
                  {row.label}
                </span>
                <span className="font-bold text-foreground">
                  <span className="text-emerald-700 dark:text-emerald-400">{row.approved}</span>
                  {row.target != null ? (
                    <>
                      {" "}/ {row.target}
                      <span className="text-muted-foreground font-normal ml-1">({row.percent}%)</span>
                    </>
                  ) : (
                    <span className="text-muted-foreground font-normal ml-1">approved of {row.planned} planned</span>
                  )}
                </span>
              </div>
              {row.target != null && <Progress value={row.percent ?? 0} className="h-2" />}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
