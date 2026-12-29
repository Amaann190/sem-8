import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { Check, ClipboardPen, Undo2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useConfirm, usePromptText } from "@/components/common/confirm-dialog";
import { useRefreshCorrections } from "@/components/attendance/correction-dialog";
import {
  askedText, dayText, previewText, resultText, type CorrectionPreview, type CorrectionResult, type DayValues,
} from "@/components/attendance/correction-text";
import { apiJson, errorMessage } from "@/lib/api-fetch";

export interface CorrectionRow {
  id: string;
  userId: string;
  userName: string | null;
  date: string;
  requestedCheckInAt: string | null;
  requestedCheckOutAt: string | null;
  requestedStatus: string | null;
  reason: string;
  requestedBy: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "WITHDRAWN";
  decidedByName: string | null;
  decisionNote: string | null;
  before: DayValues | null;
  current: DayValues | null;
  /** Pending requests only. */
  preview?: CorrectionPreview | null;
}

const STATUS: Record<CorrectionRow["status"], { label: string; className: string }> = {
  PENDING: { label: "Pending", className: "border-amber-200 text-amber-700 bg-amber-50 dark:bg-amber-950/20 dark:border-amber-900/50 dark:text-amber-400" },
  APPROVED: { label: "Approved", className: "border-emerald-200 text-emerald-700 bg-emerald-50 dark:bg-emerald-950/20 dark:border-emerald-900/50 dark:text-emerald-400" },
  REJECTED: { label: "Rejected", className: "border-rose-200 text-rose-700 bg-rose-50 dark:bg-rose-950/20 dark:border-rose-900/50 dark:text-rose-400" },
  WITHDRAWN: { label: "Withdrawn", className: "border-slate-200 text-slate-700 bg-slate-50 dark:bg-slate-950/20 dark:border-slate-800 dark:text-slate-300" },
};

