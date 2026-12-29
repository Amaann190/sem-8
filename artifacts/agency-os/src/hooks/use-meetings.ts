import { useEffect, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJson } from "@/lib/api-fetch";
import { addDaysToDateString, todayIST } from "@/lib/ist";
import type { MeetingItem } from "@/components/meetings/meeting-helpers";
import type { MeetingSavePayload } from "@/components/meetings/meeting-form-dialog";

export const MEETINGS_KEY = ["meetings"] as const;

const POLL_MS = 60_000;
const RECENT_DAYS = 30;

/**
 * All meetings the user may see, by start time, read in two parts split at 30 days ago (IST). The recent part, with
 * everything still to come, is refreshed every 60 s. The older part is read each time the screen opens.
 * A save here or a signal from the notifications popover refreshes both.
 */
export function useMeetings() {
  const qc = useQueryClient();
  const from = addDaysToDateString(todayIST(), -RECENT_DAYS);
  const to = addDaysToDateString(from, -1);
  const recent = useQuery({
    queryKey: [...MEETINGS_KEY, "recent", from],
    queryFn: ({ signal }) => apiJson<MeetingItem[]>(`/api/meetings?from=${from}`, { signal }),
    refetchInterval: POLL_MS,
  });
  const history = useQuery({
    queryKey: [...MEETINGS_KEY, "history", to],
    queryFn: ({ signal }) => apiJson<MeetingItem[]>(`/api/meetings?to=${to}`, { signal }),
    staleTime: Infinity,
    // A meeting notification clicked on another page sends its signal before this screen listens for it.
    refetchOnMount: "always",
    // Not polled, except to mend a failed read: the screen promises that it retries by itself.
    refetchInterval: (query) => (query.state.status === "error" ? POLL_MS : false),
  });
  const data = useMemo(() => {
    if (!recent.data || !history.data) return undefined;
    // A meeting moved to a recent date can still be in the older part; the recent copy is the current one.
    const recentIds = new Set(recent.data.map((m) => m.id));
    return [...history.data.filter((m) => !recentIds.has(m.id)), ...recent.data];
  }, [recent.data, history.data]);
  useEffect(() => {
    const refresh = () => qc.invalidateQueries({ queryKey: MEETINGS_KEY });
    window.addEventListener("agency_meetings_updated", refresh);
    return () => window.removeEventListener("agency_meetings_updated", refresh);
  }, [qc]);
  return { data, isLoading: recent.isLoading || history.isLoading, isError: recent.isError || history.isError };
}

/** One meeting by id (deep link `?id=`); only runs when an id is given. */
export function useMeeting(id: string | null) {
  return useQuery({
    queryKey: ["meetings", "detail", id],
    queryFn: ({ signal }) => apiJson<MeetingItem>(`/api/meetings/${id}`, { signal }),
    enabled: !!id,
    retry: false,
  });
}

function notifyChanged() {
  window.dispatchEvent(new CustomEvent("agency_notifications_refresh"));
}

export function useSaveMeeting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, payload }: { id?: string; payload: MeetingSavePayload }) =>
      apiJson<MeetingItem>(id ? `/api/meetings/${id}` : "/api/meetings", { method: id ? "PUT" : "POST", body: payload }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MEETINGS_KEY });
      notifyChanged();
    },
  });
}

export function useDeleteMeeting() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiJson<void>(`/api/meetings/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MEETINGS_KEY });
      notifyChanged();
    },
  });
}

export function useMeetingStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) =>
      apiJson<MeetingItem>(`/api/meetings/${id}/status`, { method: "PATCH", body: { status } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: MEETINGS_KEY });
      notifyChanged();
    },
  });
}
