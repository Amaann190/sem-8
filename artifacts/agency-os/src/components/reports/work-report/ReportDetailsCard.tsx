import { FileText } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { REPORT_PERIODS } from "../report-period";
import type { ReportFormData } from "../report-types";

export function ReportDetailsCard({
  form,
  disabled,
  onField,
  onPeriodChange,
}: {
  form: ReportFormData;
  disabled: boolean;
  onField: <K extends keyof ReportFormData>(key: K, value: ReportFormData[K]) => void;
  onPeriodChange: (period: string) => void;
}) {
  return (
    <Card className="border-border bg-card shadow-xs w-full">
      <CardHeader className="pb-3 border-b border-border/50">
        <CardTitle className="text-base font-bold flex items-center gap-2">
          <FileText className="h-4 w-4 text-primary" /> Report Details
        </CardTitle>
        <CardDescription className="text-xs">Basic information regarding employee assignment and reporting timeframe.</CardDescription>
      </CardHeader>
      <CardContent className="p-6">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="space-y-2">
            <Label className="text-xs font-semibold">Report Title</Label>
            <Input aria-label="Report Title" disabled={disabled} value={form.title} onChange={(e) => onField("title", e.target.value)} className="h-10 text-sm w-full" />
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-semibold">Reporting Period</Label>
            <Select disabled={disabled} value={form.period} onValueChange={onPeriodChange}>
              <SelectTrigger aria-label="Reporting Period" className="h-10 text-sm w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {REPORT_PERIODS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-semibold">Clients Handled</Label>
            <Input aria-label="Clients Handled"
              disabled={disabled}
              placeholder="e.g. Acme Corp, Tech Solutions"
              value={form.clientHandled}
              onChange={(e) => onField("clientHandled", e.target.value)}
              className="h-10 text-sm w-full"
            />
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-semibold">Start Date</Label>
            <Input aria-label="Start Date" type="date" disabled={disabled} value={form.startDate} onChange={(e) => onField("startDate", e.target.value)} className="h-10 text-sm w-full" />
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-semibold">End Date</Label>
            <Input aria-label="End Date" type="date" disabled={disabled} value={form.endDate} onChange={(e) => onField("endDate", e.target.value)} className="h-10 text-sm w-full" />
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-semibold">Employee Designation</Label>
            <Input aria-label="Employee Designation"
              disabled={disabled}
              value={form.employeeDesignation}
              onChange={(e) => onField("employeeDesignation", e.target.value)}
              className="h-10 text-sm w-full"
            />
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