/** Attendance corrections: one's own requests, or everybody's with approve and reject for attendance managers. */
export function CorrectionsPanel({ currentUserId, canDecide, linkedId = null }: {
  currentUserId?: string;
  canDecide: boolean;
  /** The correction a notification points at: its row is highlighted and scrolled to. */
  linkedId?: string | null;
}) {
  const promptText = usePromptText();
  const confirm = useConfirm();
  const refresh = useRefreshCorrections();
  const [choice, setChoice] = useState<string | null>(null);
  // The linked request may be decided or withdrawn already, so a link starts with every status.
  const status = choice ?? (canDecide && !linkedId ? "PENDING" : "ALL");
  const { data, isLoading, error, refetch } = useQuery<CorrectionRow[]>({
    queryKey: ["attendance-corrections", status],
    staleTime: 0, // others decide too, and a notice may be about a request that is only seconds old
    queryFn: ({ signal }) => apiJson<CorrectionRow[]>(`/api/attendance/corrections${status === "ALL" ? "" : `?status=${status}`}`, { signal }),
  });

  useEffect(() => {
    if (!linkedId) return;
    setChoice(null);
    void refetch();
  }, [linkedId, refetch]);
  const showRow = useCallback((row: HTMLTableRowElement | null) => row?.scrollIntoView?.({ block: "center" }), []);
  const linkedRow = (id: string) =>
    id === linkedId ? { ref: showRow, "aria-current": true, className: "bg-primary/10 ring-2 ring-inset ring-primary" } : {};

  const decide = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: "approve" | "reject"; note: string }) =>
      apiJson<CorrectionResult>(`/api/attendance/corrections/${encodeURIComponent(id)}/${decision}`, { method: "POST", body: note.trim() ? { note: note.trim() } : {} }),
    onSuccess: (result, v) => {
      toast.success(v.decision === "approve" ? resultText("Correction approved.", result) : "Correction rejected");
    },
    onError: (err) => toast.error(errorMessage(err, "Could not update the request")),
    onSettled: refresh, // also after a refusal: somebody else may have decided already
  });

  const withdraw = useMutation({
    mutationFn: (id: string) => apiJson(`/api/attendance/corrections/${encodeURIComponent(id)}/withdraw`, { method: "POST" }),
    onSuccess: () => toast.success("Correction request withdrawn"),
    onError: (err) => toast.error(errorMessage(err, "Could not withdraw the request")),
    onSettled: refresh,
  });
  const [checking, setChecking] = useState(false);
  const busy = checking || decide.isPending || withdraw.isPending;

  const askWithdraw = async (row: CorrectionRow) => {
    if (await confirm({
      title: `Withdraw your correction request for ${row.date}?`,
      description: "Your attendance stays as it is. You can ask again for the same day.",
      confirmLabel: "Withdraw",
      cancelLabel: "Keep request",
    })) withdraw.mutate(row.id);
  };

  /** The request as it is now, so the question names what approving does now. Null when it cannot be approved any more. */
  const loadCurrent = async (row: CorrectionRow): Promise<CorrectionRow | null> => {
    setChecking(true);
    try {
      const { data: rows, error: failed } = await refetch();
      if (failed) {
        toast.error(errorMessage(failed, "Could not load the request"));
        return null;
      }
      const now = rows?.find((r) => r.id === row.id);
      if (now?.status !== "PENDING") {
        toast.info("This request is no longer waiting for a decision.");
        return null;
      }
      if (now.preview?.blocked) {
        toast.error(now.preview.blocked);
        return null;
      }
      return now;
    } finally {
      setChecking(false);
    }
  };

  const ask = async (listed: CorrectionRow, decision: "approve" | "reject") => {
    const approve = decision === "approve";
    const row = approve ? await loadCurrent(listed) : listed;
    if (!row) return;
    const { preview } = row;
    const note = await promptText({
      title: `${approve ? "Approve" : "Reject"} the correction for ${row.userName ?? "this employee"} on ${row.date}?`,
      description: approve
        ? preview?.after ? previewText({ ...preview, after: preview.after }) : `The day changes to: ${askedText(row)}.`
        : "The day stays as it is. The employee sees your note.",
      inputLabel: approve ? "Note (optional)" : "Note",
      required: !approve,
      destructive: !approve,
      confirmLabel: approve ? "Approve" : "Reject",
    });
    if (note !== null) decide.mutate({ id: row.id, decision, note });
  };

  const rows = data ?? [];
  const showActions = canDecide || rows.some((r) => r.status === "PENDING" && r.userId === currentUserId);
  return (
    <Card className="shadow-sm border border-border" data-testid="corrections-panel">
      <CardHeader className="pb-3 flex flex-row items-center justify-between flex-wrap gap-2">
        <div>
          <CardTitle className="text-base font-semibold flex items-center gap-2">
            <ClipboardPen className="h-4 w-4 text-primary" /> {canDecide ? "Attendance Corrections" : "My Corrections"}
          </CardTitle>
          <p className="text-xs text-muted-foreground mt-0.5">
            {canDecide ? "Requests to fix a wrong day, and the days managers corrected." : "Your requests to fix a wrong day, and the days a manager corrected for you."}
          </p>
        </div>
        <Select value={status} onValueChange={(v) => setChoice(v ?? "ALL")}>
          <SelectTrigger aria-label="Correction status" className="h-8 text-xs w-36 bg-background"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All statuses</SelectItem>
            <SelectItem value="PENDING">Pending</SelectItem>
            <SelectItem value="APPROVED">Approved</SelectItem>
            <SelectItem value="REJECTED">Rejected</SelectItem>
            <SelectItem value="WITHDRAWN">Withdrawn</SelectItem>
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>
        ) : error ? (
          <p className="text-sm text-destructive py-4 text-center">{errorMessage(error, "Could not load the corrections")}</p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center">No corrections for this filter.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Date</TableHead>
                {canDecide && <TableHead>Employee</TableHead>}
                <TableHead>Recorded</TableHead>
                <TableHead>Correction</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Status</TableHead>
                {showActions && <TableHead className="text-right">Actions</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const own = r.userId === currentUserId;
                const st = STATUS[r.status];
                return (
                  <TableRow key={r.id} {...linkedRow(r.id)}>
                    <TableCell className="whitespace-nowrap font-medium">{format(new Date(`${r.date}T00:00:00`), "MMM dd, yyyy")}</TableCell>
                    {canDecide && <TableCell className="font-semibold">{r.userName ?? "Unknown"}{own && <span className="ml-1 text-xs text-muted-foreground">(you)</span>}</TableCell>}
                    <TableCell className="text-xs text-muted-foreground">{dayText(r.status === "APPROVED" ? r.before : r.current)}</TableCell>
                    <TableCell className="text-xs">{askedText(r)}</TableCell>
                    <TableCell className="text-xs max-w-56 whitespace-normal break-words">{r.reason}</TableCell>
                    <TableCell>
                      <Badge variant="outline" className={`font-semibold ${st.className}`}>{st.label}</Badge>
                      {r.decidedByName && <p className="text-xs text-muted-foreground mt-1">by {r.decidedByName}{r.requestedBy !== r.userId ? " (direct)" : ""}</p>}
                      {r.decisionNote && <p className="text-xs text-muted-foreground mt-1 max-w-48 whitespace-normal break-words">{r.decisionNote}</p>}
                    </TableCell>
                    {showActions && (
                      <TableCell className="text-right whitespace-nowrap">
                        {r.status !== "PENDING" ? null : own ? (
                          <div className="flex items-center justify-end gap-2">
                            {canDecide && <span className="text-xs text-muted-foreground">Needs another manager</span>}
                            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={busy} onClick={() => void askWithdraw(r)}>
                              <Undo2 className="h-3.5 w-3.5" /> Withdraw
                            </Button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end gap-1.5">
                            {r.preview?.blocked ? (
                              <p className="max-w-56 whitespace-normal break-words text-left text-xs text-muted-foreground">Cannot be approved now. {r.preview.blocked}</p>
                            ) : (
                              <Button size="sm" variant="outline" className="h-7 gap-1 text-xs border-emerald-300 text-emerald-700 hover:bg-emerald-50" disabled={busy} onClick={() => void ask(r, "approve")}>
                                <Check className="h-3.5 w-3.5" /> Approve
                              </Button>
                            )}
                            <Button size="sm" variant="outline" className="h-7 gap-1 text-xs border-rose-300 text-rose-700 hover:bg-rose-50" disabled={busy} onClick={() => void ask(r, "reject")}>
                              <X className="h-3.5 w-3.5" /> Reject
                            </Button>
                          </div>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
