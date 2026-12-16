import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiJson } from "@/lib/api-fetch";
import type { MeetingItem } from "@/components/meetings/meeting-helpers";
import type { MeetingSavePayload } from "@/components/meetings/meeting-form-dialog";

export const MEETINGS_KEY = ["meetings"] as const;

/** All meetings the user may see; refreshed every 15 s and when the notifications popover signals a change. */
export function useMeetings() {
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: MEETINGS_KEY,
    queryFn: ({ signal }) => apiJson<MeetingItem[]>("/api/meetings", { signal }),
    refetchInterval: 15_000,
  });
  useEffect(() => {
    const refresh = () => qc.invalidateQueries({ queryKey: MEETINGS_KEY });
    window.addEventListener("agency_meetings_updated", refresh);
    return () => window.removeEventListener("agency_meetings_updated", refresh);
  }, [qc]);
  return query;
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
