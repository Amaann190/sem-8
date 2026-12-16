import { Switch, Route, Router as WouterRouter, Redirect, Link, useLocation } from "wouter";
import { QueryClient, QueryClientProvider, MutationCache } from "@tanstack/react-query";
import { Toaster, toast } from "sonner";
import { useEffect, useState, createContext, useContext, type ReactNode } from "react";
import type { AppUser as User } from "@/lib/app-user";
import { ErrorBoundary } from "@/components/common/error-boundary";
import { AppShell } from "@/components/layout/app-shell";
import { onApiMutation } from "@/lib/api-fetch";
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
import { canAccessRoute, homePath, isRouteEnabled, matchRoute, type RouteId } from "@/lib/route-registry";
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
    setMustChangePassword(mustChange === true || newUser?.mustChangePassword === true);
    markLoggedIn();
    setAuthToken(newToken);
    clearLegacyStorage();
    setToken(newToken);
    setUser(newUser);
  };

  const logout = () => {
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
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 0,
      refetchOnWindowFocus: true,
      refetchOnMount: true,
      refetchOnReconnect: true,
    },
  },
  mutationCache: new MutationCache({
    onSuccess: () => {
      void queryClient.invalidateQueries();
    },
  }),
});

// A successful write made through `apiFetch` refreshes the cached reads (debounced so a burst of writes
// causes one refetch round, not one per write).
let invalidateTimer: ReturnType<typeof setTimeout> | undefined;
onApiMutation(() => {
  clearTimeout(invalidateTimer);
  invalidateTimer = setTimeout(() => {
    void queryClient.invalidateQueries();
  }, 150);
});

// ─── Pages ──────────────────────────────────────────────────────
import LoginPage from "@/pages/login";
import RegisterPage from "@/pages/register";
import DashboardPage from "@/pages/dashboard";
import ClientsPage from "@/pages/clients";
import ClientDetailPage from "@/pages/clients/detail";
import SalesPage from "@/pages/sales";
import ProjectsPage from "@/pages/projects";
import TasksPage from "@/pages/tasks";
import EmployeeTasksPage from "@/pages/employee/tasks";
import ContentPage from "@/pages/content";
import InvoicesPage from "@/pages/invoices";
import QuotationsPage from "@/pages/quotations";
import UsersPage from "@/pages/users";
import AttendancePage from "@/pages/attendance";
import LeavesPage from "@/pages/leaves";
import ProposalsPage from "@/pages/proposals";
import MeetingsPage from "@/pages/meetings";
import SettingsPage from "@/pages/settings";
import HawanHubPage from "@/pages/hawan";
import NotFound from "@/pages/not-found";
import ClientPortalPage from "@/pages/portal";
import PublicCalendarPage from "@/pages/public-calendar";
import PurchaseOrdersPage from "@/pages/purchase-orders";
import ExcelReportsPage from "@/pages/excel-reports";
import NotificationsPage from "@/pages/notifications";
import WorkReportsPage from "@/pages/work-reports";
import PerformanceReportPage from "@/pages/performance-report";
import ExpensesPage from "@/pages/expenses";
import VendorsPage from "@/pages/vendors";
import PayrollPage from "@/pages/payroll";
import ProposalSharePage from "@/pages/proposal-share";
import ApprovalsPage from "@/pages/approvals";
import IdeationPage from "@/pages/ideation";
import DeliveryTruthPage from "@/pages/delivery-truth";
import WorkloadPage from "@/pages/workload";
import DailyOpsPage from "@/pages/daily-ops";
import AiCommandCentrePage from "@/pages/ai-command-centre";
import EmployeeDashboardPage from "@/pages/employee/dashboard";
import EmployeeClientsPage from "@/pages/employee/clients";
import EmployeeLeadsPage from "@/pages/employee/leads";
import EmployeeProjectsPage from "@/pages/employee/projects";
import EmployeeMeetingsPage from "@/pages/employee/meetings";
import EmployeeContentPage from "@/pages/employee/content";
import EmployeeAttendancePage from "@/pages/employee/attendance";
import EmployeeLeavePage from "@/pages/employee/leave";
import EmployeeNotificationsPage from "@/pages/employee/notifications";
import EmployeeProfilePage from "@/pages/employee/profile";
import EmployeeWorkReportsPage from "@/pages/employee/work-reports";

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

// ─── Signed-in routes ───────────────────────────────────────────

function FullScreenLoader({ label }: { label: string }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-3">
        <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-primary to-violet-500 animate-pulse" />
        <p className="text-sm text-muted-foreground font-medium">{label}</p>
      </div>
    </div>
  );
}

function AccessDeniedPage() {
  const { user } = useAuth();
  const [, navigate] = useLocation();
  return (
    <div className="min-h-[70vh] flex items-center justify-center bg-background p-6">
      <div className="w-full max-w-md p-8 bg-card border border-border rounded-2xl shadow-lg text-center space-y-5">
        <div className="h-16 w-16 rounded-full bg-red-500/10 text-red-500 flex items-center justify-center mx-auto text-2xl font-bold">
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

  const match = matchRoute(location);
  if (!match) return <NotFound />;
  const { entry, params } = match;

  if (loading) return <FullScreenLoader label={entry.path.startsWith("/employee") ? "Loading Employee Portal..." : "Loading AgencyOS..."} />;
  if (!user) return <Redirect to="/login" />;

  let content: ReactNode;
  if (!isRouteEnabled(entry)) content = <Redirect to={homePath(user)} />;
  else if (!canAccessRoute(user, entry)) content = <AccessDeniedPage />;
  else content = PAGES[entry.id as RouteId](params);

  return (
    <AppShell>
      <ErrorBoundary resetKey={location}>{content}</ErrorBoundary>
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
  const [location] = useLocation();
  if (!user || !mustChangePassword) return null;
  return (
    <div
      role="alert"
      className="fixed bottom-4 left-1/2 z-[100] flex w-[min(92vw,640px)] -translate-x-1/2 items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 shadow-lg dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
    >
      <span>You are using a temporary password. Please change your password now.</span>
      {location !== "/employee/profile" && (
        <Link href="/employee/profile" className="shrink-0 rounded-md bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700">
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
                <AppRouter />
                <MustChangePasswordBanner />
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
