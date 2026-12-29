import { useState } from "react";
import { useListUsers, useUpdateUser, useListAuditLogs, getListUsersQueryKey, getListAuditLogsQueryKey } from "@workspace/api-client-react";
import type { User, UserUpdate } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  ShieldCheck, Search, Key, History, Eye, Sparkles, Building2, Users
} from "lucide-react";
import { useAuth } from "@/App";
import { cn } from "@/lib/utils";
import { serverMessage } from "@/lib/server-error";
import { ENABLE_PROPOSALS } from "@/lib/constants";
import { grantableModules, hasSelectedModule, moduleLabel, toggleModule } from "@/lib/module-registry";
import { roleLabelFor } from "@/lib/role-config";
import { RoleMatrixEditor } from "@/components/access/role-matrix-editor";

// Field names as stored in an audit row, in the words the screens use.
const AUDIT_FIELD_LABELS: Record<string, string> = {
  monthlySalary: "Monthly salary",
  bankAccountNo: "Bank account",
  bankIfsc: "IFSC",
  panNumber: "PAN",
  isActive: "Active",
  systemRole: "Role",
  isDelegatedAdmin: "Delegated admin",
  portalMode: "Portal mode",
  viewAllClients: "View all clients",
  allowedModules: "Modules",
};

function auditValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "none";
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

/** One line per changed field. Old and new value are shown when the server sent both; some viewers get field names only. */
function auditDetailLines(raw: string): string[] {
  let details: any;
  try {
    details = JSON.parse(raw);
  } catch {
    return [raw];
  }
  const fields = details?.changedFields;
  if (!Array.isArray(fields) || fields.length === 0) return [JSON.stringify(details)];
  const lines: string[] = [];
  const namesOnly: string[] = [];
  for (const field of fields.map(String)) {
    const label = AUDIT_FIELD_LABELS[field] ?? field;
    const key = field === "systemRole" ? "role" : field; // access rows store the role under "role"
    const before = details.before?.[key];
    const after = details.after?.[key];
    // Lists (modules) already have their own column with what was added and removed.
    if ((before === undefined && after === undefined) || Array.isArray(before) || Array.isArray(after)) namesOnly.push(label);
    else lines.push(`${label}: ${auditValue(before)} → ${auditValue(after)}`);
  }
  if (namesOnly.length > 0) lines.push(`Changed: ${namesOnly.join(", ")}`);
  return lines;
}

