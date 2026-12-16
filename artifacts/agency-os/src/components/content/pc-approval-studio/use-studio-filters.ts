import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { todayIST } from "@/lib/ist";
import { isNeedsRevision } from "../content-constants";
import {
  buildAvailableMonths,
  chooseDefaultMonth,
  filterPostsByMonth,
  isAwaitingReview,
  postMonthKey,
} from "./studio-logic";
import type { PostRecord } from "./types";

/**
 * Left-pane filters. The month dropdown, the default month, the list and the stage counters all use the same
 * `postMonthKey` rule, so a post is never in one and missing from another.
 */
export function useStudioFilters(posts: PostRecord[]) {
  const availableMonths = useMemo(() => buildAvailableMonths(posts), [posts]);
  const monthWasPicked = useRef(false);
  const [selectedMonth, setSelectedMonthState] = useState<string>(() => chooseDefaultMonth(availableMonths));
  const [stageFilter, setStageFilter] = useState<string>("ALL");
  const [clientFilter, setClientFilter] = useState<string>("ALL");
  const [platformFilter, setPlatformFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState<string>("");

  // Until the user picks a month, follow the data (posts usually arrive after the first render).
  useEffect(() => {
    if (!monthWasPicked.current) setSelectedMonthState(chooseDefaultMonth(availableMonths));
  }, [availableMonths]);

  const setSelectedMonth = useCallback((month: string) => {
    monthWasPicked.current = true;
    setSelectedMonthState(month);
  }, []);

  const monthPosts = useMemo(() => filterPostsByMonth(posts, selectedMonth), [posts, selectedMonth]);

  const filteredPosts = useMemo(() => {
    const today = todayIST();
    const q = searchQuery.trim().toLowerCase();
    return monthPosts.filter((p) => {
      if (stageFilter === "NEEDS_APPROVAL") {
        if (!isAwaitingReview(p, today)) return false;
      } else if (stageFilter === "REVISIONS") {
        if (!isNeedsRevision(p.needsRevision) && p.internalApprovalStatus !== "CHANGES_REQUESTED" && p.approvalStatus !== "NEEDS_CHANGES") return false;
      } else if (stageFilter === "IDEATION_SHOOT") {
        if (!["IDEA", "SCRIPTING", "SHOOTING"].includes(p.status || "")) return false;
      } else if (stageFilter === "EDITING") {
        if (!["PRODUCTION", "DESIGNING"].includes(p.status || "")) return false;
      } else if (stageFilter === "APPROVED_SCHEDULED") {
        if (!["ADMIN_APPROVED", "SCHEDULED", "PUBLISHED"].includes(p.status || "")) return false;
      }

      if (clientFilter !== "ALL" && p.clientId !== clientFilter) return false;
      if (platformFilter !== "ALL" && p.platform !== platformFilter) return false;
      if (q) {
        const match =
          p.title?.toLowerCase().includes(q) ||
          p.conceptHook?.toLowerCase().includes(q) ||
          p.clientName?.toLowerCase().includes(q) ||
          p.caption?.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  }, [monthPosts, stageFilter, clientFilter, platformFilter, searchQuery]);

  const counts = useMemo(() => {
    const today = todayIST();
    return {
      all: monthPosts.length,
      needsReview: monthPosts.filter((p) => isAwaitingReview(p, today)).length,
      revisions: monthPosts.filter(
        (p) => isNeedsRevision(p.needsRevision) || p.internalApprovalStatus === "CHANGES_REQUESTED" || p.approvalStatus === "NEEDS_CHANGES",
      ).length,
      shootBriefs: monthPosts.filter((p) => ["IDEA", "SCRIPTING", "SHOOTING"].includes(p.status || "")).length,
      editing: monthPosts.filter((p) => ["PRODUCTION", "DESIGNING"].includes(p.status || "")).length,
      approvedScheduled: monthPosts.filter((p) => ["ADMIN_APPROVED", "SCHEDULED", "PUBLISHED"].includes(p.status || "")).length,
    };
  }, [monthPosts]);

  /**
   * Make sure `post` is listed in the queue: when the current month or filters hide it, switch to its month
   * and clear the filters. Returns true when something had to change.
   */
  const revealPost = useCallback(
    (post: PostRecord): boolean => {
      if (filteredPosts.some((p) => p.id === post.id)) return false;
      setStageFilter("ALL");
      setClientFilter("ALL");
      setPlatformFilter("ALL");
      setSearchQuery("");
      if (selectedMonth !== "ALL" && postMonthKey(post) !== selectedMonth) setSelectedMonth(postMonthKey(post) ?? "ALL");
      return true;
    },
    [filteredPosts, selectedMonth, setSelectedMonth],
  );

  return {
    availableMonths,
    selectedMonth,
    setSelectedMonth,
    stageFilter,
    setStageFilter,
    clientFilter,
    setClientFilter,
    platformFilter,
    setPlatformFilter,
    searchQuery,
    setSearchQuery,
    monthPosts,
    filteredPosts,
    counts,
    revealPost,
  };
}

export type StudioFilters = ReturnType<typeof useStudioFilters>;
