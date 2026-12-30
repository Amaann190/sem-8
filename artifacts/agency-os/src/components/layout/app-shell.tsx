import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { LogOut, Menu, Moon, Search, Sun, User as UserIcon, ChevronRight } from "lucide-react";
import { useAuth, useTheme } from "@/App";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { NotificationsPopover } from "@/components/common/NotificationsPopover";
import { CompanyLogo } from "@/components/common/CompanyLogo";
import { GlobalCommandPalette, OPEN_COMMAND_PALETTE_EVENT } from "@/components/common/command-palette";
import { NAV_ICONS } from "@/components/layout/nav-icons";
import { buildNav, pageLabel, shellMode } from "@/lib/route-registry";
import { cn } from "@/lib/utils";

/**
 * The one signed-in shell: sidebar, top bar and command palette around the current page.
 *
 * It replaces the two near-identical layouts (admin and employee). It is mounted once above the page switch, so
 * moving between pages never remounts the sidebar, the notification poller or the palette. The sidebar is built
 * from the route registry and filtered by what the user may open.
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [location, navigate] = useLocation();

  const mode = shellMode(user, location);
  const employee = mode === "employee";
  const groups = useMemo(() => buildNav(user, mode), [user, mode]);

  const handleLogout = () => {
    void logout();
    navigate("/login");
  };

  const initials = user?.name
    ? user.name.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2)
    : employee ? "E" : "U";

  // Each page sets its own browser-tab title (screen readers announce it on navigation).
  const label = pageLabel(location);
  useEffect(() => {
    document.title = `${label} | Agency OS`;
  }, [label]);

  const [navOpen, setNavOpen] = useState(false);
  // The drawer closes whenever the route changes (a link tap, the command palette, back/forward).
  useEffect(() => {
    setNavOpen(false);
  }, [location]);

  // The sidebar body is shared by the desktop column (md and up) and the mobile drawer.
  const sidebarBody = (
    <>
      <div className="h-14 flex items-center px-4 border-b border-sidebar-border shrink-0">
        <CompanyLogo variant="sidebar" size={36} />
      </div>

      <nav aria-label="Main navigation" className="flex-1 py-3 px-2 space-y-5 overflow-y-auto">
        {groups.map((group) => (
          <div key={group.id}>
            <p className="px-2 mb-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">
              {group.label}
            </p>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const isActive =
                  location === item.path || location.startsWith(item.path + "/") || location.startsWith(item.path + "?");
                const Icon = NAV_ICONS[item.icon];
                return (
                  <Link
                    key={item.path}
                    href={item.path}
                    aria-current={isActive ? "page" : undefined}
                    data-testid={employee ? `emp-nav-${item.path.replace("/employee/", "")}` : `nav-${item.path.replace("/", "")}`}
                    className={cn(
                      "flex items-center gap-2.5 px-2.5 py-2.5 md:py-1.5 min-h-10 md:min-h-0 rounded-lg text-sm font-medium transition-all duration-150 group outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isActive
                        ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-sm"
                        : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                    )}
                  >
                    <span className={cn(isActive ? "text-current" : "text-muted-foreground group-hover:text-current")}>
                      <Icon className={cn("h-4 w-4", item.iconClass)} />
                    </span>
                    {item.label}
                    {isActive && <ChevronRight className="h-3 w-3 ml-auto opacity-60" aria-hidden="true" />}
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
          <DropdownMenuTrigger
            aria-label="Account menu"
            className="w-full flex items-center gap-2.5 rounded-lg px-2 py-2 min-h-10 hover:bg-sidebar-accent transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Avatar className="h-7 w-7 shrink-0">
              <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">{initials}</AvatarFallback>
            </Avatar>
            <div className="flex-1 text-left min-w-0">
              <p className="text-sm font-medium text-sidebar-foreground truncate">{user?.name}</p>
              <p className="text-xs text-muted-foreground truncate">
                {employee ? user?.systemRole || "Employee" : user?.email}
              </p>
            </div>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top" align="start" className="w-48">
            {employee && (
              <DropdownMenuItem onClick={() => navigate("/employee/profile")}>
                <UserIcon className="h-4 w-4 mr-2" />
                Profile Settings
              </DropdownMenuItem>
            )}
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
    </>
  );

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[100] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      {/* Desktop sidebar (md and up) */}
      <aside className="hidden md:flex w-60 shrink-0 flex-col border-r border-sidebar-border bg-sidebar overflow-y-auto">
        {sidebarBody}
      </aside>

      {/* Mobile navigation drawer (below md) */}
      <Sheet open={navOpen} onOpenChange={setNavOpen}>
        <SheetContent side="left" className="w-72 max-w-[85vw] p-0 gap-0 bg-sidebar md:hidden">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">Pages you can open</SheetDescription>
          {sidebarBody}
        </SheetContent>
      </Sheet>

      {/* Main content */}
      <main id="main-content" tabIndex={-1} className="flex-1 min-w-0 overflow-x-hidden overflow-y-auto bg-background flex flex-col outline-none">
        <header className="h-14 border-b border-border px-3 sm:px-6 flex items-center justify-between gap-2 shrink-0 bg-card/40 backdrop-blur-xs">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Open navigation menu"
              onClick={() => setNavOpen(true)}
              className="md:hidden size-10 shrink-0"
            >
              <Menu className="h-5 w-5" />
            </Button>
            {employee ? (
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground min-w-0">
                <span className="hidden sm:inline">Portal</span>
                <span className="hidden sm:inline">/</span>
                <span className="font-semibold text-foreground truncate">{pageLabel(location)}</span>
              </div>
            ) : (
              <span className="text-xs font-semibold text-foreground/80 truncate">{pageLabel(location)}</span>
            )}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT))}
              className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1 rounded-md border border-border/80 bg-background/50 hover:bg-muted text-xs text-muted-foreground transition-all cursor-pointer shadow-2xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Search className="h-3.5 w-3.5 text-muted-foreground" />
              <span>Quick search...</span>
              <kbd className="font-mono text-xs bg-muted px-1.5 py-0.5 rounded border border-border">Ctrl K</kbd>
            </button>
          </div>
          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <Button
              variant="ghost"
              size="icon"
              aria-label="Search pages"
              onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT))}
              className="sm:hidden size-10 rounded-lg"
            >
              <Search className="h-4 w-4" />
            </Button>
            <NotificationsPopover />
            <Button
              variant="ghost"
              size="icon"
              aria-label={theme === "light" ? "Switch to dark mode" : "Switch to light mode"}
              onClick={toggleTheme}
              className="size-10 md:size-9 rounded-lg"
            >
              {theme === "light" ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </Button>
          </div>
        </header>

        <GlobalCommandPalette />

        <div className="flex-1">{children}</div>
      </main>
    </div>
  );
}
