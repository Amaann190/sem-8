import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListAttendanceQueryKey, getGetTodayAttendanceQueryKey, getListLeaveRequestsQueryKey } from "@workspace/api-client-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { resultText, type CorrectionResult } from "@/components/attendance/correction-text";
import { ApiError, apiJson, errorMessage } from "@/lib/api-fetch";
import { todayIST } from "@/lib/ist";

/** What the dialog corrects: a day of one's own (a request), or somebody else's day (done at once by a manager). */
export interface CorrectionTarget {
  mode: "request" | "direct";
  date?: string;
  userId?: string;
  userName?: string | null;
}

/** Corrections change attendance, and may give a leave day back: refresh every list that shows either. */
export function useRefreshCorrections() {
  const qc = useQueryClient();
  return () => {
    for (const queryKey of [
      getListAttendanceQueryKey(), getGetTodayAttendanceQueryKey(), getListLeaveRequestsQueryKey(),
      ["attendance-corrections"], ["attendance-overtime"], ["leave-balance"], ["payroll-summary"],
    ]) void qc.invalidateQueries({ queryKey });
  };
}

const BY_TIME = "BY_TIME";
const STATUS_ITEMS = [
  [BY_TIME, "From the check-in time"],
  ["PRESENT", "Present"],
  ["HALF_DAY", "Half day"],
  ["ABSENT", "Absent"],
] as const;

