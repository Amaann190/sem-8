import { format } from "date-fns";
import { Activity, Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { ActivityEntry, DeadlineItem } from "../dashboard-types";

export function DeadlinesActivityRow({ deadlines, activity }: { deadlines: DeadlineItem[]; activity: ActivityEntry[] }) {
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      <Card className="bg-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Clock className="h-4 w-4 text-primary" /> Upcoming Deadlines
          </CardTitle>
        </CardHeader>
        <CardContent>
          {deadlines.length === 0 ? (
            <div className="flex flex-col items-center py-8 text-muted-foreground border border-dashed border-border rounded-xl">
              <Clock className="h-8 w-8 mb-2 opacity-20" />
              <p className="text-sm font-medium">No upcoming deadlines</p>
            </div>
          ) : (
            <div className="space-y-2 max-h-[280px] overflow-y-auto pr-1">
              {deadlines.map((item) => (
                <div
                  key={item.id}
                  className={cn(
                    "flex items-center gap-3 p-3 rounded-lg border transition-all",
                    item.overdue ? "border-rose-500/30 bg-rose-500/5" : "border-border bg-muted/10 hover:bg-muted/20",
                  )}
                >
                  <span className="text-base shrink-0">{item.type === "project" ? "💼" : item.type === "task" ? "📋" : "🌴"}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-foreground truncate">{item.title}</p>
                    <div className="flex items-center gap-2 mt-0.5">
                      <Badge variant="outline" className="text-xs px-1 py-0 uppercase">
                        {item.type}
                      </Badge>
                      {item.extraInfo && <span className="text-xs text-muted-foreground">{item.extraInfo}</span>}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className={cn("text-xs font-bold", item.overdue ? "text-rose-600 dark:text-rose-400 animate-pulse" : "text-foreground")}>
                      {item.date ? format(new Date(item.date), "dd MMM") : "—"}
                    </p>
                    {item.overdue && <p className="text-xs text-rose-400">Overdue</p>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="bg-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <Activity className="h-4 w-4 text-primary" /> Recent Activity
          </CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length === 0 ? (
            <div className="flex flex-col items-center py-8 text-muted-foreground border border-dashed border-border rounded-xl">
              <Activity className="h-8 w-8 mb-2 opacity-20" />
              <p className="text-sm font-medium">No recent activity</p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[280px] overflow-y-auto pr-1">
              {activity.slice(0, 10).map((act) => (
                <div key={act.id} className="flex gap-3 items-start text-xs border-b border-border/30 pb-3 last:border-0 last:pb-0">
                  <span className="text-base shrink-0">{act.type === "project" ? "💼" : act.type === "leave" ? "🌴" : "📋"}</span>
                  <div className="flex-1 min-w-0">
                    <p className="text-foreground/90 font-medium leading-snug">{act.message}</p>
                    <p className="text-xs text-muted-foreground mt-0.5">{act.createdAt ? format(new Date(act.createdAt), "dd MMM yyyy, hh:mm a") : ""}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
