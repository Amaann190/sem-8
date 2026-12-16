import { format } from "date-fns";
import { ArrowRight, FolderOpen } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { MyProject } from "../dashboard-types";
import { PRIORITY_COLOR } from "./priority-colors";

export function ProjectsCard({ projects, navigate }: { projects: MyProject[]; navigate: (path: string) => void }) {
  if (projects.length === 0) return null;
  return (
    <Card className="bg-card">
      <CardHeader className="pb-3 flex flex-row items-center justify-between">
        <CardTitle className="text-base flex items-center gap-2">
          <FolderOpen className="h-4 w-4 text-primary" /> My Active Projects
        </CardTitle>
        <Button variant="ghost" size="sm" className="text-xs h-7 gap-1" onClick={() => navigate("/employee/projects")}>
          All Projects <ArrowRight className="h-3 w-3" />
        </Button>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {projects.slice(0, 6).map((project) => {
            const pct = project.completion ?? 0;
            return (
              <div key={project.id} className="p-3.5 rounded-lg border border-border bg-muted/10 hover:bg-muted/20 transition-all space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-foreground truncate">{project.name}</p>
                    <div className="flex items-center gap-2 mt-1">
                      {project.priority && (
                        <Badge variant="outline" className={cn("text-xs px-1.5 py-0 uppercase", PRIORITY_COLOR[project.priority] ?? "")}>
                          {project.priority}
                        </Badge>
                      )}
                      <span className="text-xs text-muted-foreground">
                        {project.dueDate ? `Due ${format(new Date(project.dueDate), "dd MMM yyyy")}` : "No due date"}
                      </span>
                    </div>
                  </div>
                  <Badge className={cn("text-xs uppercase shrink-0", project.status === "COMPLETED" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-primary/10 text-primary")}>
                    {project.status?.replace(/_/g, " ")}
                  </Badge>
                </div>
                <div className="space-y-1">
                  <div className="flex justify-between text-xs">
                    <span className="text-muted-foreground">Progress</span>
                    <span className="font-bold">{pct}%</span>
                  </div>
                  <Progress value={pct} className="h-1.5" />
                </div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
