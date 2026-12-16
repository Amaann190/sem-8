import { describe, it, expect, vi, afterEach } from "vitest";
import {
  parseRevisionText, parseClientRevision, getPostDateKey, isPastDate, getTodayDateString, formatDateSafe,
} from "../../artifacts/agency-os/src/components/content/content-logic";
import {
  getStatusConfig, STATUS_CONFIG,
} from "../../artifacts/agency-os/src/components/content/content-constants";
import {
  matchesStatusFilter, groupPostsByDay, sortPostsBySchedule,
} from "../../artifacts/agency-os/src/components/content/page/filter-posts";
import {
  pickInitialMonth, unscheduledPosts, approvalTone, APPROVAL_LEGEND, APPROVAL_TONES, formatScheduleLabel,
} from "../../artifacts/agency-os/src/components/calendar/public-calendar-utils";

const request = (description: string, attachment?: string) =>
  `[CLIENT REVISION REQUEST - Caption - HIGH]\nSubject: Fix the hook\nDescription: ${description}${attachment ? `\nAttachment: ${attachment}` : ""}`;

describe("change-request parsing (FG-19)", () => {
  it("reads the whole multi-line description, not just the first line", () => {
    const p = parseRevisionText(request("Line one\nLine two\n\nLine four"));
    expect(p?.description).toBe("Line one\nLine two\n\nLine four");
    expect(p?.subject).toBe("Fix the hook");
    expect(p?.category).toBe("Caption");
    expect(p?.priority).toBe("HIGH");
    expect(p?.attachmentUrl).toBe("");
  });

  it("takes only a trailing Attachment line as the attachment", () => {
    const p = parseRevisionText(request("See below\nAttachment: not-a-real-one\nmore text", "https://x.test/a.png"));
    expect(p?.attachmentUrl).toBe("https://x.test/a.png");
    expect(p?.description).toBe("See below\nAttachment: not-a-real-one\nmore text");
  });

  it("returns null for text that is not a change request", () => {
    expect(parseRevisionText("just a comment")).toBeNull();
  });

  it("falls back to the rejection note when the description is empty", () => {
    const info = parseClientRevision([{ text: "[CLIENT REVISION REQUEST - Visual - NORMAL]\nSubject: S\nDescription:" }], "Please redo");
    expect(info?.description).toBe("Please redo");
  });

  it("uses the latest request and the rejection note when there is no request comment", () => {
    const info = parseClientRevision([{ text: request("old") }, { text: request("new") }]);
    expect(info?.description).toBe("new");
    expect(parseClientRevision([], "Not on brand")?.subject).toBe("Client Feedback");
    expect(parseClientRevision(undefined, null)).toBeNull();
  });
});

describe("status config fallback (FA-13)", () => {
  it("has entries for the statuses the day dialog used to crash on", () => {
    for (const k of ["POSTED", "SCHEDULING", "COMPLETED", "CANCELLED"]) expect(STATUS_CONFIG[k]).toBeDefined();
  });

  it("never returns undefined, even for an unknown or missing status", () => {
    expect(getStatusConfig("POSTED").label).toBeTruthy();
    const unknown = getStatusConfig("SOMETHING_NEW");
    expect(unknown.label).toBe("Something new");
    expect(unknown.className).toBeTruthy();
    expect(getStatusConfig(null).className).toBeTruthy();
    expect(getStatusConfig(undefined).label).toBeTruthy();
  });
});

