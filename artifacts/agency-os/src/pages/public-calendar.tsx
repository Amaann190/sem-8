import { useEffect, useRef, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Calendar as CalendarIcon, Instagram, Youtube, Facebook, Linkedin,
  CheckCircle2, XCircle, AlertTriangle, Clock, Sparkles, ChevronLeft, ChevronRight, ShieldAlert,
} from "lucide-react";
import { format, addMonths, subMonths, getDaysInMonth, startOfMonth, getDay } from "date-fns";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { useConfirm } from "@/components/common/confirm-dialog";
import { ApiError, errorMessage } from "@/lib/api-fetch";
import { currentMonthIST } from "@/lib/ist";
import { PublicCalendarDialogs } from "@/components/calendar/public-calendar-dialogs";
import {
  APPROVAL_LEGEND, APPROVAL_TONES, approvalTone, extractHashtags, formatScheduleTime, groupByDay, pickInitialMonth,
  unscheduledPosts,
  type PublicPost,
} from "@/components/calendar/public-calendar-utils";
import {
  usePublicCalendar, type ChangeRequestForm, type IdeaForm,
} from "@/components/calendar/use-public-calendar";
import { monthKeyToDate } from "@/components/content/page/month";
import { clickable } from "@/lib/a11y";

const APPROVAL_CONFIG: Record<string, { label: string; className: string; icon: React.ReactNode }> = {
  APPROVED: { label: "Approved", className: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300 border-emerald-300", icon: <CheckCircle2 className="h-3.5 w-3.5" /> },
  REJECTED: { label: "Rejected", className: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300 border-red-300", icon: <XCircle className="h-3.5 w-3.5" /> },
  NEEDS_CHANGES: { label: "Changes Requested", className: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border-amber-300", icon: <AlertTriangle className="h-3.5 w-3.5" /> },
  PENDING: { label: "Pending Approval", className: "bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-300 border-blue-300", icon: <Clock className="h-3.5 w-3.5" /> },
};

const PLATFORM_ICON: Record<string, React.ReactNode> = {
  INSTAGRAM: <Instagram className="h-4 w-4 text-pink-700 dark:text-pink-400" />,
  YOUTUBE: <Youtube className="h-4 w-4 text-red-600 dark:text-red-400" />,
  FACEBOOK: <Facebook className="h-4 w-4 text-blue-600 dark:text-blue-400" />,
  LINKEDIN: <Linkedin className="h-4 w-4 text-blue-700 dark:text-blue-400" />,
  TIKTOK: <span className="h-4 w-4 text-xs font-black leading-none flex items-center justify-center bg-black text-white rounded">TK</span>,
  TWITTER: <span className="h-4 w-4 text-xs font-black leading-none flex items-center justify-center bg-slate-900 text-white rounded">𝕏</span>,
  PINTEREST: <span className="h-4 w-4 text-xs font-bold leading-none text-red-600 dark:text-red-400 flex items-center justify-center">P</span>,
};

const CATEGORY_OPTIONS = [
  "Caption",
  "Creative / Image",
  "Video / Reel",
  "Schedule Date / Time",
  "Platform",
  "Hashtags / Tags",
  "Call to Action (CTA)",
  "Campaign Goal",
  "Other",
];

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const EMPTY_CHANGE_FORM: ChangeRequestForm = { subject: "", category: "Caption", description: "", priority: "NORMAL", attachmentUrl: "" };
const EMPTY_IDEA_FORM: IdeaForm = { title: "", description: "", platform: "INSTAGRAM", contentType: "POST", category: "General" };

export default function PublicCalendarPage({ params }: { params?: { shareToken?: string; token?: string } }) {
  const queryToken = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("token") : null;
  const shareToken = params?.shareToken || params?.token || queryToken || "";
  const confirmAction = useConfirm();
  const { data, error, isLoading, reload, refreshPost, approve, requestChanges, reject, submitIdea } = usePublicCalendar(shareToken);
  const [currentMonth, setCurrentMonth] = useState<Date>(() => monthKeyToDate(currentMonthIST()));

  // Open on a month that has posts (once per loaded calendar) instead of an empty current month.
  const monthPickedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!data || monthPickedFor.current === shareToken) return;
    monthPickedFor.current = shareToken;
    setCurrentMonth(monthKeyToDate(pickInitialMonth(data.posts, currentMonthIST())));
  }, [data, shareToken]);

  // Client Detail View Modal
  const [viewPost, setViewPost] = useState<PublicPost | null>(null);
  const [hoveredPost, setHoveredPost] = useState<PublicPost | null>(null);

  // Request Changes Modal
  const [showChangeModal, setShowChangeModal] = useState(false);
  const [changeForm, setChangeForm] = useState<ChangeRequestForm>(EMPTY_CHANGE_FORM);
  const [isSubmittingChange, setIsSubmittingChange] = useState(false);

  // Reject Modal
  const [showRejectModal, setShowRejectModal] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  const [isSubmittingReject, setIsSubmittingReject] = useState(false);

  // Suggest Ideas Modal
  const [showIdeaModal, setShowIdeaModal] = useState(false);
  const [ideaForm, setIdeaForm] = useState<IdeaForm>(EMPTY_IDEA_FORM);
  const [isSubmittingIdea, setIsSubmittingIdea] = useState(false);

  // Status mutation state
  const [isSubmittingApprove, setIsSubmittingApprove] = useState(false);

  if (isLoading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="text-center space-y-3">
          <div className="h-10 w-10 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm font-medium text-muted-foreground animate-pulse">Loading Content Calendar...</p>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-2xl shadow-xl border border-border p-8 text-center space-y-4">
          <div className="p-4 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-400 rounded-full w-16 h-16 mx-auto flex items-center justify-center">
            <ShieldAlert className="h-8 w-8" />
          </div>
          <h2 className="text-xl font-bold font-heading">Link Unavailable</h2>
          <p className="text-sm text-muted-foreground">{error ?? "Could not load the shared content calendar."}</p>
          {shareToken && (
            <Button variant="outline" className="w-full mt-2" onClick={reload}>
              Try Again
            </Button>
          )}
        </div>
      </div>
    );
  }

  const daysInMonth = getDaysInMonth(currentMonth);
  const firstDayOfWeek = getDay(startOfMonth(currentMonth));

  // Organize posts by date key (yyyy-MM-dd); posts with no date (client ideas, drafts) are listed under the grid.
  const postsByDay = groupByDay(data.posts ?? []);
  const unscheduled = unscheduledPosts(data.posts ?? []);

  /** Says why a decision was refused. A 409 means the post on screen is out of date, so the current one is shown. */
  const showDecisionError = async (err: unknown, postId: string, fallback: string) => {
    toast.error(errorMessage(err, fallback));
    if (!(err instanceof ApiError) || err.status !== 409) return;
    // What the client typed stays in the form; only the form closes, so that they see the post.
    setShowChangeModal(false);
    setShowRejectModal(false);
    try {
      const latest = await refreshPost(postId);
      setViewPost((current) => (current?.id === postId ? latest ?? null : current));
    } catch {
      toast.error("The new version could not be loaded. Please reload this page.");
    }
  };

  // Approval Handlers
  const handleApprove = async (post: PublicPost) => {
    if (isSubmittingApprove) return;
    const ok = await confirmAction({
      title: "Approve this content?",
      description: "The agency will treat this item as approved by you.",
      confirmLabel: "Approve",
      destructive: false,
    });
    if (!ok) return;
    setIsSubmittingApprove(true);
    try {
      const updated = await approve(post);
      toast.success("Content approved successfully!");
      setViewPost((current) => (current?.id === post.id ? updated : current));
    } catch (err) {
      await showDecisionError(err, post.id, "Failed to approve content");
    } finally {
      setIsSubmittingApprove(false);
    }
  };

  const handleRequestChanges = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!viewPost || isSubmittingChange) return;
    setIsSubmittingChange(true);
    try {
      const updated = await requestChanges(viewPost, changeForm);
      toast.success("Change request submitted to the agency team!");
      setViewPost(updated);
      setShowChangeModal(false);
      setChangeForm(EMPTY_CHANGE_FORM);
    } catch (err) {
      await showDecisionError(err, viewPost.id, "Failed to submit change request");
    } finally {
      setIsSubmittingChange(false);
    }
  };

  const handleReject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!viewPost || isSubmittingReject) return;
    setIsSubmittingReject(true);
    try {
      const updated = await reject(viewPost, rejectReason);
      toast.success("Rejection recorded and agency notified.");
      setViewPost(updated);
      setShowRejectModal(false);
      setRejectReason("");
    } catch (err) {
      await showDecisionError(err, viewPost.id, "Failed to record rejection");
    } finally {
      setIsSubmittingReject(false);
    }
  };

  const handleSubmitIdea = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingIdea) return;
    setIsSubmittingIdea(true);
    try {
      await submitIdea(ideaForm);
      toast.success("Idea submitted! Agency team has been notified. You can find it under \"Ideas & unscheduled items\" below the calendar.");
      setShowIdeaModal(false);
      setIdeaForm(EMPTY_IDEA_FORM);
    } catch (err) {
      toast.error(errorMessage(err, "Failed to submit content idea"));
    } finally {
      setIsSubmittingIdea(false);
    }
  };

  return (
    <div className="min-h-dvh bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* ─── Top Header ────────────────────────────────────────── */}
      <header className="bg-white dark:bg-slate-900 border-b border-border sticky top-0 z-30 shadow-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            {data.clientLogo ? (
              <img src={data.clientLogo} alt={data.clientName} className="h-10 w-10 rounded-xl object-cover border border-border" />
            ) : (
              <div className="h-10 w-10 rounded-xl bg-primary/10 text-primary font-bold flex items-center justify-center text-lg border border-primary/20">
                {data.clientName.charAt(0)}
              </div>
            )}
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl font-bold font-heading">{data.clientName}</h1>
                <Badge variant="outline" className="text-xs bg-slate-100 text-slate-700 font-medium border-slate-300 dark:bg-slate-500/15 dark:text-slate-300 dark:border-slate-500/30">Client Portal</Badge>
              </div>
              <p className="text-xs text-muted-foreground mt-0.5">
                {data.label} • {data.posts?.length ?? 0} total posts
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
            {/* Month Selector */}
            <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 rounded-lg p-1 border border-border">
              <button aria-label="Previous Month"
                onClick={() => setCurrentMonth((m) => subMonths(m, 1))}
                className="p-1.5 hover:bg-white dark:hover:bg-slate-700 rounded-md transition-colors"
                title="Previous Month"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-xs font-semibold px-2 min-w-[110px] text-center">
                {format(currentMonth, "MMMM yyyy")}
              </span>
              <button aria-label="Next Month"
                onClick={() => setCurrentMonth((m) => addMonths(m, 1))}
                className="p-1.5 hover:bg-white dark:hover:bg-slate-700 rounded-md transition-colors"
                title="Next Month"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {/* Suggest Idea Button */}
            <Button
              onClick={() => setShowIdeaModal(true)}
              className="gap-1.5 bg-primary hover:bg-primary/90 text-primary-foreground shadow-sm btn-micro-anim text-xs sm:text-sm"
            >
              <Sparkles className="h-4 w-4" />
              Suggest Idea
            </Button>
          </div>
        </div>
      </header>

      {/* ─── Main Calendar View ───────────────────────────────── */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 space-y-6">
        
        {/* Helper Banner */}
        <div className="bg-white dark:bg-slate-900 border border-border rounded-xl p-4 shadow-2xs flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-primary/10 text-primary rounded-lg shrink-0">
              <CalendarIcon className="h-5 w-5" />
            </div>
            <div>
              <p className="text-sm font-semibold">Interactive Client Content Calendar</p>
              <p className="text-xs text-muted-foreground">
                Hover over dates for a quick preview, or click any scheduled item to view creative details and provide feedback.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs flex-wrap">
            {APPROVAL_LEGEND.map(({ key, label }) => (
              <span key={key} className={cn("flex items-center gap-1 font-medium", APPROVAL_TONES[key].legend)}>
                <span className={cn("h-2 w-2 rounded-full", APPROVAL_TONES[key].dot)} /> {label}
              </span>
            ))}
          </div>
        </div>

        {/* ─── Calendar Grid ─────────────────────────────────── */}
        <div className="bg-white dark:bg-slate-900 border border-border rounded-2xl shadow-sm overflow-hidden">
          {/* Header Days of Week */}
          <div className="grid grid-cols-7 border-b border-border bg-slate-50 dark:bg-slate-800/50">
            {DAYS.map((d) => (
              <div key={d} className="py-2.5 text-center text-xs font-bold uppercase tracking-wider text-muted-foreground">
                {d}
              </div>
            ))}
          </div>

          {/* Grid Cells */}
          <div className="grid grid-cols-7">
            {/* Empty Offset Days */}
            {Array.from({ length: firstDayOfWeek }).map((_, i) => (
              <div key={`empty-${i}`} className="min-h-[120px] sm:min-h-[140px] border-b border-r border-border/60 bg-slate-50/50 dark:bg-slate-900/30" />
            ))}

            {/* Days of Month */}
            {Array.from({ length: daysInMonth }).map((_, i) => {
              const day = i + 1;
              const dateStr = format(new Date(currentMonth.getFullYear(), currentMonth.getMonth(), day), "yyyy-MM-dd");
              const dayPosts = postsByDay[dateStr] ?? [];
              const hasPosts = dayPosts.length > 0;

              return (
                <div
                  key={day}
                  className={cn(
                    "min-h-[120px] sm:min-h-[140px] border-b border-r border-border/60 p-2 relative flex flex-col justify-start transition-colors",
                    hasPosts ? "bg-white dark:bg-slate-900" : "bg-slate-50/20 dark:bg-slate-900/20"
                  )}
                >
                  <div className="flex items-center justify-between mb-1.5">
                    <span
                      className={cn(
                        "text-xs font-semibold px-2 py-0.5 rounded-full inline-block",
                        hasPosts
                          ? "bg-primary/10 text-primary font-bold"
                          : "text-muted-foreground"
                      )}
                    >
                      {day}
                    </span>
                    {hasPosts && (
                      <span className="text-xs text-muted-foreground font-medium">
                        {dayPosts.length} {dayPosts.length === 1 ? "post" : "posts"}
                      </span>
                    )}
                  </div>

                  {/* Scheduled Posts */}
                  <div className="space-y-1.5 flex-1 overflow-y-auto max-h-[100px] scrollbar-none">
                    {dayPosts.map((post) => {
                      const appConfig = APPROVAL_CONFIG[post.approvalStatus ?? "PENDING"] ?? APPROVAL_CONFIG.PENDING;
                      const platformIcon = PLATFORM_ICON[post.platform ?? "INSTAGRAM"] || <CalendarIcon className="h-3.5 w-3.5 text-slate-600 dark:text-slate-400" />;

                      return (
                        <div
                          key={post.id}
                          {...clickable(() => setViewPost(post))}
                          onMouseEnter={() => setHoveredPost(post)}
                          onMouseLeave={() => setHoveredPost(null)}
                          className={cn(
                            "group/item relative p-1.5 rounded-lg border text-xs cursor-pointer transition-all duration-200 hover:shadow-md",
                            approvalTone(post.approvalStatus).tile,
                          )}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <div className="flex items-center gap-1.5 truncate">
                              {platformIcon}
                              <span className="font-semibold text-xs truncate text-slate-800 dark:text-slate-100">
                                {post.title || post.caption?.slice(0, 22) || post.contentType}
                              </span>
                            </div>
                            <span className="shrink-0">{appConfig.icon}</span>
                          </div>

                          <div className="flex items-center justify-between gap-1 mt-1 text-xs text-muted-foreground">
                            <span className="truncate uppercase tracking-wider font-semibold">{post.contentType || "POST"}</span>
                            {formatScheduleTime(post.scheduledAt) && (
                              <span>{formatScheduleTime(post.scheduledAt)}</span>
                            )}
                          </div>

                          {/* Hover Preview Tooltip Card: dark in both themes, so the icons in it use their dark colours */}
                          {hoveredPost?.id === post.id && (
                            <div className="dark absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-64 p-3 bg-slate-900 text-white rounded-xl shadow-2xl border border-slate-700 z-50 pointer-events-none animated-fade-in space-y-2">
                              <div className="flex items-center justify-between text-xs">
                                <div className="flex items-center gap-1.5 font-bold">
                                  {platformIcon}
                                  <span>{post.platform}</span>
                                </div>
                                <Badge variant="outline" className="text-xs bg-slate-800 border-slate-700 text-slate-300">
                                  {post.contentType}
                                </Badge>
                              </div>
                              <p className="font-semibold text-xs text-slate-100 line-clamp-1">{post.title || "Scheduled Post"}</p>
                              {post.caption && <p className="text-xs text-slate-300 line-clamp-2 italic">"{post.caption}"</p>}
                              <div className="pt-1.5 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
                                <span>Status: {appConfig.label}</span>
                                <span>Click to inspect</span>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* ─── Ideas & unscheduled items (no calendar cell) ─────── */}
        {unscheduled.length > 0 && (
          <section className="bg-white dark:bg-slate-900 border border-border rounded-2xl shadow-sm p-4 sm:p-5 space-y-3">
            <div>
              <h2 className="text-sm font-bold flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-primary" /> Ideas & unscheduled items ({unscheduled.length})
              </h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                Content ideas and drafts that have no posting date yet. Ideas you submit appear here.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {unscheduled.map((post) => {
                const tone = approvalTone(post.approvalStatus);
                const cfg = APPROVAL_CONFIG[post.approvalStatus ?? "PENDING"] ?? APPROVAL_CONFIG.PENDING;
                return (
                  <button
                    key={post.id}
                    type="button"
                    onClick={() => setViewPost(post)}
                    className={cn("text-left p-2.5 rounded-lg border text-xs transition-all hover:shadow-md", tone.tile)}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold truncate">{post.title || post.caption?.slice(0, 40) || "Untitled idea"}</span>
                      <span className="shrink-0">{cfg.icon}</span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-muted-foreground uppercase tracking-wider font-semibold">
                      <span>{post.platform} • {post.contentType || "POST"}</span>
                      <span>{cfg.label}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </main>

      {/* ─── Calendar Dialogs ─── */}
      <PublicCalendarDialogs
        viewPost={viewPost}
        setViewPost={setViewPost}
        approvalConfig={APPROVAL_CONFIG}
        platformIcon={PLATFORM_ICON}
        extractHashtags={extractHashtags}
        handleApprove={handleApprove}
        isSubmittingApprove={isSubmittingApprove}

        showChangeModal={showChangeModal}
        setShowChangeModal={setShowChangeModal}
        changeForm={changeForm}
        setChangeForm={setChangeForm}
        handleRequestChanges={handleRequestChanges}
        isSubmittingChange={isSubmittingChange}
        categoryOptions={CATEGORY_OPTIONS}

        showRejectModal={showRejectModal}
        setShowRejectModal={setShowRejectModal}
        rejectReason={rejectReason}
        setRejectReason={setRejectReason}
        handleReject={handleReject}
        isSubmittingReject={isSubmittingReject}

        showIdeaModal={showIdeaModal}
        setShowIdeaModal={setShowIdeaModal}
        ideaForm={ideaForm}
        setIdeaForm={setIdeaForm}
        handleSubmitIdea={handleSubmitIdea}
        isSubmittingIdea={isSubmittingIdea}
      />
    </div>
  );
}
