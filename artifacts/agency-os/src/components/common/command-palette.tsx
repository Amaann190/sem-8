import { useEffect, useMemo, useState } from "react";
import { useLocation } from "wouter";
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandSeparator,
} from "@/components/ui/command";
import { useAuth } from "@/App";
import { NAV_ICONS } from "@/components/layout/nav-icons";
import { buildNav, shellMode } from "@/lib/route-registry";
import { cn } from "@/lib/utils";

/** Dispatch this on `window` to open the palette (the top bar's "Quick search" button does). */
export const OPEN_COMMAND_PALETTE_EVENT = "aos:open-command-palette";

/**
 * The one command palette (Ctrl/Cmd+K). Its entries are the sidebar's pages from the route registry, so a user
 * only ever sees pages they may open, and employees jump to their own portal's pages.
 */
export function GlobalCommandPalette() {
  const [open, setOpen] = useState(false);
  const [location, navigate] = useLocation();
  const { user } = useAuth();

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.key === "k" || e.key === "K") && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    const openFromButton = () => setOpen(true);
    document.addEventListener("keydown", down);
    window.addEventListener(OPEN_COMMAND_PALETTE_EVENT, openFromButton);
    return () => {
      document.removeEventListener("keydown", down);
      window.removeEventListener(OPEN_COMMAND_PALETTE_EVENT, openFromButton);
    };
  }, []);

  const mode = shellMode(user, location);
  const groups = useMemo(() => buildNav(user, mode), [user, mode]);

  const go = (path: string) => {
    setOpen(false);
    navigate(path);
  };

  return (
    <CommandDialog open={open} onOpenChange={setOpen}>
      <CommandInput placeholder="Type a command or jump to page... (Ctrl+K)" />
      <CommandList>
        <CommandEmpty>No matching pages or actions found.</CommandEmpty>
        {groups.map((group, index) => (
          <div key={group.id}>
            {index > 0 && <CommandSeparator />}
            <CommandGroup heading={group.label}>
              {group.items.map((item) => {
                const Icon = NAV_ICONS[item.icon];
                return (
                  <CommandItem key={item.path} value={`${item.label} ${group.label}`} onSelect={() => go(item.path)}>
                    <Icon className={cn("mr-2 h-4 w-4 text-muted-foreground", item.iconClass)} />
                    <span>{item.label}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </div>
        ))}
      </CommandList>
    </CommandDialog>
  );
}
