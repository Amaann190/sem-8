import { useMemo } from "react";
import { Link, useLocation } from "wouter";
import { LogOut, Moon, Search, Sun, User as UserIcon, ChevronRight } from "lucide-react";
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

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {/* Sidebar */}
      <aside className="w-60 shrink-0 flex flex-col border-r border-sidebar-border bg-sidebar overflow-y-auto">
        <div className="h-14 flex items-center px-4 border-b border-sidebar-border shrink-0">
          <CompanyLogo variant="sidebar" size={36} />
        </div>

        <nav className="flex-1 py-3 px-2 space-y-5">
          {groups.map((group) => (
            <div key={group.id}>
              <p className="px-2 mb-1 text-[10px] font-semibold uppercase tracking-widest text-muted-foreground/70">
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
                      data-testid={employee ? `emp-nav-${item.path.replace("/employee/", "")}` : `nav-${item.path.replace("/", "")}`}
                      className={cn(
                        "flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-sm font-medium transition-all duration-150 group",
                        isActive
                          ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-sm"
                          : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                      )}
                    >
                      <span className={cn(isActive ? "text-current" : "text-muted-foreground group-hover:text-current")}>
                        <Icon className={cn("h-4 w-4", item.iconClass)} />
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
                <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">{initials}</AvatarFallback>
              </Avatar>
              <div className="flex-1 text-left min-w-0">
                <p className="text-sm font-medium text-sidebar-foreground truncate">{user?.name}</p>
                <p className="text-[10px] text-muted-foreground truncate">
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
      </aside>

      {/* Main content */}
      <main className="flex-1 overflow-y-auto bg-background flex flex-col">
        <header className="h-14 border-b border-border px-6 flex items-center justify-between shrink-0 bg-card/40 backdrop-blur-xs">
          <div className="flex items-center gap-3">
            {employee ? (
              <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
                <span>Portal</span>
                <span>/</span>
                <span className="font-semibold text-foreground">{pageLabel(location)}</span>
              </div>
            ) : (
              <span className="text-xs font-semibold text-foreground/80">{pageLabel(location)}</span>
            )}
            <button
              type="button"
              onClick={() => window.dispatchEvent(new Event(OPEN_COMMAND_PALETTE_EVENT))}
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

        <GlobalCommandPalette />

        <div className="flex-1">{children}</div>
      </main>
    </div>
  );
}
