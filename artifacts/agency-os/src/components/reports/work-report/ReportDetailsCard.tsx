import { FileText } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Field } from "@/components/ui/field";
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
          <Field label="Report Title" className="space-y-2" labelClassName="text-xs font-semibold">
            <Input disabled={disabled} value={form.title} onChange={(e) => onField("title", e.target.value)} className="h-10 text-sm w-full" />
          </Field>

          <Field label="Reporting Period" className="space-y-2" labelClassName="text-xs font-semibold">
            <Select disabled={disabled} value={form.period} onValueChange={onPeriodChange}>
              <SelectTrigger className="h-10 text-sm w-full">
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
          </Field>

          <Field label="Clients Handled" className="space-y-2" labelClassName="text-xs font-semibold">
            <Input
              disabled={disabled}
              placeholder="e.g. Acme Corp, Tech Solutions"
              value={form.clientHandled}
              onChange={(e) => onField("clientHandled", e.target.value)}
              className="h-10 text-sm w-full"
            />
          </Field>

          <Field label="Start Date" className="space-y-2" labelClassName="text-xs font-semibold">
            <Input type="date" disabled={disabled} value={form.startDate} onChange={(e) => onField("startDate", e.target.value)} className="h-10 text-sm w-full" />
          </Field>

          <Field label="End Date" className="space-y-2" labelClassName="text-xs font-semibold">
            <Input type="date" disabled={disabled} value={form.endDate} onChange={(e) => onField("endDate", e.target.value)} className="h-10 text-sm w-full" />
          </Field>

          <Field label="Employee Designation" className="space-y-2" labelClassName="text-xs font-semibold">
            <Input
              disabled={disabled}
              value={form.employeeDesignation}
              onChange={(e) => onField("employeeDesignation", e.target.value)}
              className="h-10 text-sm w-full"
            />
          </Field>
        </div>
      </CardContent>
    </Card>
  );
}
