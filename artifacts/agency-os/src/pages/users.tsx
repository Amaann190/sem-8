import { useConfirm } from "@/components/common/confirm-dialog";
import { useState, useEffect, useRef } from "react";
import { ROLE_MODULES, normalizeModuleKey, normalizeRoleKey } from "@workspace/permissions";
import {
  useListUsers, useCreateUser, useUpdateUser, useDeleteUser, useListRoles, useCreateRole,
  getListUsersQueryKey, getListRolesQueryKey,
} from "@workspace/api-client-react";
import type { User, UserInput } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { useForm, Controller } from "react-hook-form";
import { Plus, Trash2, UserCog, Mail, Pencil, Search, ShieldCheck, UserCheck, UserX, Eye, EyeOff, KeyRound } from "lucide-react";
import { useAuth } from "@/App";
import { cn } from "@/lib/utils";
import { ENABLE_PROPOSALS } from "@/lib/constants";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { UserAccessManagement } from "@/components/UserAccessManagement";
import { serverMessage } from "@/lib/server-error";
import { grantableModules, hasSelectedModule, toggleModule } from "@/lib/module-registry";
import { DEFAULT_NEW_USER_ROLE, MANAGER_ADMIN_ROLES, ROLE_CONFIG, roleLabelFor } from "@/lib/role-config";
import { LoadErrorState } from "@/components/dashboard/load-error-state";
import { apiJson } from "@/lib/api-fetch";
import { canResetPassword, type ResetPasswordResult } from "@/lib/user-reset";
import { TemporaryPasswordDialog } from "@/components/users/temporary-password-dialog";

/** Domain suggested by "Generate Username"; the admin can edit the address before saving. */
const SUGGESTED_EMAIL_DOMAIN = "agencyos.com";

/** "Zoë  O'Neil-Smith" -> "zoe.oneilsmith"; null when the name has no latin letters or digits. */
function suggestedLocalPart(name: string): string | null {
  const parts = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/[^a-z0-9]/g, ""))
    .filter(Boolean);
  return parts.length ? parts.join(".") : null;
}

/** Status and message of a failed generated-client call (ApiError), without trusting its shape. */
function apiErrorInfo(err: unknown): { status?: number; message: string } {
  const status = typeof (err as { status?: unknown })?.status === "number" ? (err as { status: number }).status : undefined;
  return { status, message: serverMessage(err, "") };
}

