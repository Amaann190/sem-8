import { Switch, Route, Router as WouterRouter, Redirect, Link, useLocation, useSearch } from "wouter";
import { QueryClient, QueryClientProvider, MutationCache } from "@tanstack/react-query";
import { Toaster, toast } from "sonner";
import { lazy, Suspense, useEffect, useRef, useState, createContext, useContext, type ReactNode } from "react";
import type { AppUser as User } from "@/lib/app-user";
import { ErrorBoundary } from "@/components/common/error-boundary";
import { AppShell } from "@/components/layout/app-shell";
import { onApiMutation } from "@/lib/api-fetch";
import { invalidateResources, resourceFromOperation, resourceFromUrl } from "@/lib/query-invalidation";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmProvider } from "@/components/common/confirm-dialog";
import {
  clearLegacyStorage,
  markLoggedIn,
  getAuthToken,
  notifySessionLost,
  onSessionLost,
  refreshSession,
  serverLogout,
  setAuthToken,
} from "@/lib/auth-session";
import {
  canAccessRoute,
  homePath,
  invitedMeetingId,
  isAdminPortalUser,
  isRouteEnabled,
  matchRoute,
  returnPathAfterLogin,
  type RouteId,
} from "@/lib/route-registry";
import { hasExplicitModuleAccess } from "@/lib/permissions";

// ─── Auth Context ───────────────────────────────────────────────
type AuthContextType = {
  user: User | null;
  token: string | null;
  login: (token: string, user: User, mustChangePassword?: boolean) => void;
  mustChangePassword: boolean;
  logout: () => void | Promise<void>;
  loading: boolean;
};

export const AuthContext = createContext<AuthContextType>({
  user: null,
  token: null,
  login: () => {},
  mustChangePassword: false,
  logout: () => {},
  loading: true,
});

export const useAuth = () => useContext(AuthContext);

/** The signed-in page someone asked for while signed out, opened once they have signed in. */
let requestedPath: string | null = null;
let signedOutOnPurpose = false;

function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [mustChangePassword, setMustChangePassword] = useState(false);

  // The profile page fires this after a successful password change.
  useEffect(() => {
    const clear = () => setMustChangePassword(false);
    window.addEventListener("aos-password-changed", clear);
    return () => window.removeEventListener("aos-password-changed", clear);
  }, []);

  // Restore the session on load: the httpOnly refresh cookie is exchanged for an
  // in-memory access token. Nothing is read from localStorage.
  useEffect(() => {
    let cancelled = false;
    clearLegacyStorage();
    refreshSession()
      .then((session) => {
        if (cancelled || !session) return;
        setToken(session.token);
        setUser(session.user);
        if (session.user.mustChangePassword === true) setMustChangePassword(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const login = (newToken: string, newUser: User, mustChange?: boolean) => {
    signedOutOnPurpose = false;
    setMustChangePassword(mustChange === true || newUser?.mustChangePassword === true);
    markLoggedIn();
    setAuthToken(newToken);
    clearLegacyStorage();
    setToken(newToken);
    setUser(newUser);
  };

  const logout = () => {
    // A deliberate sign-out: the next sign-in (perhaps someone else) starts on their home page.
    signedOutOnPurpose = true;
    requestedPath = null;
    // serverLogout() latches the session epoch synchronously (before its first await).
    const done = serverLogout();
    setAuthToken(null);
    queryClient.clear();
    clearLegacyStorage();
    setToken(null);
    setUser(null);
    setMustChangePassword(false);
    return done;
  };

  // A 401 that could not be refreshed means the session is gone: log out once.
  useEffect(() => {
    return onSessionLost(() => {
      if (!getAuthToken()) return;
      setAuthToken(null);
      queryClient.clear();
      clearLegacyStorage();
      setToken(null);
      setUser(null);
      setMustChangePassword(false);
      toast.error("Your session has expired. Please sign in again.");
    });
  }, []);

  return (
    <AuthContext.Provider value={{ user, token, login, logout, loading, mustChangePassword }}>
      {children}
    </AuthContext.Provider>
  );
}

// ─── Theme Context ──────────────────────────────────────────────
type ThemeContextType = { theme: "light" | "dark"; toggleTheme: () => void; setTheme: (t: "light" | "dark") => void };
export const ThemeContext = createContext<ThemeContextType>({ theme: "light", toggleTheme: () => {}, setTheme: () => {} });
export const useTheme = () => useContext(ThemeContext);

function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    return (localStorage.getItem("theme") as "light" | "dark") ?? "light";
  });

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    localStorage.setItem("theme", theme);
  }, [theme]);

  const toggleTheme = () => setTheme((t) => (t === "light" ? "dark" : "light"));
  return <ThemeContext.Provider value={{ theme, toggleTheme, setTheme }}>{children}</ThemeContext.Provider>;
}