export function UserAccessManagement() {
  const qc = useQueryClient();
  const { user: currentUser } = useAuth();
  const isRootAdmin = currentUser?.systemRole === "SUPER_ADMIN";
  const [searchTerm, setSearchTerm] = useState("");
  const modules = grantableModules(ENABLE_PROPOSALS);

  const { data: users } = useListUsers();

  const { data: auditLogs, isLoading: loadingLogs, refetch: refetchLogs } = useListAuditLogs();

  const updateMutation = useUpdateUser({
    mutation: {
      // Returning the promise keeps `isPending` true until the refreshed list is in, so a second toggle
      // can never be built from stale `allowedModules` (lost update).
      onSuccess: async () => {
        toast.success("User access permissions updated");
        await Promise.all([
          qc.invalidateQueries({ queryKey: getListUsersQueryKey() }),
          qc.invalidateQueries({ queryKey: getListAuditLogsQueryKey() }),
        ]);
      },
      onError: (err: unknown) => {
        toast.error(serverMessage(err, "Failed to update permissions"));
      },
    },
  });
  const busy = updateMutation.isPending;
  const update = (id: string, data: UserUpdate) => {
    if (busy) return;
    updateMutation.mutate({ id, data });
  };

  const handleToggleDelegation = (user: User, enabled: boolean) => {
    if (!isRootAdmin) {
      toast.error("Only a Super Admin can change delegated access.");
      return;
    }
    if (user.id === currentUser?.id) {
      toast.error("Security Rule: You cannot modify your own delegated administrative privileges.");
      return;
    }

    update(user.id, {
      isDelegatedAdmin: enabled,
      portalMode: user.portalMode || "MODE_1",
      viewAllClients: enabled ? user.viewAllClients : false,
      allowedModules: user.allowedModules || [],
      auditReason: enabled ? "Granted delegated administrative privileges" : "Revoked delegated administrative access",
    });
  };

  const handleModeChange = (user: User, mode: "MODE_1" | "MODE_2") => {
    if (!isRootAdmin) {
      toast.error("Only a Super Admin can change portal access mode.");
      return;
    }
    if (user.id === currentUser?.id) {
      toast.error("You cannot modify your own portal mode.");
      return;
    }
    update(user.id, {
      isDelegatedAdmin: user.isDelegatedAdmin,
      portalMode: mode,
      auditReason: `Updated portal access mode to ${mode === "MODE_1" ? "Mode 1 (Employee Portal)" : "Mode 2 (Admin Portal)"}`,
    });
  };

  const handleToggleViewAllClients = (user: User, enabled: boolean) => {
    if (!isRootAdmin) {
      toast.error("Only a Super Admin can change client access scope.");
      return;
    }
    update(user.id, {
      viewAllClients: enabled,
      auditReason: enabled ? "Granted 'View All Clients' privilege" : "Revoked 'View All Clients' privilege",
    });
  };

  const handleToggleModule = (user: User, moduleId: string) => {
    if (!isRootAdmin) {
      toast.error("Only a Super Admin can change module access.");
      return;
    }
    const currentMods: string[] = user.allowedModules || [];
    const nextMods = toggleModule(currentMods, moduleId);

    update(user.id, {
      allowedModules: nextMods,
      auditReason: `Updated module permissions: ${hasSelectedModule(currentMods, moduleId) ? "Removed" : "Added"} ${moduleId}`,
    });
  };

  const filteredUsers = (users ?? []).filter((u) => {
    const term = searchTerm.toLowerCase();
    return u.name.toLowerCase().includes(term) || u.email.toLowerCase().includes(term) || (u.systemRole || "").toLowerCase().includes(term);
  });

  return (
    <div className="space-y-6">
      <Tabs defaultValue="permissions" className="w-full">
        <div className="flex flex-col sm:items-start xl:flex-row xl:items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-xl font-bold font-heading flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-primary" />
              User Access & Administrative Delegation
            </h2>
            <p className="text-xs text-muted-foreground mt-0.5">
              Grant or revoke delegated administrative permissions without altering primary user roles.
            </p>
          </div>
          <TabsList className="bg-muted p-1 rounded-lg xl:shrink-0">
            <TabsTrigger value="permissions" className="gap-1.5 text-xs">
              <Users className="h-3.5 w-3.5" /> Team Permissions
            </TabsTrigger>
            <TabsTrigger value="matrix" className="gap-1.5 text-xs">
              <Key className="h-3.5 w-3.5" /> Role Matrix
            </TabsTrigger>
            <TabsTrigger value="audit" className="gap-1.5 text-xs">
              <History className="h-3.5 w-3.5" /> Audit Trail
            </TabsTrigger>
          </TabsList>
        </div>

        {/* TEAM PERMISSIONS TAB */}
        <TabsContent value="permissions" className="space-y-4">
          <div className="relative max-w-sm">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input aria-label="Search team member by name, email"
              placeholder="Search team member by name, email..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="pl-9 h-9 text-xs"
            />
          </div>

          <div className="grid grid-cols-1 gap-4">
            {filteredUsers.map((u) => {
              const isSelf = u.id === currentUser?.id;
              const isPrimaryAdmin = ["SUPER_ADMIN", "ADMIN", "MANAGER"].includes(u.systemRole);

              return (
                <Card key={u.id} className={cn("transition-all border", u.isDelegatedAdmin ? "border-primary/40 bg-primary/5 shadow-2xs" : "border-border")}>
                  <CardContent className="p-5 space-y-4">
                    {/* User Header */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b pb-3 border-border/60">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className={cn("h-10 w-10 rounded-full flex items-center justify-center font-bold text-sm shrink-0", u.isDelegatedAdmin ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>
                          {u.name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="font-semibold text-sm truncate">{u.name}</h3>
                            {isSelf && <Badge variant="outline" className="text-xs py-0 px-1.5 shrink-0">You</Badge>}
                            {u.isDelegatedAdmin && (
                              <Badge className="bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/20 text-xs gap-1 shrink-0">
                                <Sparkles className="h-3 w-3" /> Delegated Admin
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground truncate">{u.email}</p>
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right">
                          <p className="text-xs text-muted-foreground">Primary Role</p>
                          <Badge variant="secondary" className="text-xs font-medium whitespace-nowrap">
                            {roleLabelFor(u.systemRole)}
                          </Badge>
                        </div>

                        {/* Grant Delegated Access Toggle */}
                        <div className="flex items-center gap-2 border-l pl-3 border-border/80">
                          <div className="text-right">
                            <p className="text-xs font-semibold leading-tight whitespace-nowrap">Grant Admin Access</p>
                            <p className="text-xs text-muted-foreground">{u.isDelegatedAdmin ? "ON" : "OFF"}</p>
                          </div>
                          <Switch aria-label={`Delegated admin: ${u.name}`}
                            checked={Boolean(u.isDelegatedAdmin)}
                            onCheckedChange={(val) => handleToggleDelegation(u, val)}
                            disabled={!isRootAdmin || isSelf || isPrimaryAdmin || busy}
                            data-testid={`toggle-delegation-${u.id}`}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Extended Configuration for Delegated Admins or Module Customization */}
                    {u.isDelegatedAdmin ? (
                      <div className="space-y-4 pt-1 animated-fade-in">
                        {/* Option 1: Portal Mode Configuration */}
                        <div className="bg-background border rounded-lg p-3.5 space-y-2">
                          <div className="flex items-center justify-between">
                            <div>
                              <p id={`portal-mode-${u.id}`} className="text-xs font-bold flex items-center gap-1.5">
                                <Building2 className="h-3.5 w-3.5 text-primary" />
                                Portal Access Mode
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Choose which portal experience this delegated employee receives.
                              </p>
                            </div>
                            <div className="flex gap-2" role="group" aria-labelledby={`portal-mode-${u.id}`}>
                              <Button
                                type="button"
                                size="sm"
                                variant={u.portalMode === "MODE_1" || !u.portalMode ? "default" : "outline"}
                                className="h-7 text-xs"
                                onClick={() => handleModeChange(u, "MODE_1")}
                                disabled={!isRootAdmin || isSelf || busy}
                              >
                                Mode 1: Employee Portal
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant={u.portalMode === "MODE_2" ? "default" : "outline"}
                                className="h-7 text-xs"
                                onClick={() => handleModeChange(u, "MODE_2")}
                                disabled={!isRootAdmin || isSelf || busy}
                              >
                                Mode 2: Full Admin Portal
                              </Button>
                            </div>
                          </div>
                        </div>

                        {/* Option 2: Client Access Restriction Scope */}
                        <div className="bg-background border rounded-lg p-3.5 flex items-center justify-between">
                          <div>
                            <p className="text-xs font-bold flex items-center gap-1.5">
                              <Eye className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                              View All Clients Permission
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {u.viewAllClients
                                ? "User can view all company clients across all departments."
                                : "User remains restricted to viewing only assigned clients."}
                            </p>
                          </div>
                          <Switch aria-label={`View all clients: ${u.name}`}
                            checked={Boolean(u.viewAllClients)}
                            onCheckedChange={(val) => handleToggleViewAllClients(u, val)}
                            disabled={!isRootAdmin || isSelf || busy}
                          />
                        </div>

                        {/* Option 3: Granular Module Access Selection */}
                        <div className="space-y-2">
                          <p id={`delegated-modules-${u.id}`} className="text-xs font-bold flex items-center gap-1.5">
                            <Key className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                            Delegated Administrative Modules
                          </p>
                          <p className="text-xs text-muted-foreground">
                            Enable specific administrative capabilities for this user:
                          </p>
                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1" role="group" aria-labelledby={`delegated-modules-${u.id}`}>
                            {modules.map((m) => {
                              const isEnabled = hasSelectedModule(u.allowedModules, m.id);
                              return (
                                <div
                                  key={m.id}
                                  className={cn(
                                    "flex items-center justify-between p-2.5 rounded-lg border transition-all text-xs",
                                    isEnabled ? "bg-accent/40 border-primary/30" : "bg-card border-border/60 opacity-80"
                                  )}
                                >
                                  <div>
                                    <p className="font-semibold text-xs">{m.label}</p>
                                    <p className="text-xs text-muted-foreground line-clamp-1">{m.desc}</p>
                                  </div>
                                  <Switch aria-label={`${m.label} access for ${u.name}`}
                                    checked={isEnabled}
                                    onCheckedChange={() => handleToggleModule(u, m.id)}
                                    disabled={!isRootAdmin || isSelf || busy}
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    ) : (
                      /* Standard User Module Access Summary */
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground">
                          Assigned Modules
                          {(u.allowedModules?.length ?? 0) > 0 && (
                            <span className="ml-1 text-xs bg-muted rounded-full px-1.5 py-0.5">
                              {u.allowedModules?.length}
                            </span>
                          )}
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {(u.allowedModules || []).map((mod) => (
                            <Badge key={mod} variant="outline" className="text-xs uppercase tracking-wide">
                              {moduleLabel(mod)}
                            </Badge>
                          ))}
                          {(!u.allowedModules || u.allowedModules.length === 0) && (
                            <span className="text-xs text-muted-foreground italic">Standard employee modules apply because no modules are selected.</span>
                          )}
                        </div>
                      </div>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </TabsContent>

        {/* AUDIT TRAIL TAB */}
        <TabsContent value="audit" className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-bold flex items-center gap-2">
                <History className="h-4 w-4 text-primary" /> Delegation & Permission Audit Logs
              </CardTitle>
              <CardDescription className="text-xs">
                Real-time security trail recording all privilege assignments, modifications, and revocations.
              </CardDescription>
            </CardHeader>
            <CardContent className="p-0">
              {loadingLogs ? (
                <div className="p-8 text-center text-xs text-muted-foreground">Loading audit records...</div>
              ) : (!auditLogs || auditLogs.length === 0) ? (
                <div className="p-8 text-center text-xs text-muted-foreground">No access modification logs recorded yet.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-muted/50 border-y text-muted-foreground uppercase text-xs font-semibold">
                      <tr>
                        <th className="py-2.5 px-4">Timestamp</th>
                        <th className="py-2.5 px-4">Done By</th>
                        <th className="py-2.5 px-4">Target User</th>
                        <th className="py-2.5 px-4">Action</th>
                        <th className="py-2.5 px-4">Permissions Modified</th>
               <th className="py-2.5 px-4">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {auditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-muted/30">
                          <td className="py-2.5 px-4 whitespace-nowrap text-muted-foreground">
                            {log.createdAt ? new Date(log.createdAt).toLocaleString() : "—"}
                          </td>
                          <td className="py-2.5 px-4 font-medium">{log.adminUserName || "Unknown"}</td>
                          <td className="py-2.5 px-4 font-medium">{log.targetUserName || "Unknown"}</td>
                          <td className="py-2.5 px-4">
                            <Badge
                              variant="secondary"
                              className={cn(
                                "text-xs",
                                log.action === "DELEGATED_ACCESS_REVOKED"
                                  ? "bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/20"
                                  : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20"
                              )}
                            >
                              {log.action}
                            </Badge>
                          </td>
                          <td className="py-2.5 px-4">
                            <div className="space-y-1">
                              {log.permissionsAdded && log.permissionsAdded.length > 0 && (
                                <div className="text-xs text-emerald-700 dark:text-emerald-400">
                                  + Added: {log.permissionsAdded.join(", ")}
                                </div>
                              )}
                              {log.permissionsRemoved && log.permissionsRemoved.length > 0 && (
                                <div className="text-xs text-rose-700 dark:text-rose-400">
                                  - Removed: {log.permissionsRemoved.join(", ")}
                                </div>
                              )}
                            </div>
                          </td>
                           <td className="py-2.5 px-4 text-muted-foreground">
                             <div>{log.reason || "—"}</div>
                             {log.details && (
                               <div className="mt-1 max-w-sm text-xs font-mono whitespace-pre-wrap break-words text-muted-foreground">
                                 {auditDetailLines(log.details).map((line, i) => <div key={i}>{line}</div>)}
                               </div>
                             )}
                           </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* ROLE PERMISSION MATRIX TAB */}
        <TabsContent value="matrix" className="space-y-4">
          <RoleMatrixEditor isRootAdmin={isRootAdmin} onSaved={() => { void refetchLogs(); }} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
