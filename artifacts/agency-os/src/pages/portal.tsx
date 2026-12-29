import { useQuery } from "@tanstack/react-query";
import { formatINR } from "@/lib/money";
import { errorFromResponse, errorMessage, withBase, ApiError } from "@/lib/api-fetch";
import { currentMonthIST, monthKeyIST } from "@/lib/ist";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { format } from "date-fns";
import { ENABLE_PROPOSALS } from "@/lib/constants";
import {
  Instagram, Youtube, Facebook, Linkedin, Calendar as CalendarIcon,
  FileText, FolderKanban, Receipt,
} from "lucide-react";
import { cn } from "@/lib/utils";

// ─── Public portal data ──────────────────────────────────────────────────────
// `GET /api/public/portal/:token` (api-server routes/publicCalendar.ts) returns a client-safe projection of ONE
// client, looked up by an unguessable token. The page needs no login and calls no staff endpoint.

interface PortalPost {
  id: string;
  title?: string | null;
  caption?: string | null;
  platform?: string | null;
  contentType?: string | null;
  status?: string | null;
  scheduledAt?: string | null;
}

interface PortalProject {
  id: string;
  name: string;
  status?: string | null;
  description?: string | null;
  startDate?: string | null;
  dueDate?: string | null;
}

interface PortalInvoice {
  id: string;
  number: string;
  status?: string | null;
  invoiceDate?: string | null;
  dueDate?: string | null;
  total?: number | string | null;
  currency?: string | null;
  paidAmount?: number | null;
  balanceDue?: number | null;
}

interface PortalProposal {
  id: string;
  title?: string | null;
  status?: string | null;
  value?: number | string | null;
  validUntil?: string | null;
}

interface PortalData {
  client: { id: string; companyName?: string | null };
  posts: PortalPost[];
  projects: PortalProject[];
  proposals: PortalProposal[];
  invoices: PortalInvoice[];
}

async function fetchPortal(token: string): Promise<PortalData> {
  // Plain fetch on purpose: this is a public endpoint, so no staff token is attached and no refresh is attempted.
  const res = await fetch(withBase(`/api/public/portal/${encodeURIComponent(token)}`), { credentials: "omit" });
  if (!res.ok) throw await errorFromResponse(res, "This portal link is not valid.");
  const data = (await res.json()) as Partial<PortalData>;
  return {
    client: data.client ?? { id: "" },
    posts: data.posts ?? [],
    projects: data.projects ?? [],
    proposals: data.proposals ?? [],
    invoices: data.invoices ?? [],
  };
}

// ─── Content Calendar ────────────────────────────────────────────────────────