// ─── API Client setup ───────────────────────────────────────────
import { setBaseUrl, setAuthTokenGetter, setSessionHandlers } from "@workspace/api-client-react";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
setBaseUrl(BASE || "/");

// The access token lives only in memory (lib/auth-session). On a 401 the client
// refreshes once via the httpOnly cookie and retries; if that fails the user is logged out.
setAuthTokenGetter(() => getAuthToken() || null);
setSessionHandlers({
  refresh: async () => (await refreshSession())?.token ?? null,
  onSessionLost: notifySessionLost,
});

// ─── Query Client ───────────────────────────────────────────────
// Phase 6 (4.15): reads stay fresh for 30 s (no refetch on every mount/focus), a write refetches only the queries
// of the resource it touched, and only screens that really need live data poll (never faster than 60 s, and
// react-query pauses a poll while the tab is hidden).
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
      refetchOnMount: true,
      refetchOnReconnect: true,
      refetchIntervalInBackground: false,
    },
  },
  mutationCache: new MutationCache({
    // Generated-client mutations carry their operation id as `mutationKey`; hand-written mutations refresh their
    // own keys (and their `apiFetch` write fires the listener below).
    onSuccess: (_data, _vars, _ctx, mutation) => {
      const op = mutation.options.mutationKey?.[0];
      if (typeof op === "string") queueInvalidate(resourceFromOperation(op));
    },
  }),
});

// A successful write is queued here and refetched once per 150 ms burst, for just the touched resources.
const pendingResources = new Set<string>();
let invalidateTimer: ReturnType<typeof setTimeout> | undefined;
function queueInvalidate(resources: readonly string[]) {
  // An unknown resource is queued as "*" (refetch everything), so it is never lost inside a mixed batch.
  if (resources.length === 0) pendingResources.add("*");
  resources.forEach((r) => pendingResources.add(r));
  clearTimeout(invalidateTimer);
  invalidateTimer = setTimeout(() => {
    const batch = [...pendingResources];
    pendingResources.clear();
    invalidateResources(queryClient, batch);
  }, 150);
}
onApiMutation(({ url }) => {
  const resource = resourceFromUrl(url);
  queueInvalidate(resource ? [resource] : []);
});

