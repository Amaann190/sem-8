import { Award, Building, CheckCircle2, Clock, Target } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { sumHours } from "../report-period";
import type { ProjectEntry, ReportFormData } from "../report-types";

export function ReportHoursSummary({ projects }: { projects: ProjectEntry[] }) {
  const totalHours = sumHours(projects.map((p) => p.hoursSpent));
  const completedCount = projects.filter((p) => p.status === "Completed" || Number(p.completionPercentage) === 100).length;

  return (
    <Card className="border-border bg-card shadow-xs w-full">
      <CardHeader className="pb-3 border-b border-border/50">
        <CardTitle className="text-base font-bold flex items-center gap-2">
          <Clock className="h-4 w-4 text-primary" /> Attendance & Hours Summary
        </CardTitle>
        <CardDescription className="text-xs">Summary of hours logged across all projects for this period window.</CardDescription>
      </CardHeader>
      <CardContent className="p-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="p-4 rounded-xl bg-muted/30 border border-border/60 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground font-medium">Logged Work Hours</p>
              <p className="text-2xl font-black text-primary mt-1">{totalHours} hrs</p>
            </div>
            <Clock className="h-8 w-8 text-primary/30" />
          </div>

          <div className="p-4 rounded-xl bg-muted/30 border border-border/60 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground font-medium">Total Projects Logged</p>
              <p className="text-2xl font-black text-foreground mt-1">{projects.length}</p>
            </div>
            <Building className="h-8 w-8 text-foreground/30" />
          </div>

          <div className="p-4 rounded-xl bg-muted/30 border border-border/60 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground font-medium">Completed Deliverables</p>
              <p className="text-2xl font-black text-emerald-700 dark:text-emerald-400 mt-1">{completedCount}</p>
            </div>
            <CheckCircle2 className="h-8 w-8 text-emerald-500/30" />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function ReportNarrativeCards({
  form,
  disabled,
  onField,
}: {
  form: ReportFormData;
  disabled: boolean;
  onField: <K extends keyof ReportFormData>(key: K, value: ReportFormData[K]) => void;
}) {
  return (
    <>
      <Card className="border-border bg-card shadow-xs w-full">
        <CardHeader className="pb-3 border-b border-border/50">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Award className="h-4 w-4 text-primary" /> Self Assessment & Key Achievements
          </CardTitle>
          <CardDescription className="text-xs">Reflect on performance, highlights, milestones reached, or key achievements.</CardDescription>
        </CardHeader>
        <CardContent className="p-6">
          <Textarea aria-label="Self assessment"
            disabled={disabled}
            value={form.selfAssessment}
            onChange={(e) => onField("selfAssessment", e.target.value)}
            placeholder="Describe key challenges overcome, skills demonstrated, major achievements, or personal reflections..."
            className="text-sm min-h-[120px] w-full leading-relaxed"
          />
        </CardContent>
      </Card>

      <Card className="border-border bg-card shadow-xs w-full">
        <CardHeader className="pb-3 border-b border-border/50">
          <CardTitle className="text-base font-bold flex items-center gap-2">
            <Target className="h-4 w-4 text-primary" /> Overall Summary & Future Goals
          </CardTitle>
          <CardDescription className="text-xs">Outline general performance summary and key objectives for the upcoming month.</CardDescription>
        </CardHeader>
        <CardContent className="p-6">
          <Textarea aria-label="Summary and next-month objectives"
            disabled={disabled}
            value={form.summary}
            onChange={(e) => onField("summary", e.target.value)}
            placeholder="Summary of work performance and goals/targets for the next reporting period..."
            className="text-sm min-h-[120px] w-full leading-relaxed"
          />
        </CardContent>
      </Card>
    </>
  );
}
