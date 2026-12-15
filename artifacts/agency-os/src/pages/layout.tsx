import { useAuth, useTheme } from "@/App";
import { useLocation, Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  LayoutDashboard, Users, TrendingUp, FolderKanban, CheckSquare,
  Calendar, Receipt, FileText, ShoppingCart, ClipboardList, Clock, Umbrella,
  UserCog, Settings, Sun, Moon, LogOut, ChevronRight, Briefcase, Flame, Sheet, CalendarDays, BarChart3, Wallet, Search, ShieldCheck, Lightbulb, Sparkles,
} from "lucide-react";
import { NotificationsPopover } from "@/components/common/NotificationsPopover";
import { CompanyLogo } from "@/components/common/CompanyLogo";
import { CommandPalette } from "@/components/common/CommandPalette";
import { getUserModules, hasModuleAccess } from "@/lib/permissions";

import { ENABLE_HAWAN_HUB, ENABLE_PROPOSALS } from "@/lib/constants";

interface NavItem {
  label: string;
  href: string;
  icon: React.ReactNode;
}

interface NavGroup {
  label: string;
  items: NavItem[];
}

const navGroups: NavGroup[] = [
  {
    label: "Overview",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: <LayoutDashboard className="h-4 w-4" /> },
      { label: "AI Command Centre", href: "/ai-command-centre", icon: <Sparkles className="h-4 w-4 text-violet-500" /> },
      { label: "Daily Ops Report", href: "/daily-ops", icon: <BarChart3 className="h-4 w-4 text-primary" /> },
    ],
  },
  {
    label: "Operations & CRM",
    items: [
      { label: "Clients", href: "/clients", icon: <Users className="h-4 w-4" /> },
      { label: "Sales Funnel", href: "/sales", icon: <TrendingUp className="h-4 w-4" /> },
      { label: "Projects", href: "/projects", icon: <FolderKanban className="h-4 w-4" /> },
      { label: "Tasks", href: "/tasks", icon: <CheckSquare className="h-4 w-4" /> },
      { label: "Team Workload", href: "/workload", icon: <Users className="h-4 w-4 text-sky-500" /> },
      { label: "Meetings", href: "/meetings", icon: <CalendarDays className="h-4 w-4 text-blue-500" /> },
      { label: "Content Calendar", href: "/content", icon: <Calendar className="h-4 w-4" /> },
      ...(ENABLE_HAWAN_HUB ? [{ label: "Hawan Hub", href: "/hawan", icon: <Flame className="h-4 w-4 text-orange-500" /> }] : []),
    ],
  },
  {
    label: "Finance & Docs",
    items: [
      { label: "Invoices", href: "/invoices", icon: <Receipt className="h-4 w-4" /> },
      { label: "Quotations", href: "/quotations", icon: <FileText className="h-4 w-4" /> },
      { label: "Purchase Orders", href: "/purchase-orders", icon: <ShoppingCart className="h-4 w-4" /> },
      { label: "Expenses & Spends", href: "/expenses", icon: <Wallet className="h-4 w-4 text-amber-500" /> },
      { label: "Vendors & Creators", href: "/vendors", icon: <Users className="h-4 w-4 text-indigo-400" /> },
      ...(ENABLE_PROPOSALS ? [{ label: "Proposals", href: "/proposals", icon: <ClipboardList className="h-4 w-4" /> }] : []),
      { label: "Excel Reports", href: "/excel-reports", icon: <Sheet className="h-4 w-4 text-green-600" /> },
    ],
  },
  {
    label: "People & HR",
    items: [
      { label: "Performance Report", href: "/performance-report", icon: <BarChart3 className="h-4 w-4 text-violet-500" /> },
      { label: "Attendance", href: "/attendance", icon: <Clock className="h-4 w-4" /> },
      { label: "Payroll & Salaries", href: "/payroll", icon: <Wallet className="h-4 w-4 text-teal-500" /> },
      { label: "Leave Management", href: "/leaves", icon: <Umbrella className="h-4 w-4" /> },
      { label: "Approval Centre", href: "/approvals", icon: <ShieldCheck className="h-4 w-4 text-primary" /> },
      { label: "Team & Roles", href: "/users", icon: <UserCog className="h-4 w-4" /> },
    ],
  },
  {
    label: "Configuration",
    items: [
      { label: "Settings", href: "/settings", icon: <Settings className="h-4 w-4" /> },
    ],
  },
];

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [location, navigate] = useLocation();

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  const initials = user?.name
    ? user.name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2)
    : "U";

  // Older accounts may have the role stored in `role` while newer accounts
  // use `systemRole`; both must drive privileged navigation consistently.
  const userSystemRole = (user as any)?.systemRole ?? (user as any)?.role ?? "";
  // Full admins see everything; account managers are filtered by their allowedModules
  const isSuperAdmin = userSystemRole === "SUPER_ADMIN";
  const userAllowedModules = getUserModules(user?.allowedModules);

  // Module key each path requires (null = always visible to full admins)
  const PATH_MODULE_MAP: Record<string, string | string[] | null> = {
    "/dashboard": null,
    "/clients": "clients",
    "/sales": "sales",
    "/projects": "projects",
    "/tasks": "tasks",
    "/meetings": ["meetings", "time"],
    "/content": "content",
    "/hawan": null,
    "/attendance": "attendance",
    "/leaves": ["leaves", "leave"],
    "/work-reports": ["reports", "attendance", "tasks"],
    "/performance-report": ["reports", "attendance", "tasks"],
    "/invoices": "invoices",
    "/quotations": "quotations",
    "/proposals": "proposals",
    "/purchase-orders": ["purchaseOrders", "purchase_orders"],
    "/expenses": ["expenses", "finance"],
    "/vendors": ["vendors", "team", "finance"],
    "/payroll": ["payroll", "attendance", "finance"],
    "/excel-reports": ["excelReports", "reports", "finance"],
    "/settings": "settings",
    "/users": ["team", "users"],
    "/notifications": null,
  };

  const filteredNavGroups = navGroups.map(group => {
    const filteredItems = group.items.filter(item => {
      const required = PATH_MODULE_MAP[item.href];

      if (isSuperAdmin) return true;
      if (required === null) return true;
      if (Array.isArray(required)) return required.some(m => hasModuleAccess(user, m));
      return hasModuleAccess(user, required);
    });

    return { ...group, items: filteredItems };
  }).filter(group => group.items.length > 0);

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Sidebar */}
      <aside className="w-60 shrink-0 flex flex-col border-r border-sidebar-border bg-sidebar overflow-y-auto">
        {/* Logo */}
        <div className="h-14 flex items-center px-4 border-b border-sidebar-border shrink-0">
          <CompanyLogo variant="sidebar" size={36} />
        </div>

        {/* Nav */}
        <nav className="flex-1 py-3 px-2 space-y-5">
          {filteredNavGroups.map((group) => (
            <div key={group.label}>
              <p className="px-2 mb-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/70">
                {group.label}
              </p>
              <div className="space-y-0.5">
                {group.items.map((item) => {
                  const isActive = location === item.href || location.startsWith(item.href + "/") || location.startsWith(item.href + "?");
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      data-testid={`nav-${item.href.replace("/", "")}`}
                      className={cn(
                        "flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-sm font-medium transition-all duration-150 group",
                        isActive
                          ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-sm"
                          : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
                      )}
                    >
                      <span className={cn(isActive ? "text-current" : "text-muted-foreground group-hover:text-current")}>
                        {item.icon}
                      </span>
                      {item.label}
                      {isActive && <ChevronRight className="h-3 w-3 ml-auto opacity-60" />}
                    </Link>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>

        {/* User footer */}
        <div className="border-t border-sidebar-border p-3 shrink-0">
          <DropdownMenu>
            <DropdownMenuTrigger className="w-full flex items-center gap-2.5 rounded-lg px-2 py-2 hover:bg-sidebar-accent transition-colors">
              <Avatar className="h-7 w-7 shrink-0">
                <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">
                  {initials}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1 text-left min-w-0">
                <p className="text-sm font-medium text-sidebar-foreground truncate">{user?.name}</p>
                <p className="text-[10px] text-muted-foreground truncate">{user?.email}</p>
              </div>
            </DropdownMenuTrigger>
            <DropdownMenuContent side="top" align="start" className="w-48">
              <DropdownMenuItem onClick={toggleTheme}>
                {theme === "light" ? <Moon className="h-4 w-4 mr-2" /> : <Sun className="h-4 w-4 mr-2" />}
                {theme === "light" ? "Dark mode" : "Light mode"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={handleLogout} className="text-destructive focus:text-destructive">
                <LogOut className="h-4 w-4 mr-2" />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </aside>

      {/* Main content */}
      <main className="flex-1 overflow-y-auto bg-background flex flex-col">
        {/* Top Header Bar */}
        <header className="h-14 border-b border-border px-6 flex items-center justify-between shrink-0 bg-card/40 backdrop-blur-xs">
          <div className="flex items-center gap-3">
            <span className="capitalize text-xs font-semibold text-foreground/80">{location.replace("/", "") || "dashboard"}</span>
            <button
              onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))}
              className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-border/80 bg-background/50 hover:bg-muted text-xs text-muted-foreground transition-all cursor-pointer shadow-2xs"
            >
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Quick search...</span>
              <kbd className="font-mono text-[10px] bg-muted px-1.5 py-0.5 rounded border border-border">Ctrl K</kbd>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <NotificationsPopover />
            <Button variant="ghost" size="icon" onClick={toggleTheme} className="h-9 w-9 rounded-lg">
              {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </Button>
          </div>
        </header>

        <CommandPalette />

        <div className="flex-1">
          {children}
        </div>
      </main>
    </div>
  );
}