export function CorrectionDialog({
  target,
  employees = [],
  employeesFailed = false,
  onClose,
}: {
  /** `null` keeps the dialog closed. */
  target: CorrectionTarget | null;
  /** Whom a manager can pick when no employee is given. */
  employees?: Array<{ id: string; name: string }>;
  /** The list of employees could not be loaded. */
  employeesFailed?: boolean;
  onClose: () => void;
}) {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const close = () => { setDirty(false); onClose(); };
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open && !saving) close(); }} unsavedChanges={dirty && !saving}>
      <DialogContent data-testid="correction-dialog">
        <DialogHeader>
          <DialogTitle>
            {target?.mode === "direct" ? `Correct a day${target.userName ? ` for ${target.userName}` : ""}` : "Ask for a correction"}
          </DialogTitle>
          <DialogDescription>
            {target?.mode === "direct"
              ? "The day changes at once and the employee is told. The reason is kept with the correction."
              : "A manager checks your request. Your attendance changes when it is approved."}
          </DialogDescription>
        </DialogHeader>
        {target && (
          <CorrectionForm
            key={`${target.mode}|${target.userId ?? ""}|${target.date ?? ""}`}
            target={target}
            employees={employees}
            employeesFailed={employeesFailed}
            onDirtyChange={setDirty}
            saving={saving}
            onSavingChange={setSaving}
            onClose={close}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CorrectionForm({
  target,
  employees,
  employeesFailed,
  onDirtyChange,
  saving,
  onSavingChange,
  onClose,
}: {
  target: CorrectionTarget;
  employees: Array<{ id: string; name: string }>;
  employeesFailed: boolean;
  onDirtyChange: (dirty: boolean) => void;
  saving: boolean;
  onSavingChange: (saving: boolean) => void;
  onClose: () => void;
}) {
  const refresh = useRefreshCorrections();
  const direct = target.mode === "direct";
  const [form, setForm] = useState({
    userId: target.userId ?? "", date: target.date ?? "", checkIn: "", checkOut: "", checkOutNextDay: false, status: BY_TIME as string, reason: "",
  });
  const [problem, setProblem] = useState<string | null>(null);
  const absent = form.status === "ABSENT";

  const set = (patch: Partial<typeof form>) => {
    setForm((f) => ({ ...f, ...patch }));
    setProblem(null);
    onDirtyChange(true);
  };

  // Once this form is gone the dialog may show another day: a late answer must then leave it alone.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      onDirtyChange(false);
      onSavingChange(false);
    };
    // Both callbacks are state setters of the dialog, which never change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const save = async () => {
    if (saving) return;
    const hasTimes = !absent && !!(form.checkIn || form.checkOut);
    const missing =
      direct && !form.userId ? "Choose an employee"
      : !form.date ? "Choose the day"
      : !hasTimes && form.status === BY_TIME ? "Give a check-in time, a check-out time or a status"
      : !form.reason.trim() ? "Please give a reason"
      : null;
    if (missing) return setProblem(missing);
    onSavingChange(true);
    try {
      const result = await apiJson<CorrectionResult>(
        direct ? "/api/attendance/corrections/direct" : "/api/attendance/corrections",
        {
          method: "POST",
          body: {
            ...(direct ? { userId: form.userId } : {}),
            date: form.date,
            reason: form.reason.trim(),
            ...(form.status !== BY_TIME ? { status: form.status } : {}),
            ...(!absent && form.checkIn ? { checkIn: form.checkIn } : {}),
            ...(!absent && form.checkOut ? { checkOut: form.checkOut, checkOutNextDay: form.checkOutNextDay } : {}),
          },
        },
      );
      toast.success(direct ? resultText("Day corrected.", result) : "Correction request sent");
      refresh();
      if (mounted.current) onClose();
    } catch (err) {
      const message = errorMessage(err, "Could not save the correction");
      if (!mounted.current) {
        toast.error([target.userName, form.date, message].filter(Boolean).join(": "));
        return;
      }
      if (err instanceof ApiError && err.status < 500) setProblem(message);
      else toast.error(message);
      onSavingChange(false);
    }
  };

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {direct && !target.userId && (
        <div className="space-y-1.5">
          <Label>Employee</Label>
          <Select value={form.userId} onValueChange={(v) => set({ userId: v ?? "" })}>
            <SelectTrigger aria-label="Employee"><SelectValue placeholder="Choose an employee" /></SelectTrigger>
            <SelectContent>
              {employees.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
            </SelectContent>
          </Select>
          {employeesFailed
            ? <p role="alert" className="text-xs text-destructive">Could not load the list of employees. Close this window, reload the page and try again.</p>
            : employees.length === 0 && <p className="text-xs text-muted-foreground">There is nobody to choose yet.</p>}
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="correction-date">Day</Label>
          <Input id="correction-date" type="date" max={todayIST()} value={form.date} onChange={(e) => set({ date: e.target.value })} />
        </div>
        <div className="space-y-1.5">
          <Label>Status</Label>
          <Select value={form.status} onValueChange={(v) => set({ status: v ?? BY_TIME })}>
            <SelectTrigger aria-label="Status"><SelectValue /></SelectTrigger>
            <SelectContent>
              {STATUS_ITEMS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      {!absent && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="correction-in">Check-in time</Label>
              <Input id="correction-in" type="time" value={form.checkIn} onChange={(e) => set({ checkIn: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="correction-out">Check-out time</Label>
              <Input id="correction-out" type="time" value={form.checkOut} onChange={(e) => set({ checkOut: e.target.value })} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Times are India time, 24 hours. Leave a time empty to keep what is recorded. Times after the working day count as overtime and are reviewed separately.</p>
          <p className="text-xs text-muted-foreground">If the day is approved leave and is corrected to a worked day, that leave day is cancelled.</p>
          {form.checkOut && (
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={form.checkOutNextDay} onCheckedChange={(v) => set({ checkOutNextDay: Boolean(v) })} />
              The shift ended after midnight, on the next day
            </label>
          )}
        </>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="correction-reason">Reason</Label>
        <Textarea id="correction-reason" rows={3} maxLength={500} value={form.reason} onChange={(e) => set({ reason: e.target.value })} placeholder="For example: I was at a client shoot and could not check in" />
      </div>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
        <Button type="submit" disabled={saving}>{saving ? "Saving..." : direct ? "Correct day" : "Send request"}</Button>
      </DialogFooter>
    </form>
  );
}
