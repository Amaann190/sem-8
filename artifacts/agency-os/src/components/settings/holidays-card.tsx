import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useConfirm } from "@/components/common/confirm-dialog";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { ApiError, apiJson, errorMessage } from "@/lib/api-fetch";
import { todayIST } from "@/lib/ist";
import { formatDateOnly } from "@/lib/utils";

interface Holiday {
  id: string;
  name: string;
  /** YYYY-MM-DD */
  date: string;
  type: string;
  isPaid: boolean;
}

const TYPES = [
  { value: "FESTIVAL", label: "Festival" },
  { value: "NATIONAL", label: "National" },
  { value: "COMPANY", label: "Company" },
];
const typeLabel = (type: string) => TYPES.find((t) => t.value === type)?.label ?? type;

const HOLIDAYS_KEY = ["holidays"];
const EMPTY = { name: "", date: "", type: "FESTIVAL", isPaid: true };

/** Answer of adding or deleting: approved leave requests whose dates include that day. */
interface LeaveOnDay {
  approvedLeaveRequests?: number;
}

/** The server leaves leave balances alone when holidays change, so the person who changed one is told. */
function leaveNotice(h: Holiday, change: "added" | "deleted", res: LeaveOnDay | null): string | null {
  const n = res?.approvedLeaveRequests ?? 0;
  if (n === 0) return null;
  const requests = n === 1 ? "1 approved leave request includes" : `${n} approved leave requests include`;
  // The count includes unpaid leave and days off, where the balance is right as it is, so the advice is conditional.
  const wrongWhen = change === "added" ? "was charged" : "should now be charged";
  return `${h.name} was ${change}. ${requests} ${formatDateOnly(h.date)}. ` +
    `If the day ${wrongWhen} to a leave balance, that balance is not adjusted automatically. ` +
    "In that case, leave that has not started yet can be cancelled and applied for again.";
}

/**
 * The holiday list, for people who may manage attendance (the server says who); it shows nothing to anyone else,
 * or one line about how to get access with `explainNoAccess` (payroll managers, whose figures depend on the list).
 * Used on Settings > General and on the payroll page, because HR has no Settings module. Settings wraps it in its own form, so it renders no <form> and Enter adds a holiday instead of saving the settings.
 */
export function HolidaysCard({ explainNoAccess = false }: { explainNoAccess?: boolean }) {
  const { data: access } = useQuery({
    queryKey: ["holidays", "access"],
    queryFn: ({ signal }) => apiJson<{ canManage: boolean }>("/api/holidays/access", { signal }),
  });
  if (access?.canManage) return <HolidaysManager />;
  if (!access || !explainNoAccess) return null;
  return (
    <p className="text-sm text-muted-foreground" data-testid="holidays-no-access">
      You cannot change holidays with your current access. Ask a Super Admin to give you the Attendance module.
    </p>
  );
}