// ─── Pages ──────────────────────────────────────────────────────
// Every page except the sign-in screens is its own chunk, loaded on first visit (Phase 6, 5.8-1).
const DashboardPage = lazy(() => import("@/pages/dashboard"));
const ClientsPage = lazy(() => import("@/pages/clients"));
const ClientDetailPage = lazy(() => import("@/pages/clients/detail"));
const SalesPage = lazy(() => import("@/pages/sales"));
const ProjectsPage = lazy(() => import("@/pages/projects"));
const TasksPage = lazy(() => import("@/pages/tasks"));
const EmployeeTasksPage = lazy(() => import("@/pages/employee/tasks"));
const ContentPage = lazy(() => import("@/pages/content"));
const InvoicesPage = lazy(() => import("@/pages/invoices"));
const QuotationsPage = lazy(() => import("@/pages/quotations"));
const UsersPage = lazy(() => import("@/pages/users"));
const AttendancePage = lazy(() => import("@/pages/attendance"));
const LeavesPage = lazy(() => import("@/pages/leaves"));
const ProposalsPage = lazy(() => import("@/pages/proposals"));
const MeetingsPage = lazy(() => import("@/pages/meetings"));
const SettingsPage = lazy(() => import("@/pages/settings"));
const HawanHubPage = lazy(() => import("@/pages/hawan"));
const NotFound = lazy(() => import("@/pages/not-found"));
const ClientPortalPage = lazy(() => import("@/pages/portal"));
const PublicCalendarPage = lazy(() => import("@/pages/public-calendar"));
const PurchaseOrdersPage = lazy(() => import("@/pages/purchase-orders"));
const ExcelReportsPage = lazy(() => import("@/pages/excel-reports"));
const InvitedMeeting = lazy(() => import("@/components/meetings/invited-meeting"));
const NotificationsPage = lazy(() => import("@/pages/notifications"));
const WorkReportsPage = lazy(() => import("@/pages/work-reports"));
const PerformanceReportPage = lazy(() => import("@/pages/performance-report"));
const ExpensesPage = lazy(() => import("@/pages/expenses"));
const VendorsPage = lazy(() => import("@/pages/vendors"));
const PayrollPage = lazy(() => import("@/pages/payroll"));
const ProposalSharePage = lazy(() => import("@/pages/proposal-share"));
const ApprovalsPage = lazy(() => import("@/pages/approvals"));
const IdeationPage = lazy(() => import("@/pages/ideation"));
const DeliveryTruthPage = lazy(() => import("@/pages/delivery-truth"));
const WorkloadPage = lazy(() => import("@/pages/workload"));
const DailyOpsPage = lazy(() => import("@/pages/daily-ops"));
const AiCommandCentrePage = lazy(() => import("@/pages/ai-command-centre"));
const EmployeeDashboardPage = lazy(() => import("@/pages/employee/dashboard"));
const EmployeeClientsPage = lazy(() => import("@/pages/employee/clients"));
const EmployeeLeadsPage = lazy(() => import("@/pages/employee/leads"));
const EmployeeProjectsPage = lazy(() => import("@/pages/employee/projects"));
const EmployeeMeetingsPage = lazy(() => import("@/pages/employee/meetings"));
const EmployeeContentPage = lazy(() => import("@/pages/employee/content"));
const EmployeeAttendancePage = lazy(() => import("@/pages/employee/attendance"));
const EmployeeLeavePage = lazy(() => import("@/pages/employee/leave"));
const EmployeeNotificationsPage = lazy(() => import("@/pages/employee/notifications"));
const EmployeeProfilePage = lazy(() => import("@/pages/employee/profile"));
const EmployeeWorkReportsPage = lazy(() => import("@/pages/employee/work-reports"));
import LoginPage from "@/pages/login";
import RegisterPage from "@/pages/register";

function EmployeeContentCalendarPage() {
  const { user } = useAuth();
  const hasExplicitContentAccess = hasExplicitModuleAccess(user?.allowedModules, "content");

  // Content Ideation is the section-level permission for the full calendar.
  // Employees with only the default workspace stay on assigned-content view.
  return hasExplicitContentAccess ? <ContentPage /> : <EmployeeContentPage />;
}

/**
 * The page component for each registry route id (lib/route-registry.ts). Access, labels and menus all come from
 * the registry; this table is only "which component renders this id". TypeScript requires an entry for every id.
 */
const PAGES: Record<RouteId, (params: Record<string, string>) => ReactNode> = {
  "dashboard": () => <DashboardPage />,
  "employee-dashboard": () => <EmployeeDashboardPage />,
  "ai-command-centre": () => <AiCommandCentrePage />,
  "daily-ops": () => <DailyOpsPage />,
  "delivery-truth": () => <DeliveryTruthPage />,
  "clients": () => <ClientsPage />,
  "client-detail": (p) => <ClientDetailPage id={p.id} />,
  "employee-clients": () => <EmployeeClientsPage />,
  "sales": () => <SalesPage />,
  "employee-leads": () => <EmployeeLeadsPage />,
  "projects": () => <ProjectsPage />,
  "project-detail": (p) => <ProjectRedirect id={p.id} />,
  "employee-projects": () => <EmployeeProjectsPage />,
  "tasks": () => <TasksPage />,
  "employee-tasks": () => <EmployeeTasksPage />,
  "workload": () => <WorkloadPage />,
  "meetings": () => <MeetingsPage />,
  "employee-meetings": () => <EmployeeMeetingsPage />,
  "content": () => <ContentPage />,
  "employee-content": () => <EmployeeContentCalendarPage />,
  "ideation": () => <IdeationPage />,
  "hawan": () => <HawanHubPage />,
  "invoices": () => <InvoicesPage />,
  "quotations": () => <QuotationsPage />,
  "purchase-orders": () => <PurchaseOrdersPage />,
  "expenses": () => <ExpensesPage />,
  "vendors": () => <VendorsPage />,
  "proposals": () => <ProposalsPage />,
  "excel-reports": () => <ExcelReportsPage />,
  "performance-report": () => <PerformanceReportPage />,
  "employee-performance-report": () => <PerformanceReportPage />,
  "work-reports": () => <WorkReportsPage />,
  "employee-work-reports": () => <EmployeeWorkReportsPage />,
  "attendance": () => <AttendancePage />,
  "employee-attendance": () => <EmployeeAttendancePage />,
  "payroll": () => <PayrollPage />,
  "leaves": () => <LeavesPage />,
  "employee-leave": () => <EmployeeLeavePage />,
  "approvals": () => <ApprovalsPage />,
  "users": () => <UsersPage />,
  "settings": () => <SettingsPage />,
  "notifications": () => <NotificationsPage />,
  "employee-notifications": () => <EmployeeNotificationsPage />,
  "employee-profile": () => <EmployeeProfilePage />,
};

