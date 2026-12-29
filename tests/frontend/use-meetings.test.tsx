// @vitest-environment jsdom
// The hook behind the Meetings screen: "pin:" what the screen gets, "new:" how it is read (two date windows, one polled).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useDeleteMeeting, useMeetings, useMeetingStatus, useSaveMeeting } from "../../artifacts/agency-os/src/hooks/use-meetings";
import { toISTDateString } from "../../artifacts/agency-os/src/lib/ist";
import type { MeetingSavePayload } from "../../artifacts/agency-os/src/components/meetings/meeting-form-dialog";

type Stored = { id: string; title: string; status: string; startTime: string };
const MINUTE = 60_000;
const NOW = "2041-06-15T12:00:00+05:30"; // the recent window starts on 2041-05-16

let store: Stored[];
let reads: string[];
/** Answers for a list read, for tests that need a failing server; undefined answers from the store. */
let failRead: (url: string) => boolean;

const meeting = (id: string, start: string): Stored => ({ id, title: `Meeting ${id}`, status: "SCHEDULED", startTime: new Date(start).toISOString() });
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });

/** A small stand-in for the API: IST days, both ends included, by start time. */
function server(input: string, init?: RequestInit): Response {
  const url = new URL(input, "http://localhost");
  const method = init?.method ?? "GET";
  const id = url.pathname.split("/")[3];
  if (method === "GET") {
    reads.push(`${url.pathname}${url.search}`);
    if (failRead(url.search)) return json({ error: { message: "Down" } }, 500);
    const from = url.searchParams.get("from") ?? "";
    const to = url.searchParams.get("to") ?? "9999-12-31";
    return json(store
      .filter((m) => toISTDateString(m.startTime) >= from && toISTDateString(m.startTime) <= to)
      .sort((a, b) => a.startTime.localeCompare(b.startTime)));
  }
  const body = typeof init?.body === "string" ? JSON.parse(init.body) as Partial<Stored> : {};
  if (method === "DELETE") store = store.filter((m) => m.id !== id);
  else if (method === "POST") store = [...store, { ...meeting("made", NOW), ...body }];
  else store = store.map((m) => (m.id === id ? { ...m, ...body } : m));
  return json({ id: id ?? "made" });
}

const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } });

/** Opens the screen; pass the same client again to come back to it from another page. */
async function open(client = newClient()) {
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const hook = renderHook(
    () => ({ list: useMeetings(), save: useSaveMeeting(), remove: useDeleteMeeting(), status: useMeetingStatus() }),
    { wrapper },
  );
  const first = hook.result.current.list;
  await wait(50);
  return { ...hook, first, list: () => hook.result.current.list, ids: () => hook.result.current.list.data?.map((m) => m.id) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  reads = [];
  failRead = () => false;
  store = [
    meeting("future", "2041-07-01T10:00:00+05:30"),
    meeting("windowStart", "2041-05-16T00:00:00+05:30"),
    meeting("windowBefore", "2041-05-15T23:59:00+05:30"),
    meeting("old", "2040-01-01T10:00:00+05:30"),
    meeting("today", "2041-06-15T15:00:00+05:30"),
  ];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => server(String(url), init)));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const ALL = ["old", "windowBefore", "windowStart", "today", "future"];

