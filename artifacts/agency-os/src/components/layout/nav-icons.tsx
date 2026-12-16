import type { ComponentType } from "react";
import {
  LayoutDashboard, Users, TrendingUp, FolderKanban, CheckSquare, Calendar, CalendarDays, Receipt, FileText,
  ShoppingCart, ClipboardList, Clock, Umbrella, UserCog, Settings, Bell, User, Flame, Sheet, BarChart3, Wallet,
  ShieldCheck, Lightbulb, Sparkles, FileCheck,
} from "lucide-react";
import type { NavIconKey } from "@/lib/route-registry";

/** Icon component for each registry icon key (the registry itself stays free of React). */
export const NAV_ICONS: Record<NavIconKey, ComponentType<{ className?: string }>> = {
  dashboard: LayoutDashboard,
  sparkles: Sparkles,
  report: BarChart3,
  users: Users,
  trending: TrendingUp,
  folder: FolderKanban,
  check: CheckSquare,
  calendarDays: CalendarDays,
  calendar: Calendar,
  flame: Flame,
  receipt: Receipt,
  file: FileText,
  cart: ShoppingCart,
  wallet: Wallet,
  clipboard: ClipboardList,
  sheet: Sheet,
  clock: Clock,
  umbrella: Umbrella,
  shield: ShieldCheck,
  userCog: UserCog,
  settings: Settings,
  bell: Bell,
  user: User,
  lightbulb: Lightbulb,
  fileCheck: FileCheck,
};