function ProjectRedirect({ id }: { id: string }) {
  const { user } = useAuth();
  const list = isAdminPortalUser(user) ? "/projects" : "/employee/projects";
  return <Redirect to={`${list}?id=${encodeURIComponent(id)}`} replace />;
}

/** Sends the person on to the page they asked for, once the sign-in screen has gone. */
function ReturnToRequestedPage() {
  const { user, mustChangePassword } = useAuth();
  const [location, navigate] = useLocation();
  useEffect(() => {
    if (!user || !requestedPath || location === "/login" || location === "/register") return;
    const next = mustChangePassword ? null : returnPathAfterLogin(requestedPath, user);
    requestedPath = null;
    if (next) navigate(next, { replace: true });
  }, [user, mustChangePassword, location, navigate]);
  return null;
}

// ─── Signed-in routes ───────────────────────────────────────────

function FullScreenLoader({ label }: { label: string }) {
  return (
    <div className="min-h-dvh flex items-center justify-center bg-background" role="status" aria-live="polite">
      <div className="flex flex-col items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-primary to-violet-500 motion-safe:animate-pulse" aria-hidden="true" />
        <p className="text-sm text-muted-foreground font-medium">{label}</p>
      </div>
    </div>
  );
}

/** Light placeholder shown while a page chunk loads (inside the shell, so the sidebar stays put). */
function PageFallback() {
  return (
    <div className="p-4 sm:p-6 space-y-4" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">Loading page...</span>
      <Skeleton className="h-8 w-48 max-w-full" />
      <Skeleton className="h-4 w-72 max-w-full" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-2">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24 hidden sm:block" />
        <Skeleton className="h-24 hidden lg:block" />
      </div>
      <Skeleton className="h-64" />
    </div>
  );
}

function AccessDeniedPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  return (
    <div className="min-h-[70dvh] flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-md p-8 bg-card border border-border rounded-2xl shadow-lg text-center space-y-5">
        <div className="h-16 w-16 rounded-full bg-red-500/10 text-red-600 dark:text-red-400 flex items-center justify-center mx-auto text-2xl font-bold">
          🚫
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-foreground font-heading">Access Denied</h1>
          <p className="text-sm text-muted-foreground">
            You do not have the required permissions to view this section. Please contact your system administrator if you believe this is an error.
          </p>
        </div>
        <button
          onClick={() => navigate(homePath(user))}
          className="w-full py-2.5 px-4 rounded-xl bg-primary hover:bg-primary/90 text-primary-foreground font-semibold text-sm transition-all duration-200 shadow-sm shadow-primary/10 hover:shadow"
        >
          Return to Dashboard
        </button>
      </div>
    </div>
  );
}

/**
 * Every signed-in page. The registry decides which page this is, whether it is switched on, and whether the user
 * may open it. The shell sits above the page and an error boundary (reset on navigation) sits around it, so one
 * crashing page never takes down the sidebar and the shell is not remounted when the route changes.
 */
