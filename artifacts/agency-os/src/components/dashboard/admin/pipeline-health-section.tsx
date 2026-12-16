import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TrendingUp, ArrowRight, FolderOpen } from "lucide-react";
import { Tooltip, ResponsiveContainer, PieChart, Pie, Cell } from "recharts";
import { cn } from "@/lib/utils";
import { PIPELINE_STAGE_COLORS } from "../dashboard-components";
import type { AdminStats } from "../dashboard-types";
import { formatINR } from "@/lib/money";

export function PipelineAndHealthSection({ stats, navigate }: { stats: AdminStats; navigate: (path: string) => void }) {
  const healthData = [
    { name: "On Track", value: stats.projectHealth?.onTrack ?? 0, color: "#10b981" },
    { name: "At Risk", value: stats.projectHealth?.atRisk ?? 0, color: "#f59e0b" },
    { name: "Delayed", value: stats.projectHealth?.delayed ?? 0, color: "#ef4444" },
    { name: "Completed", value: stats.projectHealth?.completed ?? 0, color: "#94a3b8" },
  ].filter((d) => d.value > 0);

  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
      {/* Sales Pipeline */}
      <Card className="bg-card">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <CardTitle className="flex items-center gap-2 text-base">
              <TrendingUp className="h-4 w-4 text-primary" /> Sales Pipeline Value
            </CardTitle>
            <Button variant="ghost" size="sm" className="text-xs h-7 gap-1" onClick={() => navigate("/sales")}>
              Pipeline Desk <ArrowRight className="h-3 w-3" />
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {stats.leadPipeline?.stages?.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-8">No active leads in pipeline</p>
          ) : (
            <div className="space-y-3.5">
              {stats.leadPipeline?.stages?.map((stage) => {
                const maxCount = Math.max(...(stats.leadPipeline?.stages?.map((s) => s.count) ?? [1]));
                const pct = maxCount > 0 ? (stage.count / maxCount) * 100 : 0;
                return (
                  <div key={stage.stage} className="group">
                    <div className="flex items-center justify-between mb-1.5">
                      <div className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-primary/40 group-hover:bg-primary transition-colors" />
                        <span className="text-xs font-semibold text-foreground">{stage.label}</span>
                        <Badge variant="secondary" className="text-xs px-1.5 py-0 h-4">{stage.count} lead{stage.count !== 1 ? "s" : ""}</Badge>
                      </div>
                      {(stage.value ?? 0) > 0 && (
                        <span className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                          {formatINR(stage.value ?? 0, { decimals: 0 })}
                        </span>
                      )}
                    </div>
                    <div className="h-2 bg-muted rounded-full overflow-hidden">
                      <div
                        className={cn("h-full rounded-full transition-all duration-500", PIPELINE_STAGE_COLORS[stage.stage] ?? "bg-slate-400")}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              <p className="text-xs text-muted-foreground pt-1.5 border-t border-border/40">
                Total pipeline potential: <span className="font-bold text-foreground">{formatINR(stats.leadPipeline?.totalValue ?? 0, { decimals: 0 })}</span> across active leads
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Project Health Donut */}
      <Card className="bg-card">
        <CardHeader className="pb-3">
          <CardTitle className="text-base flex items-center gap-2">
            <FolderOpen className="h-4 w-4 text-primary" /> Active Project Health
          </CardTitle>
        </CardHeader>
        <CardContent>
          {healthData.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-56 text-muted-foreground">
              <FolderOpen className="h-10 w-10 mb-2 opacity-30 text-primary" />
              <p className="text-sm font-medium">No active projects</p>
              <p className="text-xs opacity-75 mt-0.5">Create a project to monitor delivery health</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-5 gap-4 items-center">
              <div className="md:col-span-3">
                <ResponsiveContainer width="100%" height={180}>
                  <PieChart>
                    <Pie
                      data={healthData}
                      cx="50%"
                      cy="50%"
                      innerRadius={50}
                      outerRadius={70}
                      paddingAngle={3}
                      dataKey="value"
                    >
                      {healthData.map((entry, index) => (
                        <Cell key={index} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip formatter={(v: number) => [v, "Projects"]} contentStyle={{ fontSize: 11, borderRadius: 8 }} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="md:col-span-2 space-y-2 text-xs">
                {healthData.map((item, i) => (
                  <div key={i} className="flex items-center justify-between p-2 rounded-lg bg-muted/30">
                    <div className="flex items-center gap-2">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: item.color }} />
                      <span className="font-medium text-muted-foreground">{item.name}</span>
                    </div>
                    <span className="font-bold text-foreground">{item.value} project{item.value !== 1 ? "s" : ""}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
