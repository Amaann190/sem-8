import { useEffect, useState } from "react";
import {
  useGetSettings,
  useUpdateSettings,
  getGetSettingsQueryKey,
} from "@workspace/api-client-react";
import type { AgencySettingsUpdate } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useAuth, useTheme } from "@/App";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Building2, Palette, ShieldAlert, BadgeIndianRupee, Sun, Moon,
  Shield, Plug, Bell, Lock, Key, Clock,
  Sparkles, Check
} from "lucide-react";
import { useForm, Controller } from "react-hook-form";
import { CompanyLogo } from "@/components/common/CompanyLogo";
import { UserAccessManagement } from "@/components/UserAccessManagement";
import { canManageModule } from "@/lib/permissions";
import { CompanyDetailsForm } from "@/components/common/company-details-form";
import { CURRENCIES, currencyOptionLabel } from "@/lib/currencies";
import { serverMessage } from "@/lib/server-error";
import { LoadErrorState } from "@/components/dashboard/load-error-state";

/** `agency_settings.working_days` is a comma list of weekday numbers, 0 = Sunday ... 6 = Saturday. */
type SettingsForm = AgencySettingsUpdate & { workingDays?: string };
const WEEKDAYS: Array<{ value: number; label: string }> = [
  { value: 1, label: "Mon" }, { value: 2, label: "Tue" }, { value: 3, label: "Wed" }, { value: 4, label: "Thu" },
  { value: 5, label: "Fri" }, { value: 6, label: "Sat" }, { value: 0, label: "Sun" },
];
const DEFAULT_WORKING_DAYS = [1, 2, 3, 4, 5];

