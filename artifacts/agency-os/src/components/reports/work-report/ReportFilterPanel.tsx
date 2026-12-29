import { Archive, AlertTriangle, CheckCircle2, Clock, FileText, Search, UserCheck } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

export type ReportTab = "all" | "my" | "pending" | "changes" | "approved" | "archived";

type TabDef = {
  value: ReportTab;
  label: string;
  icon: React.ElementType;
  iconTone: string;
  /** Show a count pill with this colour. */
  pill?: { count: number; className: string };
};

export function ReportFilterPanel({
  activeTab,
  searchQuery,
  onSearchChange,
  pendingCount,
  needsChangesCount,
}: {
  activeTab: string;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  pendingCount: number;
  needsChangesCount: number;
}) {
  const tabs: TabDef[] = [
    { value: "all", label: "All Reports", icon: FileText, iconTone: "" },
    { value: "my", label: "My Reports", icon: UserCheck, iconTone: "" },
    { value: "pending", label: "Pending Review", icon: Clock, iconTone: "text-blue-600 dark:text-blue-400", pill: { count: pendingCount, className: "bg-blue-600" } },
    { value: "changes", label: "Needs Changes", icon: AlertTriangle, iconTone: "text-amber-700 dark:text-amber-400", pill: { count: needsChangesCount, className: "bg-amber-700" } },
    { value: "approved", label: "Approved", icon: CheckCircle2, iconTone: "text-emerald-700 dark:text-emerald-400" },
    { value: "archived", label: "Archived", icon: Archive, iconTone: "text-slate-600 dark:text-slate-400" },
  ];

  return (
    <div className="w-full md:w-64 lg:w-72 shrink-0 space-y-4 bg-card border border-border rounded-xl p-4 shadow-xs">
      <div>
        <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground px-1 mb-2">Filter Reports</p>
        <TabsList className="flex flex-col h-auto bg-transparent p-0 space-y-1 w-full">
          {tabs.map((tab) => {
            const active = activeTab === tab.value;
            const Icon = tab.icon;
            return (
              <TabsTrigger
                key={tab.value}
                value={tab.value}
                className={cn(
                  "w-full text-xs font-medium px-3 py-2 rounded-lg transition-all",
                  tab.pill ? "justify-between" : "justify-start",
                  active ? "bg-primary/15 text-primary font-semibold shadow-2xs" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {tab.pill ? (
                  <>
                    <span className="flex items-center gap-2">
                      <Icon className={cn("h-4 w-4 shrink-0", tab.iconTone)} />
                      {tab.label}
                    </span>
                    {tab.pill.count > 0 && (
                      <span className={cn("px-1.5 py-0.5 rounded-full text-white text-xs font-bold", tab.pill.className)}>{tab.pill.count}</span>
                    )}
                  </>
                ) : (
                  <>
                    <Icon className={cn("h-4 w-4 mr-2 shrink-0", tab.iconTone || (active ? "text-primary" : "text-muted-foreground"))} />
                    {tab.label}
                  </>
                )}
              </TabsTrigger>
            );
          })}
        </TabsList>
      </div>

      <Field label="Search Reports" labelClassName="text-xs font-bold uppercase tracking-wider text-muted-foreground block px-1" className="pt-3 border-t border-border/60">
        <div className="relative w-full">
          <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
          <Input
            placeholder="Search reports or staff..."
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            className="pl-8 h-8 text-xs bg-background"
          />
        </div>
      </Field>
    </div>
  );
}