const CONTENT_STATUS: Record<string, { label: string; className: string }> = {
  IDEA:           { label: "Idea",          className: "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-500/15 dark:text-slate-300 dark:border-slate-500/30" },
  SCRIPTING:      { label: "Scripting",     className: "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-500/15 dark:text-blue-300 dark:border-blue-500/30" },
  DESIGNING:      { label: "Designing",     className: "bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-500/15 dark:text-violet-300 dark:border-violet-500/30" },
  IN_REVIEW:      { label: "In Review",     className: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30" },
  ADMIN_APPROVED: { label: "Approved",      className: "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30" },
  SCHEDULED:      { label: "Scheduled",     className: "bg-cyan-100 text-cyan-700 border-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-300 dark:border-cyan-500/30" },
  PUBLISHED:      { label: "Published",     className: "bg-green-100 text-green-700 border-green-200 dark:bg-green-500/15 dark:text-green-300 dark:border-green-500/30" },
  SCHEDULING:     { label: "Scheduled",     className: "bg-cyan-100 text-cyan-700 border-cyan-200 dark:bg-cyan-500/15 dark:text-cyan-300 dark:border-cyan-500/30" },
  POSTED:         { label: "Published",     className: "bg-green-100 text-green-700 border-green-200 dark:bg-green-500/15 dark:text-green-300 dark:border-green-500/30" },
  COMPLETED:      { label: "Published",     className: "bg-green-100 text-green-700 border-green-200 dark:bg-green-500/15 dark:text-green-300 dark:border-green-500/30" },
  CANCELLED:      { label: "Cancelled",     className: "bg-gray-100 text-gray-700 border-gray-200 dark:bg-gray-500/15 dark:text-gray-300 dark:border-gray-500/30" },
};

const PLATFORM_ICON: Record<string, React.ReactNode> = {
  INSTAGRAM: <Instagram className="h-4 w-4 text-pink-700 dark:text-pink-400" />,
  YOUTUBE:   <Youtube className="h-4 w-4 text-red-600 dark:text-red-400" />,
  FACEBOOK:  <Facebook className="h-4 w-4 text-blue-600 dark:text-blue-400" />,
  LINKEDIN:  <Linkedin className="h-4 w-4 text-blue-600 dark:text-blue-400" />,
};

// ─── Invoice status ──────────────────────────────────────────────────────────

const INV_STATUS: Record<string, { label: string; className: string }> = {
  DRAFT:    { label: "Draft",    className: "bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300" },
  SENT:     { label: "Sent",     className: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  VIEWED:   { label: "Viewed",   className: "bg-indigo-100 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" },
  PAID:     { label: "Paid",     className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  OVERDUE:  { label: "Overdue",  className: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
  CANCELLED:{ label: "Cancelled",className: "bg-gray-100 text-gray-700 dark:bg-gray-500/15 dark:text-gray-300" },
};

// ─── Project status ──────────────────────────────────────────────────────────

const PROJ_STATUS: Record<string, { label: string; className: string }> = {
  NOT_STARTED:  { label: "Not Started",  className: "bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300" },
  IN_PROGRESS:  { label: "In Progress",  className: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  UNDER_REVIEW: { label: "Under Review", className: "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300" },
  COMPLETED:    { label: "Completed",    className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  ON_HOLD:      { label: "On Hold",      className: "bg-orange-100 text-orange-700 dark:bg-orange-500/15 dark:text-orange-300" },
  CANCELLED:    { label: "Cancelled",    className: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
};

// ─── Proposal status ─────────────────────────────────────────────────────────

const PROP_STATUS: Record<string, { label: string; className: string }> = {
  DRAFT:    { label: "Draft",    className: "bg-slate-100 text-slate-700 dark:bg-slate-500/15 dark:text-slate-300" },
  SENT:     { label: "Sent",     className: "bg-blue-100 text-blue-700 dark:bg-blue-500/15 dark:text-blue-300" },
  APPROVED: { label: "Approved", className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  ACCEPTED: { label: "Accepted", className: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" },
  DECLINED: { label: "Declined", className: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
  REJECTED: { label: "Rejected", className: "bg-rose-100 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300" },
};

// ─── Portal Page ─────────────────────────────────────────────────────────────

export default function ClientPortalPage({ token }: { token: string }) {
  const currentMonth = new Date();
  const monthKey = currentMonthIST();

  const portal = useQuery({
    queryKey: ["public-portal", token],
    queryFn: () => fetchPortal(token),
    // An unknown or expired link will not fix itself: do not retry 404/410.
    retry: (count, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 410)) && count < 1,
    refetchOnWindowFocus: false,
  });

  const client = portal.data?.client;
  const clientLoading = portal.isLoading;
  const postsLoading = portal.isLoading;
  const invLoading = portal.isLoading;
  const projLoading = portal.isLoading;
  const propLoading = portal.isLoading;

  const posts = (portal.data?.posts ?? []).filter((p) => Boolean(p.scheduledAt) && monthKeyIST(p.scheduledAt as string) === monthKey);
  const invoices = portal.data?.invoices ?? [];
  const projects = portal.data?.projects ?? [];
  const proposals = portal.data?.proposals ?? [];

  if (portal.isError) {
    return (
      <div className="min-h-dvh bg-muted/20 py-10 px-6 font-sans flex items-center justify-center">
        <div className="max-w-md w-full text-center bg-card rounded-xl border border-border shadow-sm p-8 space-y-2">
          <h1 className="text-xl font-bold font-heading text-foreground">Client portal unavailable</h1>
          <p className="text-sm text-muted-foreground">
            {errorMessage(portal.error, "This portal link is not valid. Please ask your account manager for a new one.")}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-muted/20 py-10 px-6 font-sans">
      <div className="max-w-4xl mx-auto space-y-8 animated-fade-in">

        {/* Header */}
        <div className="text-center space-y-2">
          {clientLoading ? (
            <Skeleton className="h-8 w-48 mx-auto" />
          ) : (
            <h1 className="text-3xl font-bold font-heading text-foreground">
              {client?.companyName ?? "Client Portal"}
            </h1>
          )}
          <p className="text-muted-foreground">Your project & content overview</p>
        </div>

        <Tabs defaultValue="content" className="w-full">
          <TabsList className={`w-full grid ${ENABLE_PROPOSALS ? "grid-cols-4" : "grid-cols-3"} mb-6`}>
            <TabsTrigger value="content" className="flex items-center gap-1.5">
              <CalendarIcon className="h-3.5 w-3.5" /> Content
            </TabsTrigger>
            <TabsTrigger value="projects" className="flex items-center gap-1.5">
              <FolderKanban className="h-3.5 w-3.5" /> Projects
            </TabsTrigger>
            <TabsTrigger value="invoices" className="flex items-center gap-1.5">
              <Receipt className="h-3.5 w-3.5" /> Invoices
            </TabsTrigger>
            {ENABLE_PROPOSALS && (
              <TabsTrigger value="proposals" className="flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5" /> Proposals
              </TabsTrigger>
            )}
          </TabsList>

          {/* Content Calendar Tab */}
          <TabsContent value="content" className="space-y-4">
            <div className="text-center mb-4">
              <p className="text-sm text-muted-foreground">
                Content planned for {format(currentMonth, "MMMM yyyy")}
              </p>
            </div>
            {postsLoading ? (
              Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 w-full" />)
            ) : posts.length === 0 ? (
              <div className="text-center py-16 bg-card rounded-xl border border-border shadow-sm">
                <CalendarIcon className="h-12 w-12 mx-auto mb-3 opacity-20 text-muted-foreground" />
                <p className="font-medium text-foreground">No posts scheduled yet</p>
                <p className="text-sm text-muted-foreground">We are preparing content for you.</p>
              </div>
            ) : (
              posts.map((post) => {
                const sc = CONTENT_STATUS[post.status ?? "IDEA"] ?? CONTENT_STATUS.IDEA;
                return (
                  <Card key={post.id} className="overflow-hidden hover:shadow-md transition-shadow">
                    <div className="flex border-l-4 border-primary">
                      <CardContent className="p-5 flex-1">
                        <div className="flex items-start justify-between gap-4">
                          <div className="flex gap-4">
                            <div className="mt-1 p-2 rounded-full bg-muted/50 shrink-0">
                              {PLATFORM_ICON[post.platform ?? "INSTAGRAM"]}
                            </div>
                            <div>
                              <div className="flex items-center gap-2 mb-2 flex-wrap">
                                <Badge variant="outline" className="text-xs uppercase tracking-wider">{post.contentType}</Badge>
                                <Badge variant="outline" className={cn("text-xs border", sc.className)}>{sc.label}</Badge>
                                {post.scheduledAt && (
                                  <span className="text-sm font-medium text-foreground bg-muted px-2 py-0.5 rounded-md">
                                    {format(new Date(post.scheduledAt), "dd MMM, EEE")}
                                  </span>
                                )}
                              </div>
                              {post.title && <p className="font-semibold text-foreground mb-1">{post.title}</p>}
                              <p className="text-base text-foreground leading-relaxed">
                                {post.caption || <span className="text-muted-foreground italic">Caption is being drafted...</span>}
                              </p>
                            </div>
                          </div>
                        </div>
                      </CardContent>
                    </div>
                  </Card>
                );
              })
            )}
          </TabsContent>

          {/* Projects Tab */}
          <TabsContent value="projects" className="space-y-4">
            {projLoading ? (
              Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)
            ) : projects.length === 0 ? (
              <div className="text-center py-16 bg-card rounded-xl border border-border shadow-sm">
                <FolderKanban className="h-12 w-12 mx-auto mb-3 opacity-20 text-muted-foreground" />
                <p className="font-medium text-foreground">No projects yet</p>
              </div>
            ) : (
              projects.map((project) => {
                const ps = PROJ_STATUS[project.status ?? "NOT_STARTED"] ?? PROJ_STATUS.NOT_STARTED;
                return (
                  <Card key={project.id} className="hover:shadow-md transition-shadow">
                    <CardContent className="p-5">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <p className="font-semibold text-foreground">{project.name}</p>
                          {project.description && (
                            <p className="text-sm text-muted-foreground mt-1 line-clamp-2">{project.description}</p>
                          )}
                          <div className="flex items-center gap-3 mt-2 flex-wrap text-xs text-muted-foreground">
                            {project.startDate && (
                              <span>Start: {format(new Date(project.startDate), "dd MMM yyyy")}</span>
                            )}
                            {project.dueDate && (
                              <span>Due: {format(new Date(project.dueDate), "dd MMM yyyy")}</span>
                            )}
                          </div>
                        </div>
                        <Badge className={cn("text-xs border shrink-0", ps.className)}>{ps.label}</Badge>
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </TabsContent>

          {/* Invoices Tab */}
          <TabsContent value="invoices" className="space-y-4">
            {invLoading ? (
              Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)
            ) : invoices.length === 0 ? (
              <div className="text-center py-16 bg-card rounded-xl border border-border shadow-sm">
                <Receipt className="h-12 w-12 mx-auto mb-3 opacity-20 text-muted-foreground" />
                <p className="font-medium text-foreground">No invoices yet</p>
              </div>
            ) : (
              invoices.map((inv) => {
                const is = INV_STATUS[inv.status ?? "DRAFT"] ?? INV_STATUS.DRAFT;
                return (
                  <Card key={inv.id} className="hover:shadow-md transition-shadow">
                    <CardContent className="p-5">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <p className="font-semibold text-foreground">{inv.number}</p>
                          <div className="flex items-center gap-3 mt-1 flex-wrap text-xs text-muted-foreground">
                            {inv.invoiceDate && (
                              <span>Date: {format(new Date(inv.invoiceDate), "dd MMM yyyy")}</span>
                            )}
                            {inv.dueDate && (
                              <span>Due: {format(new Date(inv.dueDate), "dd MMM yyyy")}</span>
                            )}
                          </div>
                        </div>
                        <div className="text-right space-y-1">
                          <Badge className={cn("text-xs border", is.className)}>{is.label}</Badge>
                          <p className="text-base font-bold text-foreground block">
                            {formatINR(inv.total ?? 0, { currency: inv.currency })}
                          </p>
                          {Number(inv.paidAmount) > 0 && (
                            <p className="text-xs text-muted-foreground">
                              Paid {formatINR(inv.paidAmount ?? 0, { currency: inv.currency })} · Balance {formatINR(inv.balanceDue ?? 0, { currency: inv.currency })}
                            </p>
                          )}
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                );
              })
            )}
          </TabsContent>

          {/* Proposals Tab */}
          {ENABLE_PROPOSALS && (
            <TabsContent value="proposals" className="space-y-4">
              {propLoading ? (
                Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)
              ) : proposals.length === 0 ? (
                <div className="text-center py-16 bg-card rounded-xl border border-border shadow-sm">
                  <FileText className="h-12 w-12 mx-auto mb-3 opacity-20 text-muted-foreground" />
                  <p className="font-medium text-foreground">No proposals yet</p>
                </div>
              ) : (
                proposals.map((prop) => {
                  const ps = PROP_STATUS[prop.status ?? "DRAFT"] ?? PROP_STATUS.DRAFT;
                  return (
                    <Card key={prop.id} className="hover:shadow-md transition-shadow">
                      <CardContent className="p-5">
                        <div className="flex items-start justify-between gap-4">
                          <div>
                            <p className="font-semibold text-foreground">{prop.title ?? "Proposal"}</p>
                            {prop.validUntil && (
                              <p className="text-xs text-muted-foreground mt-1">
                                Valid until: {format(new Date(prop.validUntil), "dd MMM yyyy")}
                              </p>
                            )}
                          </div>
                          <div className="text-right space-y-1">
                            <Badge className={cn("text-xs border", ps.className)}>{ps.label}</Badge>
                            {prop.value ? (
                              <p className="text-base font-bold text-foreground block">
                                {formatINR(prop.value)}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })
              )}
            </TabsContent>
          )}
        </Tabs>
      </div>
    </div>
  );
}