function HolidaysManager() {
  const qc = useQueryClient();
  const confirmAction = useConfirm();
  const thisYear = todayIST().slice(0, 4);
  const [year, setYear] = useState(thisYear);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<{ name?: string; date?: string }>({});
  const [notice, setNotice] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: [...HOLIDAYS_KEY, "list"],
    queryFn: ({ signal }) => apiJson<Holiday[]>("/api/holidays", { signal }),
  });
  const holidays = data ?? [];
  const years = [...new Set([thisYear, String(Number(thisYear) + 1), year, ...holidays.map((h) => h.date.slice(0, 4))])].sort();
  const shown = holidays.filter((h) => h.date.startsWith(year));

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: HOLIDAYS_KEY });
    void qc.invalidateQueries({ queryKey: ["payroll-summary"] });
  };

  const add = useMutation({
    mutationFn: (body: typeof EMPTY) => apiJson<Holiday & LeaveOnDay>("/api/holidays", { method: "POST", body }),
    onSuccess: (h) => {
      toast.success(`${h.name} added on ${formatDateOnly(h.date)}`);
      setNotice(leaveNotice(h, "added", h));
      setYear(h.date.slice(0, 4));
      setForm(EMPTY);
      refresh();
    },
    onError: (err: unknown) => {
      const message = errorMessage(err, "Could not add the holiday");
      if (err instanceof ApiError && err.field === "date") setErrors({ date: message });
      else toast.error(message);
    },
  });
  const remove = useMutation({
    mutationFn: (h: Holiday) => apiJson<LeaveOnDay | null>(`/api/holidays/${encodeURIComponent(h.id)}`, { method: "DELETE" }),
    onSuccess: (res, h) => {
      toast.success(`${h.name} deleted`);
      setNotice(leaveNotice(h, "deleted", res));
      refresh();
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Could not delete the holiday")),
  });

  const submit = () => {
    if (add.isPending) return;
    const name = form.name.trim();
    const found = {
      ...(name ? {} : { name: "Enter a name" }),
      ...(form.date ? {} : { date: "Choose a date" }),
    };
    setErrors(found);
    if (Object.keys(found).length === 0) add.mutate({ ...form, name });
  };

  const askDelete = async (h: Holiday) => {
    if (await confirmAction({
      title: `Delete ${h.name} (${formatDateOnly(h.date)})?`,
      description: "The day becomes a normal day again: on a working day, anyone without attendance or approved leave counts as absent. If someone has approved leave on this day, their leave balance is not adjusted. Finalized payroll months do not change.",
    })) remove.mutate(h);
  };

  return (
    <Card className="shadow-xs border border-border" data-testid="holidays-card">
      <CardHeader className="pb-4">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <CalendarDays className="h-4 w-4 text-primary" /> Holidays
        </CardTitle>
        <CardDescription className="text-xs">
          A holiday is not counted as an absent day for anyone. Add festivals whose date moves, such as Diwali or Holi, every year.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div
          className="space-y-3 rounded-lg border bg-muted/10 p-3"
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
              e.preventDefault();
              submit();
            }
          }}
        >
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-start">
            <div className="space-y-1.5">
              <Label htmlFor="holiday-name" className="text-xs font-medium">Name</Label>
              <Input
                id="holiday-name"
                value={form.name}
                maxLength={120}
                placeholder="Diwali"
                aria-invalid={!!errors.name}
                onChange={(e) => { setForm({ ...form, name: e.target.value }); setErrors({ ...errors, name: undefined }); }}
              />
              {errors.name && <p role="alert" className="text-xs text-destructive">{errors.name}</p>}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="holiday-date" className="text-xs font-medium">Date</Label>
              <Input
                id="holiday-date"
                type="date"
                value={form.date}
                aria-invalid={!!errors.date}
                onChange={(e) => { setForm({ ...form, date: e.target.value }); setErrors({ ...errors, date: undefined }); }}
              />
              {errors.date && <p role="alert" className="text-xs text-destructive">{errors.date}</p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Type</Label>
              <Select value={form.type} onValueChange={(type) => setForm({ ...form, type: type ?? "FESTIVAL" })}>
                <SelectTrigger aria-label="Holiday type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-1">
              <label className="flex items-center gap-2 text-xs font-medium">
                <Checkbox checked={form.isPaid} onCheckedChange={(v) => setForm({ ...form, isPaid: Boolean(v) })} />
                Paid holiday
              </label>
              <p className="text-xs text-muted-foreground">An unpaid holiday is treated like a weekly off. Neither kind is deducted from salary.</p>
            </div>
            <Button type="button" size="sm" className="gap-1.5" onClick={submit} disabled={add.isPending}>
              <Plus className="h-4 w-4" /> {add.isPending ? "Adding..." : "Add holiday"}
            </Button>
          </div>
        </div>

        {notice && (
          <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
            {notice}
          </p>
        )}

        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Holidays in {year}</h4>
            <Select value={year} onValueChange={(y) => { if (y) setYear(y); }}>
              <SelectTrigger aria-label="Holiday year" className="w-28"><SelectValue /></SelectTrigger>
              <SelectContent>
                {years.map((y) => <SelectItem key={y} value={y}>{y}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {error && !data ? (
            <LoadErrorState title="Could not load the holidays" error={error} onRetry={() => void refetch()} className="py-8" />
          ) : isLoading ? (
            <p className="text-sm text-muted-foreground">Loading holidays...</p>
          ) : shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">No holidays in {year} yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border">
              {shown.map((h) => (
                <li key={h.id} className="flex items-center justify-between gap-3 px-3 py-2">
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate">{h.name}</p>
                    <p className="text-xs text-muted-foreground">{formatDateOnly(h.date, "EEE, dd MMM yyyy")}</p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge variant="outline" className="text-xs">{typeLabel(h.type)}</Badge>
                    <Badge variant="outline" className="text-xs">{h.isPaid ? "Paid" : "Unpaid"}</Badge>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Delete ${h.name}`}
                      disabled={remove.isPending}
                      onClick={() => void askDelete(h)}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