describe("useMeetings", () => {
  it("pin: loads, then gives every meeting once, old and coming, by start time", async () => {
    const page = await open();
    expect(page.first).toMatchObject({ isLoading: true, isError: false });
    expect(page.first.data).toBeUndefined();
    expect(page.list()).toMatchObject({ isLoading: false, isError: false });
    expect(page.ids()).toEqual(ALL);
  });

  it("pin: a meeting that someone else adds or changes shows within a minute", async () => {
    const page = await open();
    store = store.map((m) => (m.id === "today" ? { ...m, title: "Moved room" } : m)).concat(meeting("added", "2041-06-20T10:00:00+05:30"));
    await wait(MINUTE + 50);
    expect(page.ids()).toEqual(["old", "windowBefore", "windowStart", "today", "added", "future"]);
    expect(page.list().data?.find((m) => m.id === "today")?.title).toBe("Moved room");
  });

  it("pin: saving, deleting and changing the status refresh old and recent meetings at once", async () => {
    const page = await open();
    const payload = { title: "Renamed" } as MeetingSavePayload;
    await act(async () => { await page.result.current.save.mutateAsync({ id: "old", payload }); });
    await wait(50);
    expect(page.list().data?.find((m) => m.id === "old")?.title).toBe("Renamed");
    await act(async () => { await page.result.current.save.mutateAsync({ payload }); });
    await act(async () => { await page.result.current.status.mutateAsync({ id: "windowBefore", status: "COMPLETED" }); });
    await act(async () => { await page.result.current.remove.mutateAsync("today"); });
    await wait(50);
    expect(page.ids()).toEqual(["old", "windowBefore", "windowStart", "made", "future"]);
    expect(page.list().data?.find((m) => m.id === "windowBefore")?.status).toBe("COMPLETED");
  });

  it("pin: a meeting notification refreshes old and recent meetings", async () => {
    const page = await open();
    store = store.filter((m) => m.id !== "old" && m.id !== "future");
    act(() => { window.dispatchEvent(new CustomEvent("agency_meetings_updated")); });
    await wait(50);
    expect(page.ids()).toEqual(["windowBefore", "windowStart", "today"]);
  });

  it("pin: a meeting notification opened from another page shows the current details of an old meeting", async () => {
    const client = newClient();
    const before = await open(client);
    before.unmount();
    store = store.map((m) => (m.id === "old" ? { ...m, title: "Renamed elsewhere" } : m));
    await wait(2 * MINUTE);
    // The popover sends the event right after the page change, before the Meetings screen listens for it.
    act(() => { window.dispatchEvent(new CustomEvent("agency_meetings_updated")); });
    const after = await open(client);
    expect(after.ids()).toEqual(ALL);
    expect(after.list().data?.find((m) => m.id === "old")?.title).toBe("Renamed elsewhere");
  });

  it("pin: a failed load is an error without a list, and mends itself within a minute", async () => {
    failRead = () => true;
    const page = await open();
    expect(page.list()).toMatchObject({ isLoading: false, isError: true });
    expect(page.list().data).toBeUndefined();
    failRead = () => false;
    await wait(MINUTE + 50);
    expect(page.list()).toMatchObject({ isLoading: false, isError: false });
    expect(page.ids()).toEqual(ALL);
  });

  it("pin: a failed refresh is an error that keeps the list", async () => {
    const page = await open();
    failRead = () => true;
    await wait(MINUTE + 50);
    expect(page.list().isError).toBe(true);
    expect(page.ids()).toEqual(ALL);
  });
});

describe("how useMeetings reads", () => {
  const RECENT = "/api/meetings?from=2041-05-16";
  const HISTORY = "/api/meetings?to=2041-05-15";

  it("new: reads two windows that meet 30 days ago, and polls only the recent one", async () => {
    const page = await open();
    expect([...reads].sort()).toEqual([RECENT, HISTORY]);
    reads = [];
    await wait(3 * MINUTE + 50);
    expect(reads).toEqual([RECENT, RECENT, RECENT]);
    expect(page.ids()).toEqual(ALL);
  });

  it("new: coming back to the screen reads both windows again, once each, and still polls only the recent one", async () => {
    const client = newClient();
    const before = await open(client);
    before.unmount();
    await wait(2 * MINUTE);
    reads = [];
    const after = await open(client);
    expect(after.first.data?.map((m) => m.id)).toEqual(ALL); // the list shows at once while it is read again
    expect([...reads].sort()).toEqual([RECENT, HISTORY]);
    reads = [];
    await wait(2 * MINUTE + 50);
    expect(reads).toEqual([RECENT, RECENT]);
  });

  it("new: a save reads both windows again, once each", async () => {
    const page = await open();
    reads = [];
    await act(async () => { await page.result.current.save.mutateAsync({ id: "old", payload: { title: "Renamed" } as MeetingSavePayload }); });
    await wait(50);
    expect([...reads].sort()).toEqual([RECENT, HISTORY]);
  });

  it("new: an old meeting that someone moves to a coming day shows once, on its new day", async () => {
    const page = await open();
    store = store.map((m) => (m.id === "old" ? { ...m, startTime: "2041-06-20T04:30:00.000Z" } : m));
    await wait(MINUTE + 50);
    expect(page.ids()).toEqual(["windowBefore", "windowStart", "today", "old", "future"]);
    expect(page.list().data?.find((m) => m.id === "old")?.startTime).toBe("2041-06-20T04:30:00.000Z");
  });

  it.each([["recent", "?from="], ["older", "?to="]])("new: when only the %s part fails there is an error, no half list, and it mends itself", async (_part, search) => {
    failRead = (url) => url.startsWith(search);
    const page = await open();
    expect(page.list()).toMatchObject({ isLoading: false, isError: true });
    expect(page.list().data).toBeUndefined();
    failRead = () => false;
    await wait(MINUTE + 50);
    expect(page.list().isError).toBe(false);
    expect(page.ids()).toEqual(ALL);
    reads = [];
    await wait(2 * MINUTE + 50);
    expect(reads).toEqual([RECENT, RECENT]);
  });

  it("new: after midnight in India both windows move by a day and are read again", async () => {
    vi.setSystemTime(new Date("2041-06-15T23:59:30+05:30"));
    const page = await open();
    expect([...reads].sort()).toEqual([RECENT, HISTORY]);
    reads = [];
    vi.setSystemTime(new Date("2041-06-16T00:00:10+05:30"));
    page.rerender();
    await wait(50);
    expect([...reads].sort()).toEqual(["/api/meetings?from=2041-05-17", "/api/meetings?to=2041-05-16"]);
    expect(page.ids()).toEqual(ALL);
  });
});