function parseWorkingDays(csv: unknown): number[] {
  const days = String(csv ?? "")
    .split(",")
    .map((x) => Number.parseInt(x.trim(), 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  const unique = Array.from(new Set(days));
  return unique.length > 0 ? unique : DEFAULT_WORKING_DAYS;
}

export default function SettingsPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const { data: settings, isLoading, isError: settingsError, error: settingsErr, refetch: refetchSettings } = useGetSettings();

  const isSuperAdmin = user?.systemRole === "SUPER_ADMIN";
  const canUpdateSettings = canManageModule(user, "settings");

  const updateMutation = useUpdateSettings({
    mutation: {
      onSuccess: () => {
        toast.success("Settings updated successfully");
        qc.invalidateQueries({ queryKey: getGetSettingsQueryKey() });
      },
      onError: (err: unknown) => {
        toast.error(serverMessage(err, "Failed to update settings"));
      },
    },
  });

  const { register, handleSubmit, control, reset, formState: { errors } } = useForm<AgencySettingsUpdate>();
  const [workingDays, setWorkingDays] = useState<number[]>(DEFAULT_WORKING_DAYS);

  useEffect(() => {
    if (settings) {
      setWorkingDays(parseWorkingDays((settings as { workingDays?: string | null }).workingDays));
      reset({
        agencyName: settings.agencyName,
        email: settings.email ?? "",
        phone: settings.phone ?? "",
        address: settings.address ?? "",
        website: settings.website ?? "",
        primaryColor: settings.primaryColor ?? "#6366f1",
        currency: settings.currency ?? "INR",
        taxLabel: settings.taxLabel ?? "GST",
        taxPercent: settings.taxPercent ?? 18,
        workDayStart: settings.workDayStart ?? "09:00",
        workDayEnd: settings.workDayEnd ?? "18:00",
        gracePeriodMin: settings.gracePeriodMin ?? 30,
        halfDayCutoffTime: settings.halfDayCutoffTime ?? "12:00",
        absentCutoffTime: settings.absentCutoffTime ?? "11:00",
      });
    }
  }, [settings, reset]);

  const onSubmit = (formData: AgencySettingsUpdate) => {
    if (!canUpdateSettings) {
      toast.error("Only users with the Settings section enabled can update settings.");
      return;
    }
    if (workingDays.length === 0) {
      toast.error("Select at least one working weekday.");
      return;
    }
    if (updateMutation.isPending) return;
    const data: SettingsForm = { ...formData, workingDays: [...workingDays].sort((a, b) => a - b).join(",") };
    // An empty tax percent means "leave unchanged", not 0 (a 0% default would zero the tax on new documents).
    const rawTax = String(formData.taxPercent ?? "").trim();
    if (rawTax === "") delete data.taxPercent;
    else data.taxPercent = Number(rawTax);
    const rawGrace = String(formData.gracePeriodMin ?? "").trim();
    if (rawGrace === "") delete data.gracePeriodMin;
    else data.gracePeriodMin = Number(rawGrace);
    updateMutation.mutate({ data });
  };

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto space-y-6 animated-fade-in">
      {/* Header & Main Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-border">
        <div>
          <h1 className="text-2xl font-bold font-heading tracking-tight">System Settings</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            Configure agency credentials, brand aesthetic, tax rules, and operational integrations
          </p>
        </div>
      </div>

      {settingsError && !settings ? (
        <LoadErrorState title="Could not load settings" error={settingsErr} onRetry={() => void refetchSettings()} />
      ) : isLoading ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-3 space-y-2">
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
            <Skeleton className="h-10 w-full rounded-lg" />
          </div>
          <div className="lg:col-span-9">
            <Skeleton className="h-80 w-full rounded-xl" />
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit(onSubmit)} className="space-y-6">
          <Tabs defaultValue="general" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            
            {/* Vertical Navigation Sidebar */}
            <div className="lg:col-span-3 w-full shrink-0 space-y-2">
              <div className="text-xs font-bold text-muted-foreground uppercase tracking-wider px-2 hidden lg:block">
                Settings Menu
              </div>
              <TabsList className="flex flex-row lg:flex-col h-auto w-full bg-card border border-border/80 rounded-xl p-1.5 shrink-0 space-y-0 lg:space-y-1 overflow-x-auto lg:overflow-x-visible justify-start gap-1 lg:gap-0 scrollbar-none shadow-2xs">
                
                <TabsTrigger
                  value="general"
                  className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                  data-testid="tab-general"
                >
                  <Building2 className="h-4 w-4 shrink-0" />
                  <div className="hidden lg:block text-left truncate">
                    <div className="font-semibold text-xs leading-none">General</div>
                    <div className="text-xs opacity-80 font-normal mt-1 truncate">Profile & work schedule</div>
                  </div>
                  <span className="lg:hidden whitespace-nowrap">General</span>
                </TabsTrigger>

                <TabsTrigger
                  value="branding"
                  className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                  data-testid="tab-branding"
                >
                  <Palette className="h-4 w-4 shrink-0" />
                  <div className="hidden lg:block text-left truncate">
                    <div className="font-semibold text-xs leading-none">Branding & Theme</div>
                    <div className="text-xs opacity-80 font-normal mt-1 truncate">Colors, logo & dark mode</div>
                  </div>
                  <span className="lg:hidden whitespace-nowrap">Branding</span>
                </TabsTrigger>

                <TabsTrigger
                  value="financials"
                  className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                  data-testid="tab-financials"
                >
                  <BadgeIndianRupee className="h-4 w-4 shrink-0" />
                  <div className="hidden lg:block text-left truncate">
                    <div className="font-semibold text-xs leading-none">Taxes & Currency</div>
                    <div className="text-xs opacity-80 font-normal mt-1 truncate">Default GST & currencies</div>
                  </div>
                  <span className="lg:hidden whitespace-nowrap">Taxes & Currency</span>
                </TabsTrigger>

                <TabsTrigger
                  value="company"
                  className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                  data-testid="tab-company"
                >
                  <Building2 className="h-4 w-4 shrink-0" />
                  <div className="hidden lg:block text-left truncate">
                    <div className="font-semibold text-xs leading-none">Company Details</div>
                    <div className="text-xs opacity-80 font-normal mt-1 truncate">GSTIN, address & bank for invoices</div>
                  </div>
                  <span className="lg:hidden whitespace-nowrap">Company</span>
                </TabsTrigger>

                <TabsTrigger
                  value="security"
                  className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                  data-testid="tab-security"
                >
                  <Shield className="h-4 w-4 shrink-0" />
                  <div className="hidden lg:block text-left truncate">
                    <div className="font-semibold text-xs leading-none">Security & Access</div>
                    <div className="text-xs opacity-80 font-normal mt-1 truncate">Session rules & permissions</div>
                  </div>
                  <span className="lg:hidden whitespace-nowrap">Security</span>
                </TabsTrigger>

                <TabsTrigger
                  value="integrations"
                  className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                  data-testid="tab-integrations"
                >
                  <Plug className="h-4 w-4 shrink-0" />
                  <div className="hidden lg:block text-left truncate">
                    <div className="font-semibold text-xs leading-none">Integrations</div>
                    <div className="text-xs opacity-80 font-normal mt-1 truncate">Social API & AI Copilot</div>
                  </div>
                  <span className="lg:hidden whitespace-nowrap">Integrations</span>
                </TabsTrigger>

                {isSuperAdmin && (
                  <TabsTrigger
                    value="access"
                    className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                    data-testid="tab-user-access"
                  >
                    <Shield className="h-4 w-4 shrink-0 text-amber-700 dark:text-amber-400" />
                    <div className="hidden lg:block text-left truncate">
                      <div className="font-semibold text-xs leading-none">User Access Management</div>
                      <div className="text-xs opacity-80 font-normal mt-1 truncate">Delegated admin & permissions</div>
                    </div>
                    <span className="lg:hidden whitespace-nowrap">User Access</span>
                  </TabsTrigger>
                )}

                <TabsTrigger
                  value="notifications"
                  className="justify-start gap-3 px-3 py-2.5 w-full text-left rounded-lg text-xs lg:text-sm font-medium transition-all data-[state=active]:bg-primary data-[state=active]:text-primary-foreground data-[state=active]:shadow-xs hover:bg-muted/60"
                  data-testid="tab-notifications"
                >
                  <Bell className="h-4 w-4 shrink-0" />
                  <div className="hidden lg:block text-left truncate">
                    <div className="font-semibold text-xs leading-none">Notifications</div>
                    <div className="text-xs opacity-80 font-normal mt-1 truncate">Alert preferences</div>
                  </div>
                  <span className="lg:hidden whitespace-nowrap">Notifications</span>
                </TabsTrigger>
              </TabsList>
            </div>

            {/* Selected Content Area */}
            <div className="lg:col-span-9 w-full min-w-0 space-y-6">

              {/* General Section */}
              <TabsContent value="general" className="mt-0 space-y-6">
                <Card className="shadow-xs border border-border">
                  <CardHeader className="pb-4">
                    <CardTitle className="text-base font-semibold flex items-center gap-2">
                      <Building2 className="h-4 w-4 text-primary" /> Agency Profile & Details
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Update your primary contact information, business address, and standard operating hours.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <Label className="text-xs font-medium">Agency Name *</Label>
                        <Input aria-label="Agency Name"
                          {...register("agencyName", { required: "Required", validate: (v) => String(v ?? "").trim().length > 0 || "Required" })}
                          aria-invalid={!!errors.agencyName}
                          disabled={!canUpdateSettings}
                          placeholder="AGENCY OS"
                          data-testid="agency-name-input"
                          className="h-10"
                        />
                        {errors.agencyName && <p className="text-xs text-destructive">{errors.agencyName.message}</p>}
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs font-medium">Website URL</Label>
                        <Input aria-label="Website URL"
                          {...register("website")}
                          disabled={!canUpdateSettings}
                          placeholder="https://AGENCYOS.com"
                          data-testid="agency-website-input"
                          className="h-10"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <Label className="text-xs font-medium">Contact Email</Label>
                        <Input aria-label="Contact Email"
                          {...register("email")}
                          disabled={!canUpdateSettings}
                          type="email"
                          placeholder="hello@AGENCYOS.com"
                          data-testid="agency-email-input"
                          className="h-10"
                        />
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs font-medium">Contact Phone</Label>
                        <Input aria-label="Contact Phone"
                          {...register("phone")}
                          disabled={!canUpdateSettings}
                          placeholder="+91 98765 43210"
                          data-testid="agency-phone-input"
                          className="h-10"
                        />
                      </div>
                    </div>

                    <div className="space-y-2">
                      <Label className="text-xs font-medium">Business Address</Label>
                      <Input aria-label="Business Address"
                        {...register("address")}
                        disabled={!canUpdateSettings}
                        placeholder="123 Creative Studio, Bangalore, India"
                        data-testid="agency-address-input"
                        className="h-10"
                      />
                    </div>

                    <div className="border-t border-border pt-6 space-y-4">
                      <div>
                        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Operating Schedule</h4>
                        <p className="text-xs text-muted-foreground">Set standard daily work hours for check-ins and task SLA calculations.</p>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                        <div className="space-y-2">
                          <Label className="text-xs font-medium">Work Day Start Time</Label>
                          <Input aria-label="Work Day Start Time"
                            {...register("workDayStart")}
                            disabled={!canUpdateSettings}
                            type="time"
                            data-testid="agency-work-start"
                            className="h-10"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs font-medium">Work Day End Time</Label>
                          <Input aria-label="Work Day End Time"
                            {...register("workDayEnd")}
                            disabled={!canUpdateSettings}
                            type="time"
                            data-testid="agency-work-end"
                            className="h-10"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        <div className="space-y-2">
                          <Label className="text-xs font-medium">Late Grace Period (minutes)</Label>
                          <Input aria-label="Late Grace Period (minutes)"
                            {...register("gracePeriodMin", {
                              validate: (v) => {
                                const t = String(v ?? "").trim();
                                if (t === "") return true;
                                const n = Number(t);
                                return (Number.isInteger(n) && n >= 0 && n <= 480) || "Enter whole minutes from 0 to 480";
                              },
                            })}
                            disabled={!canUpdateSettings}
                            type="number"
                            min={0}
                            max={480}
                            aria-invalid={!!errors.gracePeriodMin}
                            data-testid="agency-grace-period"
                            className="h-10"
                          />
                          <p className="text-xs text-muted-foreground">Check-ins after start time plus this many minutes are marked Late.</p>
                          {errors.gracePeriodMin && <p className="text-xs text-destructive">{errors.gracePeriodMin.message}</p>}
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs font-medium">Half-Day Cutoff</Label>
                          <Input aria-label="Half-Day Cutoff"
                            {...register("halfDayCutoffTime")}
                            disabled={!canUpdateSettings}
                            type="time"
                            data-testid="agency-half-day-cutoff"
                            className="h-10"
                          />
                          <p className="text-xs text-muted-foreground">Check-ins after this time count as a half day.</p>
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs font-medium">Mark-Absent Cutoff</Label>
                          <Input aria-label="Mark-Absent Cutoff"
                            {...register("absentCutoffTime")}
                            disabled={!canUpdateSettings}
                            type="time"
                            data-testid="agency-absent-cutoff"
                            className="h-10"
                          />
                          <p className="text-xs text-muted-foreground">Absent can only be marked for today after this time (IST).</p>
                        </div>
                      </div>
                      <div className="space-y-2">
                        <Label className="text-xs font-medium">Working Weekdays</Label>
                        <div className="flex flex-wrap gap-2" role="group" aria-label="Working weekdays">
                          {WEEKDAYS.map((d) => {
                            const checked = workingDays.includes(d.value);
                            return (
                              <label
                                key={d.value}
                                className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
                                  checked ? "border-primary/50 bg-primary/5" : "border-border"
                                } ${canUpdateSettings ? "cursor-pointer" : "opacity-60"}`}
                              >
                                <Checkbox
                                  checked={checked}
                                  disabled={!canUpdateSettings}
                                  onCheckedChange={(v) =>
                                    setWorkingDays((prev) => (v ? Array.from(new Set([...prev, d.value])) : prev.filter((x) => x !== d.value)))
                                  }
                                  data-testid={`working-day-${d.value}`}
                                />
                                {d.label}
                              </label>
                            );
                          })}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          Payroll divides monthly salary by the working days in the month (Mon–Fri by default). Holidays are
                          removed from the count. Changing this affects months that are not finalized yet.
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Branding Section */}
              <TabsContent value="branding" className="mt-0 space-y-6">
                <Card className="shadow-xs border border-border">
                  <CardHeader className="pb-4">
                    <CardTitle className="text-base font-semibold flex items-center gap-2">
                      <Palette className="h-4 w-4 text-primary" /> Branding & System Theme
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Customize theme palettes, primary brand colors, and workspace visual marks.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    {/* Brand Color Picker */}
                    <div className="space-y-3">
                      <Label className="text-xs font-medium">Brand Accent Color</Label>
                      <p className="text-xs text-muted-foreground">Saved with your settings, but not yet applied to the app theme or printed documents.</p>
                      <div className="flex flex-wrap items-center gap-4 p-4 rounded-xl border border-border bg-muted/20">
                        <Input aria-label="Brand Accent Color"
                          {...register("primaryColor")}
                          disabled={!canUpdateSettings}
                          type="color"
                          className="w-12 h-10 p-1 border rounded-lg cursor-pointer shrink-0"
                          data-testid="agency-color-picker"
                        />
                        <Controller
                          control={control}
                          name="primaryColor"
                          render={({ field }) => (
                            <div className="flex items-center gap-2">
                              <span className="text-xs font-mono font-medium bg-background px-2.5 py-1 rounded-md border text-muted-foreground">
                                {field.value || "#6366f1"}
                              </span>
                              <div className="flex gap-2 ml-2">
                                {["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444"].map((color) => (
                                  <button
                                    key={color}
                                    type="button"
                                    disabled={!canUpdateSettings}
                                    onClick={() => field.onChange(color)}
                                    className={`w-7 h-7 rounded-full border border-border transition-all hover:scale-110 flex items-center justify-center ${field.value === color ? "ring-2 ring-primary ring-offset-2" : ""}`}
                                    style={{ backgroundColor: color }}
                                  >
                                    {field.value === color && <Check className="h-3 w-3 text-white drop-shadow-xs" />}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        />
                      </div>
                    </div>

                    {/* Dark/Light Mode */}
                    <div className="border-t border-border pt-6 space-y-3">
                      <div>
                        <Label className="text-xs font-medium">Workspace Theme Mode</Label>
                        <p className="text-xs text-muted-foreground">Switch between light and dark high-contrast dashboard interfaces.</p>
                      </div>
                      <div className="flex items-center gap-3 pt-1">
                        <Button
                          type="button"
                          variant={theme === "light" ? "default" : "outline"}
                          onClick={theme === "dark" ? toggleTheme : undefined}
                          className="gap-2 h-9 px-4"
                          data-testid="light-theme-btn"
                        >
                          <Sun className="h-4 w-4 text-amber-700 dark:text-amber-400" /> Light Theme
                        </Button>
                        <Button
                          type="button"
                          variant={theme === "dark" ? "default" : "outline"}
                          onClick={theme === "light" ? toggleTheme : undefined}
                          className="gap-2 h-9 px-4"
                          data-testid="dark-theme-btn"
                        >
                          <Moon className="h-4 w-4 text-indigo-600 dark:text-indigo-400" /> Dark Theme
                        </Button>
                      </div>
                    </div>

                    {/* Agency Logo Asset */}
                    <div className="border-t border-border pt-6 space-y-3">
                      <Label className="text-xs font-medium">Official Agency Logo Mark</Label>
                      <div className="flex items-center gap-4 p-4 rounded-xl border border-border bg-muted/20">
                        <CompanyLogo variant="sidebar" size={48} />
                        <div>
                          <p className="text-sm font-semibold text-foreground">AGENCY OS Vector Mark</p>
                          <p className="text-xs text-muted-foreground">Used across Navigation Sidebar, Quotations, Invoices & Login Screen</p>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Financials Section */}
              <TabsContent value="financials" className="mt-0 space-y-6">
                <Card className="shadow-xs border border-border">
                  <CardHeader className="pb-4">
                    <CardTitle className="text-base font-semibold flex items-center gap-2">
                      <BadgeIndianRupee className="h-4 w-4 text-primary" /> Taxes & Billing Currency
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Set system-wide currency, tax labels, and default percentage rates for invoices and proposals.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                      <div className="space-y-2">
                        <Label className="text-xs font-medium">Primary Billing Currency</Label>
                        <Controller
                          control={control}
                          name="currency"
                          render={({ field }) => (
                            <Select
                              value={field.value}
                              onValueChange={field.onChange}
                              disabled={!canUpdateSettings}
                            >
                              <SelectTrigger aria-label="Select currency" data-testid="agency-currency-select" className="h-10">
                                <SelectValue placeholder="Select currency" />
                              </SelectTrigger>
                              <SelectContent>
                                {CURRENCIES.map((c) => (
                                  <SelectItem key={c.code} value={c.code}>{currencyOptionLabel(c)}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-2">
                          <Label className="text-xs font-medium">Tax Label</Label>
                          <Input aria-label="Tax Label"
                            {...register("taxLabel")}
                            disabled={!canUpdateSettings}
                            placeholder="GST"
                            data-testid="agency-tax-label"
                            className="h-10"
                          />
                        </div>
                        <div className="space-y-2">
                          <Label className="text-xs font-medium">Tax Percent (%)</Label>
                          <Input aria-label="Tax Percent (%)"
                            {...register("taxPercent", {
                              validate: (v) => {
                                const t = String(v ?? "").trim();
                                if (t === "") return true;
                                const n = Number(t);
                                return (Number.isFinite(n) && n >= 0 && n <= 100) || "Enter a percentage from 0 to 100";
                              },
                            })}
                            disabled={!canUpdateSettings}
                            type="number"
                            step="any"
                            aria-invalid={!!errors.taxPercent}
                            placeholder="18"
                            data-testid="agency-tax-percent"
                            className="h-10"
                          />
                          {errors.taxPercent && <p className="text-xs text-destructive">{errors.taxPercent.message}</p>}
                        </div>
                      </div>
                    </div>

                    <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-900/50 bg-amber-50/50 dark:bg-amber-950/20 text-xs space-y-1">
                      <p className="font-semibold text-amber-800 dark:text-amber-400 flex items-center gap-1.5">
                        <BadgeIndianRupee className="h-4 w-4 shrink-0" /> Tax Compliance Summary
                      </p>
                      <p className="text-amber-700/90 dark:text-amber-300/80">
                        All newly generated invoices automatically calculate CGST + SGST or IGST based on these settings. Tax percentage can be modified per invoice during draft creation.
                      </p>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Company (issuer) details used by every print and export */}
              <TabsContent value="company" className="mt-0 space-y-6">
                <CompanyDetailsForm canEdit={canUpdateSettings} />
              </TabsContent>

              {/* Security Section */}
              <TabsContent value="security" className="mt-0 space-y-6">
                <Card className="shadow-xs border border-border">
                  <CardHeader className="pb-4">
                    <CardTitle className="text-base font-semibold flex items-center gap-2">
                      <Shield className="h-4 w-4 text-primary" /> Security & Access Controls
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Manage session timeouts, authentication protocols, and workspace access restrictions.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    <div className="p-3 rounded-lg border bg-muted/20 text-xs text-muted-foreground space-y-1">
                      <p className="font-medium text-foreground">How sessions work</p>
                      <p>
                        Sign-in uses a short-lived access token that refreshes quietly in the background while you work, and a
                        sign-out ends it everywhere. The token lifetime is set on the server, so it is not editable here, and
                        there is no inactivity auto-logout setting yet.
                      </p>
                      <p>Attendance rules (late grace period, half-day and absent cutoffs) are on the General tab.</p>
                    </div>

                    <div className="border-t border-border pt-4 space-y-3">
                      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Access Control Status</h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                        <div className="p-3 rounded-lg border bg-muted/20 flex items-center justify-between">
                          <span className="text-muted-foreground flex items-center gap-2"><Lock className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" /> Role-Based Access (RBAC)</span>
                          <Badge variant="outline" className="text-xs bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40">Enforced</Badge>
                        </div>
                        <div className="p-3 rounded-lg border bg-muted/20 flex items-center justify-between">
                          <span className="text-muted-foreground flex items-center gap-2"><Key className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" /> JWT Token Expiry</span>
                          <Badge variant="outline" className="text-xs bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40">Short-lived + auto-refresh</Badge>
                        </div>
                        <div className="p-3 rounded-lg border bg-muted/20 flex items-center justify-between">
                          <span className="text-muted-foreground flex items-center gap-2"><Clock className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" /> Audit Logging</span>
                          <Badge variant="outline" className="text-xs bg-blue-50 text-blue-700 dark:bg-blue-950/40">Active</Badge>
                        </div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Integrations Section */}
              <TabsContent value="integrations" className="mt-0 space-y-6">
                <Card className="shadow-xs border border-border">
                  <CardHeader className="pb-4">
                    <CardTitle className="text-base font-semibold flex items-center gap-2">
                      <Plug className="h-4 w-4 text-primary" /> Third-Party Integrations & API Keys
                    </CardTitle>
                    <CardDescription className="text-xs">
                      Manage external API tokens for social publishing and AI content generation.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-6">
                    {/* Ayrshare Card */}
                    <div className="p-4 rounded-xl border bg-muted/20 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-400" />
                          <h4 className="text-sm font-semibold">Ayrshare Social Publishing API</h4>
                        </div>
                        <Badge variant="outline" className="text-muted-foreground">
                          Managed on the server
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Powers direct 1-click publishing to Instagram, YouTube, LinkedIn, and Facebook from the Content Calendar.
                      </p>
                    </div>

                    {/* AI Copilot Keys */}
                    <div className="p-4 rounded-xl border bg-muted/20 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Sparkles className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                          <h4 className="text-sm font-semibold">AI Template Copilot (Gemini & Groq)</h4>
                        </div>
                        <Badge variant="outline" className="text-muted-foreground">
                          Managed on the server
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Generates AI draft contracts, proposals, and content captions using Gemini 2.5 Flash and Groq models.
                      </p>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Notifications Section */}
              <TabsContent value="notifications" className="mt-0 space-y-6">
                <Card className="shadow-xs border border-border">
                  <CardHeader className="pb-4">
                    <CardTitle className="text-base font-semibold flex items-center gap-2">
                      <Bell className="h-4 w-4 text-primary" /> Notification Triggers
                    </CardTitle>
                    <CardDescription className="text-xs">
                      These alerts are sent by the system for everyone.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <p className="text-xs rounded-lg border border-amber-200 dark:border-amber-900/50 bg-amber-50/50 dark:bg-amber-950/20 text-amber-800 dark:text-amber-300 p-3">
                      Per-alert preferences are not stored yet, so these switches are read-only and show the current behaviour.
                    </p>
                    {[
                      { label: "New Lead Assignment", desc: "Alert when a new lead is assigned to your account", enabled: true },
                      { label: "Invoice Past Due", desc: "Send warning when unpaid invoices pass deadline", enabled: true },
                      { label: "Content Approval Request", desc: "Notify when draft post is waiting for review", enabled: true },
                      { label: "Project Milestone Due", desc: "Alert 3 days before project deadline", enabled: true },
                    ].map((item, idx) => (
                      <div key={idx} className="flex items-center justify-between p-3 rounded-lg border bg-muted/10">
                        <div>
                          <p className="text-xs font-semibold text-foreground">{item.label}</p>
                          <p className="text-xs text-muted-foreground">{item.desc}</p>
                        </div>
                        <input
                          type="checkbox"
                          checked={item.enabled}
                          readOnly
                          disabled
                          aria-label={`${item.label} (read-only)`}
                          className="h-4 w-4 rounded border-input text-primary accent-primary cursor-not-allowed opacity-60"
                        />
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </TabsContent>

              {/* User Access Management Section */}
              {isSuperAdmin && (
                <TabsContent value="access" className="mt-0 space-y-6">
                  <UserAccessManagement />
                </TabsContent>
              )}

            </div>
          </Tabs>

          {/* Form Submit Footer */}
          {canUpdateSettings ? (
            <div className="flex justify-end gap-3 border-t border-border pt-6">
              <Button
                type="submit"
                disabled={updateMutation.isPending}
                className="btn-micro-anim px-8 h-10 font-medium"
                data-testid="save-settings-btn"
              >
                {updateMutation.isPending ? "Saving..." : "Save Settings"}
              </Button>
            </div>
          ) : (
            <div className="rounded-xl bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 p-4 flex gap-3 items-center">
              <ShieldAlert className="h-5 w-5 text-amber-700 dark:text-amber-400 shrink-0" />
              <p className="text-xs text-amber-700 dark:text-amber-400">
                You are viewing system settings in read-only mode. Only system Administrators (Super Admin) can update agency configurations.
              </p>
            </div>
          )}
        </form>
      )}
    </div>
  );
}