export default function UsersPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.systemRole === "SUPER_ADMIN";
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  // Your own role and modules cannot be changed by you; name, email, department and salary can.
  const isSelfEdit = !!editId && editId === user?.id;
  const [salary, setSalary] = useState("");
  // Picking a role ticks its usual modules, but never over boxes ticked by hand or a member's saved modules.
  const keepModules = useRef(false);
  const [failedEmail, setFailedEmail] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState("ALL");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [showPassword, setShowPassword] = useState(false);
  const [roleDialogOpen, setRoleDialogOpen] = useState(false);
  const [newRoleName, setNewRoleName] = useState("");
  const [newRoleDescription, setNewRoleDescription] = useState("");

  const { data: rolesData } = useListRoles({ query: { enabled: isAdmin, queryKey: getListRolesQueryKey() } });
  const customRoles = isAdmin && Array.isArray(rolesData) ? rolesData : [];
  const roleOptions = Array.from(new Set([
    ...Object.keys(ROLE_CONFIG),
    ...customRoles.map((role) => role.name),
  ]));
  const roleLabel = roleLabelFor;
  const modules = grantableModules(ENABLE_PROPOSALS);

  const { data: users, isLoading, isError: usersError, error: usersErr, refetch: refetchUsers } = useListUsers();
  const visibleUsers = (users ?? []).filter((member) => {
    const query = searchQuery.trim().toLowerCase();
    const matchesSearch = !query ||
      member.name.toLowerCase().includes(query) ||
      member.email.toLowerCase().includes(query) ||
      (member.department ?? "").toLowerCase().includes(query);
    const matchesRole = roleFilter === "ALL" || member.systemRole === roleFilter;
    const matchesStatus = statusFilter === "ALL" ||
      (statusFilter === "ACTIVE" ? member.isActive !== false : member.isActive === false);
    return matchesSearch && matchesRole && matchesStatus;
  });
  const activeCount = (users ?? []).filter((member) => member.isActive !== false).length;
  const adminCount = (users ?? []).filter((member) => MANAGER_ADMIN_ROLES.includes(member.systemRole ?? "")).length;

  const { register, handleSubmit, control, reset, setValue, watch, setError, clearErrors, formState: { errors } } = useForm<UserInput>({
    defaultValues: { name: "", email: "", password: "", systemRole: DEFAULT_NEW_USER_ROLE, allowedModules: [] },
  });

  const emailValue = watch("email");
  useEffect(() => {
    if (errors.email && emailValue !== failedEmail) {
      clearErrors("email");
    }
  }, [emailValue, failedEmail, clearErrors, errors.email]);

  /** A 409 that mentions the email is shown on the email field; returns true when it handled the error. */
  const handleEmailConflict = (err: unknown): boolean => {
    const { status, message } = apiErrorInfo(err);
    if (status === 409 && message.toLowerCase().includes("email")) {
      setFailedEmail(emailValue);
      setError("email", { type: "manual", message: "This email is already in use. Please use a different email." });
      return true;
    }
    return false;
  };

  const createMutation = useCreateUser({
    mutation: {
      onSuccess: () => {
        toast.success("Team member added");
        qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
        setDialogOpen(false);
      },
      onError: (err: unknown) => {
        if (handleEmailConflict(err)) return;
        toast.error(serverMessage(err, "Failed to add user"));
      },
    },
  });

  const updateMutation = useUpdateUser({
    mutation: {
      onSuccess: () => {
        toast.success("User updated");
        qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
        setDialogOpen(false);
        setEditId(null);
      },
      onError: (err: unknown) => {
        if (handleEmailConflict(err)) return;
        toast.error(serverMessage(err, "Failed to update user"));
      },
    },
  });

  const confirmAction = useConfirm();
  const deleteMutation = useDeleteUser({
    mutation: {
      onSuccess: () => {
        toast.success("User removed");
        qc.invalidateQueries({ queryKey: getListUsersQueryKey() });
      },
      onError: (err: unknown) => {
        toast.error(serverMessage(err, "Failed to remove user"));
      },
    },
  });
  const createRoleMutation = useCreateRole();

  // Admin password reset: the temporary password lives only in this state, is shown once and is dropped on close.
  const [resettingId, setResettingId] = useState<string | null>(null);
  const [resetShown, setResetShown] = useState<{ name: string; password: string } | null>(null);
  const resetPassword = async (target: User) => {
    if (resettingId) return;
    const ok = await confirmAction({
      title: `Reset the password for ${target.name}?`,
      description: `A new temporary password is created and shown to you once. ${target.name} is signed out of every device and must choose a new password at the next sign-in. The current password stops working immediately.`,
      confirmLabel: "Reset password",
    });
    if (!ok) return;
    setResettingId(target.id);
    try {
      const result = await apiJson<ResetPasswordResult>(`/api/users/${encodeURIComponent(target.id)}/reset-password`, { method: "POST" });
      if (!result?.temporaryPassword) throw new Error("The server did not return a temporary password");
      setResetShown({ name: target.name, password: result.temporaryPassword });
    } catch (err) {
      toast.error(serverMessage(err, "Could not reset the password"));
    } finally {
      setResettingId(null);
    }
  };

  const toggleActive = (id: string, isActive: boolean) => {
    if (updateMutation.isPending) return;
    updateMutation.mutate({ id, data: { isActive } });
  };

  const generateEmail = () => {
    const nameVal = watch("name");
    if (!nameVal) {
      toast.warning("Please enter a full name first");
      return;
    }
    const localPart = suggestedLocalPart(nameVal);
    if (!localPart) {
      toast.warning("The name needs letters or digits to build an address from");
      return;
    }
    setValue("email", `${localPart}@${SUGGESTED_EMAIL_DOMAIN}`, { shouldValidate: true });
    toast.success("Username/Email generated");
  };

  const generatePassword = () => {
    const lower = "abcdefghijklmnopqrstuvwxyz";
    const upper = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    const num = "0123456789";
    const special = "@#$!%*?&";
    const all = lower + upper + num + special;

    // Cryptographically secure picks (rejection sampling avoids modulo bias) and a Fisher-Yates shuffle.
    const randomInt = (max: number) => {
      const limit = Math.floor(0x100000000 / max) * max;
      const buf = new Uint32Array(1);
      do {
        crypto.getRandomValues(buf);
      } while (buf[0] >= limit);
      return buf[0] % max;
    };
    const pick = (chars: string) => chars[randomInt(chars.length)];

    const pass = [pick(lower), pick(upper), pick(num), pick(special)];
    for (let i = 0; i < 12; i++) {
      pass.push(pick(all));
    }
    for (let i = pass.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [pass[i], pass[j]] = [pass[j], pass[i]];
    }

    setValue("password", pass.join(""), { shouldValidate: true });
    setShowPassword(true);
    toast.success("Temporary secure password generated");
  };

  const suggestModules = (role: string) => {
    if (keepModules.current) return;
    const usual = new Set((ROLE_MODULES[normalizeRoleKey(role)] ?? []).map(normalizeModuleKey));
    setValue("allowedModules", modules.filter((m) => usual.has(normalizeModuleKey(m.id))).map((m) => m.id));
  };

  const openAdd = () => {
    keepModules.current = false;
    setFailedEmail(null);
    reset({ name: "", email: "", password: "", systemRole: DEFAULT_NEW_USER_ROLE, allowedModules: [] });
    setShowPassword(false);
    setEditId(null);
    setDialogOpen(true);
  };

  const openEdit = (u: User) => {
    setFailedEmail(null);
    const freshU = (users ?? []).find((userObj) => userObj.id === u.id) || u;
    setEditId(freshU.id);
    reset({
      name: freshU.name,
      email: freshU.email,
      systemRole: freshU.systemRole ?? DEFAULT_NEW_USER_ROLE,
      department: freshU.department ?? "",
      allowedModules: freshU.allowedModules ?? []
    });
    keepModules.current = (freshU.allowedModules ?? []).length > 0;
    setSalary(String((freshU as { monthlySalary?: number | null }).monthlySalary ?? ""));
    setDialogOpen(true);
  };

  const onSubmit = (data: UserInput) => {
    if (createMutation.isPending || updateMutation.isPending) return;
    if (editId) {
      const { password: _password, ...fields } = data;
      const before = (users ?? []).find((x) => x.id === editId) as { monthlySalary?: number | null } | undefined;
      const salaryChanged = salary.trim() !== "" && Number(salary) !== Number(before?.monthlySalary ?? 0);
      updateMutation.mutate({
        id: editId,
        data: {
          ...fields,
          ...(isSelfEdit ? { systemRole: undefined, allowedModules: undefined } : {}),
          ...(salaryChanged ? { monthlySalary: Number(salary) } : {}),
        },
      });
    } else {
      createMutation.mutate({ data });
    }
  };

  return (
    <div className="p-6 animated-fade-in space-y-5">
      <Tabs defaultValue="directory" className="w-full flex flex-col space-y-4">
        <div className="w-full flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-4">
          <div>
            <h1 className="text-2xl font-bold font-heading">Team & Roles</h1>
            <p className="text-sm text-muted-foreground mt-0.5">Manage people, roles, and module access from one place.</p>
          </div>
          <div className="flex items-center gap-3">
            <TabsList className="bg-muted p-1">
              <TabsTrigger value="directory" className="text-xs">Team Directory</TabsTrigger>
              <TabsTrigger value="permissions" className="text-xs">User Access Management</TabsTrigger>
            </TabsList>
            {isAdmin && (
              <Button onClick={openAdd} className="gap-2 btn-micro-anim" data-testid="add-user-btn">
                <Plus className="h-4 w-4" /> Add Member
              </Button>
            )}
          </div>
        </div>

        <TabsContent value="directory" className="w-full space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Card className="bg-primary/[0.04] border-primary/15">
              <CardContent className="p-4 flex items-center gap-3">
                <div className="h-9 w-9 rounded-lg bg-primary/10 flex items-center justify-center"><UserCog className="h-4 w-4 text-primary" /></div>
                <div><p className="text-xl font-bold leading-none">{users?.length ?? 0}</p><p className="text-xs text-muted-foreground mt-1">Total members</p></div>
              </CardContent>
            </Card>
            <Card className="bg-emerald-500/[0.04] border-emerald-500/15">
              <CardContent className="p-4 flex items-center gap-3">
                <div className="h-9 w-9 rounded-lg bg-emerald-500/10 flex items-center justify-center"><UserCheck className="h-4 w-4 text-emerald-700 dark:text-emerald-400" /></div>
                <div><p className="text-xl font-bold leading-none">{activeCount}</p><p className="text-xs text-muted-foreground mt-1">Active members</p></div>
              </CardContent>
            </Card>
            <Card className="bg-violet-500/[0.04] border-violet-500/15">
              <CardContent className="p-4 flex items-center gap-3">
                <div className="h-9 w-9 rounded-lg bg-violet-500/10 flex items-center justify-center"><ShieldCheck className="h-4 w-4 text-violet-600" /></div>
                <div><p className="text-xl font-bold leading-none">{adminCount}</p><p className="text-xs text-muted-foreground mt-1">Managers & admins</p></div>
              </CardContent>
            </Card>
          </div>
          <div className="flex flex-col md:flex-row gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
                placeholder="Search by name, email, or department…"
                className="pl-9"
                aria-label="Search team members"
              />
            </div>
            <Select value={roleFilter} onValueChange={(value) => setRoleFilter(value ?? "ALL")}>
              <SelectTrigger aria-label="All roles" className="w-full md:w-48"><SelectValue placeholder="All roles" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All roles</SelectItem>
                {roleOptions.map((key) => <SelectItem key={key} value={key}>{roleLabel(key)}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value ?? "ALL")}>
              <SelectTrigger aria-label="All status" className="w-full md:w-36"><SelectValue placeholder="All status" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="ALL">All status</SelectItem>
                <SelectItem value="ACTIVE">Active</SelectItem>
                <SelectItem value="INACTIVE">Inactive</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {(searchQuery || roleFilter !== "ALL" || statusFilter !== "ALL") && (
            <p className="text-xs text-muted-foreground">
              Showing {visibleUsers.length} of {users?.length ?? 0} members
            </p>
          )}
          {usersError && !users ? (
            <LoadErrorState title="Could not load the team" error={usersErr} onRetry={() => void refetchUsers()} />
          ) : isLoading ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {Array.from({ length: 6 }).map((_, i) => (
                <Card key={i}><CardContent className="p-5"><Skeleton className="h-24" /></CardContent></Card>
              ))}
            </div>
          ) : visibleUsers.length === 0 ? (
            <div className="text-center py-16 text-muted-foreground">
              <UserX className="h-12 w-12 mx-auto mb-3 opacity-30" />
              <p className="font-medium">{users?.length ? "No members match these filters" : "No team members yet"}</p>
              {users?.length ? <Button variant="link" className="text-xs" onClick={() => { setSearchQuery(""); setRoleFilter("ALL"); setStatusFilter("ALL"); }}>Clear filters</Button> : null}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {visibleUsers.map((u) => {
                const rc = ROLE_CONFIG[u.systemRole ?? DEFAULT_NEW_USER_ROLE];
                const isSelf = u.id === user?.id;
                return (
                  <Card key={u.id} className="scale-hover">
                    <CardContent className="p-5">
                      <div className="flex items-start justify-between gap-2 mb-3">
                        <div className="flex items-center gap-3">
                          <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                            <span className="text-sm font-bold text-primary uppercase">
                              {u.name.split(" ").map((n) => n[0]).join("").slice(0, 2)}
                            </span>
                          </div>
                          <div>
                            <p className="font-semibold text-sm">{u.name}</p>
                            <p className="text-xs text-muted-foreground">{u.department ?? "—"}</p>
                          </div>
                        </div>
                        {(isAdmin || canResetPassword(user, u)) && (
                          <div className="flex gap-1">
                            {canResetPassword(user, u) && (
                              <Button
                                size="icon" variant="ghost" className="h-7 w-7"
                                aria-label={`Reset password for ${u.name}`}
                                title="Reset password"
                                disabled={resettingId === u.id}
                                onClick={() => void resetPassword(u)}
                                data-testid={`reset-password-${u.id}`}
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {isAdmin && (
                              <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => openEdit(u)} aria-label={`Edit ${u.name}`}>
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            {isAdmin && !isSelf && (
                              <Button
                                size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive"
                                aria-label={`Delete ${u.name}`}
                                disabled={deleteMutation.isPending}
                                onClick={async () => { if (await confirmAction({ title: `Delete ${u.name}?`, description: "This removes the user account. They will no longer be able to sign in.", confirmLabel: "Delete" })) deleteMutation.mutate({ id: u.id }); }}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 mb-3">
                        <Badge variant="secondary" className={cn("text-xs", rc?.className)}>
                          {roleLabel(u.systemRole ?? DEFAULT_NEW_USER_ROLE)}
                        </Badge>
                        {u.isDelegatedAdmin && (
                          <Badge variant="outline" className="text-xs text-amber-700 dark:text-amber-400 border-amber-300">
                            Delegated Admin
                          </Badge>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5 text-xs text-muted-foreground mb-3">
                        <Mail className="h-3 w-3 shrink-0" />
                        <span className="truncate">{u.email}</span>
                      </div>

                      <div className="flex items-center justify-between">
                         <span className="text-xs text-muted-foreground">{u.isActive === false ? "Inactive" : "Active"}</span>
                        <Switch aria-label={`Active: ${u.name}`}
                          checked={u.isActive ?? true}
                          onCheckedChange={(v) => toggleActive(u.id, v)}
                          disabled={!isAdmin || u.id === user?.id}
                          data-testid={`toggle-user-${u.id}`}
                        />
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="permissions" className="w-full">
          <UserAccessManagement />
        </TabsContent>
      </Tabs>

      <TemporaryPasswordDialog userName={resetShown?.name ?? ""} password={resetShown?.password ?? null} onClose={() => setResetShown(null)} />

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editId ? "Edit Team Member" : "Add Team Member"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 mt-2">
            <div className="space-y-1.5">
              <Label>Full Name</Label>
              <Input aria-label="Full Name" {...register("name", { required: "Required", validate: (v) => v.trim().length > 0 || "Required" })} placeholder="Jane Doe" data-testid="user-name" aria-invalid={!!errors.name} />
              {errors.name && <p className="text-xs text-destructive">{errors.name.message}</p>}
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>Email / Username</Label>
                <Button type="button" variant="link" className="h-auto p-0 text-xs text-primary" onClick={generateEmail}>
                  Generate Username
                </Button>
              </div>
              <Input aria-label="Email"
                {...register("email", { required: "Required" })}
                type="email"
                placeholder="jane@agencyos.com"
                data-testid="user-email"
                aria-invalid={!!errors.email}
              />
              {errors.email && <p className="text-xs text-destructive">{errors.email.message}</p>}
            </div>
            {!editId && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>Password</Label>
                  <Button type="button" variant="link" className="h-auto p-0 text-xs text-primary" onClick={generatePassword}>
                    Generate Password
                  </Button>
                </div>
                <div className="relative">
                <Input aria-label="••••••••" {...register("password", {
                  required: !editId ? "Required" : false,
                  validate: (v) => !v || v.length >= 8 || "Password must be at least 8 characters",
                })}
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    placeholder="••••••••"
                    aria-invalid={!!errors.password}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-2 top-1.5 text-muted-foreground hover:text-foreground"
                    aria-label={showPassword ? "Hide password" : "Show password"}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {errors.password && <p className="text-xs text-destructive">{errors.password.message}</p>}
              </div>
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                 <div className="flex items-center justify-between">
                   <Label>Role</Label>
                   {isAdmin && (
                     <Button type="button" variant="link" className="h-auto p-0 text-xs text-primary" onClick={() => setRoleDialogOpen(true)}>
                       Add role
                     </Button>
                   )}
                 </div>
                <Controller control={control} name="systemRole" render={({ field }) => (
                  <Select value={field.value ?? DEFAULT_NEW_USER_ROLE} onValueChange={(role) => { field.onChange(role); suggestModules(role); }} disabled={isSelfEdit}>
                    <SelectTrigger aria-label="System role"><SelectValue /></SelectTrigger>
                    <SelectContent>
                       {roleOptions.map((k) => (
                         <SelectItem key={k} value={k}>{roleLabel(k)}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )} />
              </div>
              <div className="space-y-1.5">
                <Label>Department</Label>
                <Input aria-label="Department" {...register("department")} placeholder="Design, Sales..." />
              </div>
            </div>

            {editId && isAdmin && (
              <div className="space-y-1.5">
                <Label htmlFor="monthly-salary">Monthly salary (INR)</Label>
                <Input id="monthly-salary" type="number" min="0" step="0.01" value={salary} onChange={(e) => setSalary(e.target.value)} placeholder="0" />
              </div>
            )}

            <div className="space-y-2 border-t pt-3 mt-3">
              <Label className="text-sm font-semibold">Access Permissions</Label>
              <p className="text-xs text-muted-foreground">
                {isSelfEdit ? "You cannot change your own role or module access." : "The ticked boxes are what give access; the role only suggests them. Tasks, Attendance and Leaves are always included."}
              </p>
              <Controller
                control={control}
                name="allowedModules"
                render={({ field }) => {
                  const currentModules = field.value || [];
                  const handleToggle = (moduleId: string) => {
                    keepModules.current = true;
                    field.onChange(toggleModule(currentModules, moduleId));
                  };

                  return (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-2 pt-1 max-h-48 overflow-y-auto pr-1">
                      {modules.map((m) => (
                        <div key={m.id} className="flex items-center justify-between border rounded-lg p-2 bg-card hover:bg-accent/40 transition-colors">
                          <Label className="text-xs font-medium cursor-pointer" htmlFor={`permission-${m.id}`}>
                            {m.label}
                          </Label>
                          <Switch
                            id={`permission-${m.id}`}
                            checked={hasSelectedModule(currentModules, m.id)}
                            disabled={isSelfEdit}
                            onCheckedChange={() => handleToggle(m.id)}
                          />
                        </div>
                      ))}
                    </div>
                  );
                }}
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending || updateMutation.isPending} data-testid="save-user-btn">
                {editId ? "Save Changes" : "Add Member"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={roleDialogOpen} onOpenChange={setRoleDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add a role</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Role name</Label>
              <Input aria-label="Role name"
                value={newRoleName}
                onChange={(event) => setNewRoleName(event.target.value)}
                placeholder="Project Coordinator"
              />
              <p className="text-xs text-muted-foreground">Role names are saved as a reusable role for future team members.</p>
            </div>
            <div className="space-y-1.5">
              <Label>Description <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <Input aria-label="Description (optional)"
                value={newRoleDescription}
                onChange={(event) => setNewRoleDescription(event.target.value)}
                placeholder="Coordinates projects and tasks"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setRoleDialogOpen(false)}>Cancel</Button>
            <Button
              type="button"
              onClick={async () => {
                if (createRoleMutation.isPending) return;
                try {
                  const role = await createRoleMutation.mutateAsync({
                    data: { name: newRoleName, description: newRoleDescription || undefined },
                  });
                  await qc.invalidateQueries({ queryKey: getListRolesQueryKey() });
                  setValue("systemRole", role.name);
                  setNewRoleName("");
                  setNewRoleDescription("");
                  setRoleDialogOpen(false);
                  toast.success("Role added");
                } catch (err: unknown) {
                  toast.error(serverMessage(err, "Failed to add role"));
                }
              }}
              disabled={!newRoleName.trim() || createRoleMutation.isPending}
            >
              Add role
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
