import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Clock, Flame, ArrowRight } from "lucide-react";
import { format } from "date-fns";
import { todayIST } from "@/lib/ist";
import { dayParts } from "../dashboard-time";
import { cn } from "@/lib/utils";
import { PLATFORM_DOT } from "../dashboard-components";
import type { AdminStats } from "../dashboard-types";
import { clickable } from "@/lib/a11y";

export function DeadlinesAndContentSection({
  stats,
  navigate,
  allWeekPosts,
  weekDays,
  postsByDay,
}: {
  stats: AdminStats;
  navigate: (path: string) => void;
  allWeekPosts: ReadonlyArray<unknown>;
  /** The week as "YYYY-MM-DD" strings (IST), Monday first. */
  weekDays: string[];
  postsByDay: Record<string, { platform: string }[]>;
}) {
  return (
    <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
      {/* Upcoming Deadlines */}
      <Card className="xl:col-span-2 bg-card">
        <CardHeader className="pb-3 flex flex-row items-center justify-between">
          <CardTitle className="text-base flex items-center gap-2">
            <Clock className="h-4 w-4 text-primary" /> Upcoming Deadlines & Leave Schedules
          </CardTitle>
          <span className="text-xs text-muted-foreground">Chronological priorities</span>
        </CardHeader>
        <CardContent>
          {stats.upcomingDeadlines?.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-10 text-muted-foreground border border-dashed border-border rounded-xl bg-card/10">
              <Clock className="h-8 w-8 mb-2 opacity-30" />
              <p className="text-sm font-medium">All quiet this month</p>
              <p className="text-xs opacity-75 mt-0.5">No upcoming deadlines or employee leaves scheduled</p>
            </div>
          ) : (
            <div className="space-y-2.5 max-h-[300px] overflow-y-auto pr-1">
              {stats.upcomingDeadlines?.map((item) => {
                const dateLabel = item.date ? format(new Date(item.date), "dd MMM yyyy") : "—";

                return (
                  <div
                    key={item.id}
                    className="flex items-center gap-3.5 p-3 rounded-lg border border-border bg-muted/10 hover:bg-muted/30 transition-all duration-150 justify-between"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="text-base">
                        {item.type === "project" ? "💼" : item.type === "invoice" ? "🧾" : item.type === "task" ? "📋" : "🌴"}
                      </span>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-foreground truncate">{item.title}</p>
                        <div className="flex items-center gap-2 mt-1">
                          <Badge variant="outline" className="text-xs px-1 py-0 uppercase">
                            {item.type}
                          </Badge>
                          <span className="text-xs text-muted-foreground font-semibold">
                            {item.extraInfo}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <p className={cn("text-xs font-bold", item.overdue ? "text-rose-600 dark:text-rose-400 font-black animate-pulse" : "text-foreground")}>
                        {dateLabel}
                      </p>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {item.overdue ? "Immediate Action Required" : "Upcoming deadline"}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Content Calendar Week Strip */}
      <Card className="bg-card">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <Flame className="h-4 w-4 text-orange-700 dark:text-orange-400 animate-pulse" /> Week's Social Content
            </CardTitle>
            <Button variant="ghost" size="sm" className="text-xs h-7 gap-1" onClick={() => navigate("/content")}>
              Calendar <ArrowRight className="h-3 w-3" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {allWeekPosts.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-muted-foreground bg-card/20 rounded-xl border border-dashed border-border">
              <Flame className="h-8 w-8 mb-2 opacity-30 text-orange-700 dark:text-orange-400" />
              <p className="text-sm font-medium">No scheduled content.</p>
            </div>
          ) : (
            <div className="grid grid-cols-7 gap-1">
              {weekDays.map((dayKey) => {
                const dayPosts = postsByDay[dayKey] ?? [];
                const isCurrentDay = dayKey === todayIST();
                const { weekday, dayOfMonth } = dayParts(dayKey);
                return (
                  <div
                    key={dayKey}
                    {...clickable(() => navigate("/content"))}
                    className={cn(
                      "flex flex-col items-center gap-1 p-1.5 rounded-lg border cursor-pointer transition-colors hover:border-primary/40",
                      isCurrentDay ? "bg-primary/5 border-primary/30" : "border-border bg-card/50"
                    )}
                  >
                    <p className={cn("text-xs font-semibold uppercase", isCurrentDay ? "text-primary font-black" : "text-muted-foreground")}>
                      {weekday}
                    </p>
                    <p className={cn("text-sm font-bold font-heading leading-none", isCurrentDay ? "text-primary" : "text-foreground")}>
                      {dayOfMonth}
                    </p>
                    {dayPosts.length > 0 ? (
                      <div className="flex flex-wrap gap-0.5 justify-center mt-1">
                        {dayPosts.slice(0, 3).map((p, i) => (
                          <div key={i} className={cn("h-1.5 w-1.5 rounded-full", PLATFORM_DOT[p.platform] ?? "bg-slate-400")} />
                        ))}
                      </div>
                    ) : (
                      <div className="h-1.5" />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