function SignedInRoutes() {
  const { user, loading } = useAuth();
  const [location] = useLocation();
  const search = useSearch();

  const match = matchRoute(location);
  if (!match) return <Suspense fallback={<FullScreenLoader label="Loading..." />}><NotFound /></Suspense>;
  const { entry, params } = match;

  if (loading) return <FullScreenLoader label={entry.path.startsWith("/employee") ? "Loading Employee Portal..." : "Loading Agency OS..."} />;
  if (!user) {
    if (!signedOutOnPurpose) requestedPath = search ? `${location}?${search}` : location;
    return <Redirect to="/login" />;
  }

  let content: ReactNode;
  if (!isRouteEnabled(entry)) content = <Redirect to={homePath(user)} />;
  else if (!canAccessRoute(user, entry)) {
    // Invited to a meeting without the Meetings section: show that one meeting.
    const meetingId = invitedMeetingId(`${location}?${search}`);
    content = meetingId ? <InvitedMeeting id={meetingId} /> : <AccessDeniedPage />;
  }
  else content = PAGES[entry.id as RouteId](params);

  return (
    <AppShell>
      <ErrorBoundary resetKey={location}>
        <Suspense fallback={<PageFallback />}>{content}</Suspense>
      </ErrorBoundary>
    </AppShell>
  );
}

// ─── Router ─────────────────────────────────────────────────────
function AppRouter() {
  return (
    <Switch>
      <Route path="/content-calendar/share/:shareToken" component={PublicCalendarPage} />
      <Route path="/share/calendar/:shareToken" component={PublicCalendarPage} />
      <Route path="/share/content/:shareToken" component={PublicCalendarPage} />
      <Route path="/share/content" component={PublicCalendarPage} />
      <Route path="/share/proposal/:token" component={ProposalSharePage} />
      <Route path="/login" component={LoginPage} />
      <Route path="/register" component={RegisterPage} />
      <Route path="/portal/:token">
        {({ token }) => <ClientPortalPage token={token!} />}
      </Route>
      <Route path="/admin">
        {() => <Redirect to="/dashboard" />}
      </Route>
      <Route path="/admin/:rest*">
        {() => <Redirect to="/dashboard" />}
      </Route>
      <Route path="/employee">
        {() => <Redirect to="/employee/dashboard" />}
      </Route>

      <Route path="/">
        {() => {
          const searchParams = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
          const share = searchParams?.get("token") || searchParams?.get("share") || searchParams?.get("shareToken");
          const proposal = searchParams?.get("proposal");
          if (share) {
            return <PublicCalendarPage params={{ shareToken: share }} />;
          }
          if (proposal) {
            return <ProposalSharePage params={{ token: proposal }} />;
          }
          return <Redirect to="/dashboard" />;
        }}
      </Route>

      {/* Everything else is a signed-in page from the route registry, or the 404 page. */}
      <Route component={SignedInRoutes} />
    </Switch>
  );
}

function MustChangePasswordBanner() {
  const { user, mustChangePassword } = useAuth();
  const [location, navigate] = useLocation();
  // Send the person straight to the change-password screen right after a sign-in with a temporary password. This
  // happens once per sign-in: if they leave that screen (or the change fails) they are not pushed back, and the
  // banner below stays as the reminder, so a failing change can never trap them in a redirect loop.
  const redirected = useRef(false);
  useEffect(() => {
    if (!user || !mustChangePassword) {
      redirected.current = false;
      return;
    }
    if (redirected.current) return;
    redirected.current = true;
    if (location !== "/employee/profile") navigate("/employee/profile", { replace: true });
  }, [user, mustChangePassword, location, navigate]);
  if (!user || !mustChangePassword) return null;
  return (
    <div
      role="alert"
      className="fixed bottom-4 left-1/2 z-[100] flex w-[min(92vw,640px)] -translate-x-1/2 items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-lg dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
    >
      <span>You are using a temporary password. Please change your password now.</span>
      {location !== "/employee/profile" && (
        <Link href="/employee/profile" className="shrink-0 rounded-md bg-amber-700 px-3 py-1.5 font-semibold text-white hover:bg-amber-800">
          Change password
        </Link>
      )}
    </div>
  );
}

function App() {
  return (
    <ErrorBoundary fullScreen>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <AuthProvider>
            <ConfirmProvider>
              <WouterRouter base={BASE}>
                <Suspense fallback={<FullScreenLoader label="Loading..." />}>
                  <AppRouter />
                </Suspense>
                <MustChangePasswordBanner />
                <ReturnToRequestedPage />
              </WouterRouter>
              <Toaster richColors position="top-right" />
            </ConfirmProvider>
          </AuthProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default App;