describe("IST dates", () => {
  afterEach(() => vi.useRealTimers());

  it("treats 'today' as the IST date, not the UTC date", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-20T19:00:00.000Z")); // 00:30 on 21 July in IST
    expect(getTodayDateString()).toBe("2026-07-21");
    expect(isPastDate("2026-07-20")).toBe(true);
    expect(isPastDate("2026-07-21")).toBe(false);
  });

  it("keeps the stored calendar day of ISO strings and maps Date objects to their IST day", () => {
    expect(getPostDateKey("2026-07-20")).toBe("2026-07-20");
    expect(getPostDateKey("2026-07-20T18:30:00.000Z")).toBe("2026-07-20");
    expect(getPostDateKey(new Date("2026-07-20T18:30:00.000Z"))).toBe("2026-07-21");
    expect(getPostDateKey(null)).toBeNull();
    expect(getPostDateKey("garbage")).toBeNull();
  });

  it("formatDateSafe returns the fallback for an invalid date instead of throwing", () => {
    expect(formatDateSafe("not a date", "dd MMM", "—")).toBe("—");
    expect(formatDateSafe(undefined, "dd MMM")).toBe("");
  });
});

describe("content list filters", () => {
  const posts = [
    { id: "a", status: "PUBLISHED", scheduledAt: "2026-07-03" },
    { id: "b", status: "SCHEDULING", scheduledAt: "2026-07-01" },
    { id: "c", status: "SHOOTING", approvalStatus: "NEEDS_CHANGES" },
    { id: "d", status: "POSTED", scheduledAt: "2026-07-01", title: "B" },
  ];
  it("counts POSTED and COMPLETED as published and SCHEDULING as approved", () => {
    expect(posts.filter((p) => matchesStatusFilter(p, "PUBLISHED")).map((p) => p.id)).toEqual(["a", "d"]);
    expect(posts.filter((p) => matchesStatusFilter(p, "APPROVED")).map((p) => p.id)).toEqual(["b"]);
    expect(posts.filter((p) => matchesStatusFilter(p, "REVISION")).map((p) => p.id)).toEqual(["c"]);
    expect(posts.filter((p) => matchesStatusFilter(p, "PENDING")).map((p) => p.id)).toEqual(["c"]);
  });
  it("groups by IST day and puts unscheduled posts last", () => {
    expect(Object.keys(groupPostsByDay(posts)).sort()).toEqual(["2026-07-01", "2026-07-03"]);
    expect(sortPostsBySchedule(posts).map((p) => p.id).pop()).toBe("c");
  });
});

describe("public calendar helpers (FG-55)", () => {
  const p = (id: string, scheduledAt?: string | null, approvalStatus = "PENDING") => ({ id, scheduledAt, approvalStatus });

  it("opens on the current month when it has posts or there are none", () => {
    expect(pickInitialMonth([], "2026-07")).toBe("2026-07");
    expect(pickInitialMonth([p("1", "2026-07-10")], "2026-07")).toBe("2026-07");
  });

  it("jumps to the next month with posts, else the latest one", () => {
    expect(pickInitialMonth([p("1", "2026-09-02"), p("2", "2026-08-30")], "2026-07")).toBe("2026-08");
    expect(pickInitialMonth([p("1", "2026-03-02"), p("2", "2026-05-30")], "2026-07")).toBe("2026-05");
  });

  it("lists posts with no schedule (submitted ideas) separately", () => {
    expect(unscheduledPosts([p("1", "2026-07-10"), p("2", null), p("3")]).map((x) => x.id)).toEqual(["2", "3"]);
  });

  it("draws the legend from the same colour table as the tiles", () => {
    expect(APPROVAL_LEGEND.map((l) => l.key).sort()).toEqual(Object.keys(APPROVAL_TONES).sort());
    expect(approvalTone("REJECTED").dot).toContain("red");
    expect(approvalTone("NEEDS_CHANGES").dot).toContain("amber");
    expect(approvalTone("PENDING").tile).toContain("blue");
    expect(approvalTone("???")).toBe(APPROVAL_TONES.PENDING);
  });

  it("shows the time of day in IST and omits it for date-only values", () => {
    expect(formatScheduleLabel("2026-07-24")).toBe("Friday, July 24, 2026");
    expect(formatScheduleLabel("2026-07-24T13:00:00.000Z")).toContain("06:30 PM");
    expect(formatScheduleLabel(null)).toBe("");
  });
});
