import { useConfirm } from "@/components/common/confirm-dialog";
import { useState } from "react";
import {
  useCreateClient, useUpdateClient, useDeleteClient, useListUsers,
  getListClientsQueryKey, getListUsersQueryKey,
} from "@workspace/api-client-react";
import type { Client, ClientInput } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WriteWithAI } from "@/components/common/WriteWithAI";
import { useForm, Controller } from "react-hook-form";
import { Plus, Phone, Mail, Building2, Trash2, Pencil, Users, AlertTriangle, HeartHandshake, PauseCircle, PlayCircle, Calendar, Clock } from "lucide-react";
import { SearchBar } from "@/components/common/SearchBar";
import { cn, extractClientFields } from "@/lib/utils";
import { useAuth } from "@/App";
import { canManageModule } from "@/lib/permissions";
import { apiJson } from "@/lib/api-fetch";
import { serverMessage } from "@/lib/server-error";
import { clientCategoryLabel } from "@/components/clients/client-labels";
import { isValidPhone, PHONE_ERROR } from "@/lib/phone";
import { usePagedList, usePageState } from "@/hooks/use-paged-list";
import { Pagination } from "@/components/common/pagination";
import { paginate } from "@/lib/paging";

const HEALTH_MAP: Record<string, { label: string; className: string }> = {
  GREEN: { label: "Healthy", className: "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30" },
  YELLOW: { label: "At Risk", className: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30" },
  RED: { label: "Critical", className: "bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30" },
};

const CONTRACT_STATUS_MAP: Record<string, { label: string; className: string }> = {
  ACTIVE:          { label: "Active Contract",   className: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30" },
  CONTRACT_PAUSED: { label: "Contract Paused",   className: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30" },
  CONTRACT_CLOSED: { label: "Contract Closed",   className: "bg-slate-100 text-slate-700 border-slate-300 dark:bg-slate-800 dark:text-slate-300" },
  DORMANT:         { label: "Dormant / Inactive",className: "bg-gray-100 text-gray-700 border-gray-200 dark:bg-gray-500/15 dark:text-gray-300 dark:border-gray-500/30" },
};

const PAYMENT_BEHAVIOR_MAP: Record<string, { label: string; className: string }> = {
  ON_TIME:           { label: "On-Time Payer",       className: "text-emerald-700 bg-emerald-50 border-emerald-200 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30" },
  ONE_TIME_DELAYED:  { label: "1-Time Delayed Payer",className: "text-amber-700 bg-amber-50 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30" },
  FREQUENT_DELAYED:  { label: "Frequent Delayer",    className: "text-rose-700 bg-rose-50 border-rose-200 dark:bg-rose-500/15 dark:text-rose-300 dark:border-rose-500/30" },
};

interface ClientFormValues {
  companyName: string;
  contactPerson: string;
  phone: string;
  email: string;
  category: string;
  health: string;
  serviceType: string;
  platforms: string;
  targetAudience: string;
  notes: string;
  assignedTo: string;
}

const EMPTY_CLIENT_FORM: ClientFormValues = {
  companyName: "", contactPerson: "", phone: "", email: "", category: "RETAINER", health: "GREEN",
  serviceType: "Social Media", platforms: "", targetAudience: "", notes: "", assignedTo: "",
};

export default function ClientsPage() {
  const { user } = useAuth();
  const isAdmin = canManageModule(user, "clients");
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("ALL");
  const [health, setHealth] = useState("ALL");
  const [contractFilter, setContractFilter] = useState("ALL");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editClientState, setEditClient] = useState<Client | null>(null);

  // Contract Lifecycle Dialog state
  const [closeDialogOpen, setCloseDialogOpen] = useState(false);
  const [closeTargetClient, setCloseTargetClient] = useState<Client | null>(null);
  const [contractBusy, setContractBusy] = useState(false);
  const [closeAction, setCloseAction] = useState<"PAUSE" | "CLOSE">("PAUSE");
  const [closeReason, setCloseReason] = useState("Budget Freeze");
  const [targetRevivalDate, setTargetRevivalDate] = useState("");
  const [contractNotes, setContractNotes] = useState("");

  const handleCloseContract = async () => {
    if (!closeTargetClient || contractBusy) return;
    setContractBusy(true);
    try {
      await apiJson(`/api/clients/${closeTargetClient.id}/close-contract`, {
        method: "POST",
        body: {
          action: closeAction,
          reason: closeReason,
          targetRevivalDate: targetRevivalDate || undefined,
          notes: contractNotes || undefined,
        },
      });
      toast.success(closeAction === "PAUSE" ? "Client contract paused" : "Client contract closed (preserved for future revival)");
      setCloseDialogOpen(false);
      setCloseTargetClient(null);
      qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
    } catch (err) {
      toast.error(serverMessage(err, "Failed to update contract status"));
    } finally {
      setContractBusy(false);
    }
  };

  const handleReviveClient = async (client: Client) => {
    if (contractBusy) return;
    setContractBusy(true);
    try {
      await apiJson(`/api/clients/${client.id}/revive`, {
        method: "POST",
        body: { notes: "Revived from dashboard" },
      });
      toast.success(`Client ${client.companyName} revived and restored to Active!`);
      qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
    } catch (err) {
      toast.error(serverMessage(err, "Failed to revive client"));
    } finally {
      setContractBusy(false);
    }
  };

  // The status tabs, the health filter and the stat chips are computed in the browser, so every client is loaded
  // (200 per request) and shown 50 at a time. Search and billing type are filtered by the server.
  const { items: clients, isLoading, isError } = usePagedList<Client>("/api/clients", {
    params: { search: search || undefined, category: category !== "ALL" ? category : undefined },
    all: true,
  });
  const [page, setPage] = usePageState(`${search}|${category}|${health}|${contractFilter}`);
  const { data: users } = useListUsers({
    query: { enabled: canManageModule(user, "team"), queryKey: getListUsersQueryKey() },
  });

  const editClient: Client | null = editClientState ? (clients ?? []).find((c) => c.id === editClientState.id) ?? editClientState : null;

  const createMutation = useCreateClient({
    mutation: {
      onSuccess: () => {
        toast.success("Client created successfully.");
        qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
        setDialogOpen(false);
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to create client")),
    },
  });

  const updateMutation = useUpdateClient({
    mutation: {
      onSuccess: () => {
        toast.success("Client updated successfully.");
        qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
        setDialogOpen(false);
        setEditClient(null);
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to update client")),
    },
  });

  const confirmAction = useConfirm();
  const deleteMutation = useDeleteClient({
    mutation: {
      onSuccess: () => {
        toast.success("Client deleted");
        qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
      },
      onError: (err: unknown) => toast.error(serverMessage(err, "Failed to delete client")),
    },
  });

  const { register, handleSubmit, control, reset, setValue, formState: { errors, isDirty } } = useForm<ClientFormValues>({
    defaultValues: EMPTY_CLIENT_FORM,
  });

  const openAdd = () => {
    reset(EMPTY_CLIENT_FORM);
    setEditClient(null);
    setDialogOpen(true);
  };

  const openEdit = (c: Client) => {
    setEditClient(c);
    const parsed = extractClientFields(c);
    reset({
      companyName: c.companyName,
      contactPerson: c.contactPerson ?? "",
      phone: c.phone ?? "",
      email: c.email ?? "",
      category: c.category ?? "RETAINER",
      health: c.health ?? "GREEN",
      serviceType: parsed.rawServiceType || c.serviceType || "Social Media",
      platforms: parsed.rawPlatforms || c.platforms || "",
      targetAudience: parsed.rawTargetAudience || c.targetAudience || "",
      notes: parsed.notes || "",
      assignedTo: c.assignedTo ?? "",
    });
    setDialogOpen(true);
  };

  const onSubmit = (data: ClientFormValues) => {
    const clearing = Boolean(editClient);
    // Optional fields: empty string means "clear" when editing (null) and "not provided" when creating.
    const opt = (v: string): string | null | undefined => (v?.trim() ? v.trim() : clearing ? null : undefined);
    const payload: ClientInput = {
      companyName: data.companyName.trim(),
      contactPerson: opt(data.contactPerson),
      phone: opt(data.phone),
      email: opt(data.email),
      category: data.category,
      health: data.health || "GREEN",
      serviceType: opt(data.serviceType),
      platforms: opt(data.platforms),
      targetAudience: opt(data.targetAudience),
      notes: opt(data.notes),
      assignedTo: data.assignedTo && data.assignedTo !== "UNASSIGNED" ? data.assignedTo : clearing ? null : undefined,
    };

    if (editClient) {
      updateMutation.mutate({ id: editClient.id, data: payload });
    } else {
      createMutation.mutate({ data: payload });
    }
  };

  const filtered = (clients ?? []).filter((c) => {
    if (health !== "ALL" && c.health !== health) return false;
    const st = c.status || "ACTIVE";
    if (contractFilter === "ACTIVE" && st !== "ACTIVE") return false;
    if (contractFilter === "CONTRACT_PAUSED" && st !== "CONTRACT_PAUSED") return false;
    if (contractFilter === "CONTRACT_CLOSED" && st !== "CONTRACT_CLOSED") return false;
    if (contractFilter === "NEEDS_REVIVAL" && (st === "ACTIVE" || !c.targetRevivalDate)) return false;
    return true;
  });

  const totalActive    = (clients ?? []).filter((c) => !c.status || c.status === "ACTIVE").length;
  const totalPaused    = (clients ?? []).filter((c) => c.status === "CONTRACT_PAUSED").length;
  const totalClosed    = (clients ?? []).filter((c) => c.status === "CONTRACT_CLOSED").length;
  const totalRevival   = (clients ?? []).filter((c) => (c.status === "CONTRACT_PAUSED" || c.status === "CONTRACT_CLOSED") && Boolean(c.targetRevivalDate)).length;

  const statChips = [
    { label: "Total Clients",     value: clients?.length ?? 0, accent: "border-l-primary",      icon: <Building2 className="h-4 w-4" /> },
    { label: "Active Clients",    value: totalActive,          accent: "border-l-emerald-500",  icon: <HeartHandshake className="h-4 w-4" /> },
    { label: "Paused Contracts",  value: totalPaused,          accent: "border-l-amber-400",    icon: <PauseCircle className="h-4 w-4" /> },
    { label: "Closed / Revive",   value: totalClosed,          accent: "border-l-slate-400",    icon: <Clock className="h-4 w-4" /> },
  ];

  return (
    <div className="p-6 space-y-6 animated-fade-in">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold font-heading flex items-center gap-2">
            <Users className="h-6 w-6 text-primary" /> Clients & Contract Lifecycle
          </h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {filtered.length} of {clients?.length ?? 0} clients shown • Active, paused contracts, and revival pipeline
          </p>
        </div>
        {isAdmin && (
          <Button onClick={openAdd} data-testid="add-client-btn" className="gap-2 btn-micro-anim shadow-sm">
            <Plus className="h-4 w-4" /> Add Client
          </Button>
        )}
      </div>

      {/* Stat chips */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {statChips.map(({ label, value, accent, icon }) => (
          <div key={label} className={cn("bg-card border border-l-[3px] rounded-xl p-4 scale-hover shadow-xs", accent)}>
            <div className="flex items-start justify-between">
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">{label}</p>
                <p className="text-2xl font-bold font-heading mt-1">{value}</p>
              </div>
              <div className="p-2 rounded-xl bg-primary/10 text-primary shrink-0">{icon}</div>
            </div>
          </div>
        ))}
      </div>

      {/* Contract Lifecycle Filter Tabs */}
      <div className="flex items-center gap-1.5 p-1 bg-muted/60 rounded-xl border border-border flex-wrap">
        <Button
          size="sm"
          variant={contractFilter === "ALL" ? "default" : "ghost"}
          onClick={() => setContractFilter("ALL")}
          className="text-xs h-7 rounded-lg"
        >
          All Clients ({clients?.length ?? 0})
        </Button>
        <Button
          size="sm"
          variant={contractFilter === "ACTIVE" ? "default" : "ghost"}
          onClick={() => setContractFilter("ACTIVE")}
          className="text-xs h-7 rounded-lg text-emerald-700 dark:text-emerald-400 font-medium"
        >
          Active Contracts ({totalActive})
        </Button>
        <Button
          size="sm"
          variant={contractFilter === "CONTRACT_PAUSED" ? "default" : "ghost"}
          onClick={() => setContractFilter("CONTRACT_PAUSED")}
          className="text-xs h-7 rounded-lg text-amber-700 dark:text-amber-400 font-medium"
        >
          Paused Deals ({totalPaused})
        </Button>
        <Button
          size="sm"
          variant={contractFilter === "CONTRACT_CLOSED" ? "default" : "ghost"}
          onClick={() => setContractFilter("CONTRACT_CLOSED")}
          className="text-xs h-7 rounded-lg"
        >
          Closed Contracts ({totalClosed})
        </Button>
        <Button
          size="sm"
          variant={contractFilter === "NEEDS_REVIVAL" ? "default" : "ghost"}
          onClick={() => setContractFilter("NEEDS_REVIVAL")}
          className="text-xs h-7 rounded-lg text-purple-700 dark:text-purple-400 font-medium"
        >
          Revival Targets ({totalRevival})
        </Button>
      </div>

      {/* Search & Billing/Health Filters */}
      <div className="flex flex-wrap items-center gap-3">
        <SearchBar
          placeholder="Search clients…"
          value={search}
          onChange={setSearch}
          className="flex-1 min-w-48 max-w-80"
          data-testid="client-search"
        />
        <Select value={category} onValueChange={(val) => setCategory(val ?? "ALL")}>
          <SelectTrigger aria-label="Billing Type" className="w-36" data-testid="category-filter">
            <SelectValue placeholder="Billing Type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All Billings</SelectItem>
            <SelectItem value="RETAINER">Retainer</SelectItem>
            <SelectItem value="ONE_TIME">One-Time</SelectItem>
            <SelectItem value="PARTNER">Partner</SelectItem>
            <SelectItem value="LEAD">Lead</SelectItem>
            <SelectItem value="INACTIVE">Inactive</SelectItem>
            <SelectItem value="CHURNED">Churned</SelectItem>
          </SelectContent>
        </Select>
        <Select value={health} onValueChange={(val) => setHealth(val ?? "ALL")}>
          <SelectTrigger aria-label="Health" className="w-32" data-testid="health-filter">
            <SelectValue placeholder="Health" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All Health</SelectItem>
            <SelectItem value="GREEN">Healthy</SelectItem>
            <SelectItem value="YELLOW">At Risk</SelectItem>
            <SelectItem value="RED">Critical</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {/* Error state */}
      {isError && (
        <div className="flex items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Failed to load clients. Please refresh the page.
        </div>
      )}

      {/* Grid */}
      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <Card key={i}><CardContent className="p-5"><Skeleton className="h-28" /></CardContent></Card>
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20">
          <div className="inline-flex p-4 rounded-2xl bg-muted/60 mb-4">
            <Building2 className="h-10 w-10 text-muted-foreground" />
          </div>
          <p className="font-semibold text-foreground">No clients found</p>
          <p className="text-sm text-muted-foreground mt-1">
            {search || category !== "ALL" || health !== "ALL"
              ? "Try adjusting your search or filters"
              : "Add your first client to get started"}
          </p>
          {!search && category === "ALL" && health === "ALL" && isAdmin && (
            <Button onClick={openAdd} className="mt-4 gap-2 btn-micro-anim" size="sm">
              <Plus className="h-4 w-4" /> Add Client
            </Button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {paginate(filtered, page).map((c) => {
            const healthInfo = HEALTH_MAP[c.health ?? "GREEN"] ?? HEALTH_MAP.GREEN;
            const borderAccent = c.health === "GREEN" ? "border-l-emerald-500" : c.health === "YELLOW" ? "border-l-amber-400" : "border-l-rose-500";
            return (
              <Card key={c.id} className={cn("scale-hover border-l-[3px] group", borderAccent)}>
                <CardContent className="p-5">
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex items-center gap-3 min-w-0">
                      {/* Logo / Avatar */}
                      <div className={cn(
                        "h-10 w-10 rounded-xl border border-border overflow-hidden flex items-center justify-center shrink-0 text-sm font-bold",
                        c.logoUrl ? "" : "bg-gradient-to-br from-primary/20 to-primary/5 text-primary"
                      )}>
                        {c.logoUrl ? (
                          <img src={c.logoUrl} alt={c.companyName} className="h-full w-full object-cover" />
                        ) : (
                          c.companyName.split(" ").map(w => w[0]).join("").slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <Link href={`/clients/${c.id}`} className="link-hit font-semibold text-foreground hover:text-primary transition-colors line-clamp-1 text-sm">
                          {c.companyName}
                        </Link>
                        {c.contactPerson && (
                          <p className="text-xs text-muted-foreground truncate mt-0.5">{c.contactPerson}</p>
                        )}
                      </div>
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity">
                        {c.status === "CONTRACT_PAUSED" || c.status === "CONTRACT_CLOSED" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 text-xs gap-1 border-emerald-300 text-emerald-700 hover:bg-emerald-50"
                            title="Revive Client Contract"
                            onClick={() => handleReviveClient(c)}
                            disabled={contractBusy}
                          >
                            <PlayCircle className="h-3.5 w-3.5" /> Revive
                          </Button>
                        ) : (
                          <Button aria-label="Pause or Close Contract (Preserves client data for future revival)"
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-amber-700 dark:text-amber-400 hover:text-amber-700"
                            title="Pause or Close Contract (Preserves client data for future revival)"
                            onClick={() => {
                              setCloseTargetClient(c);
                              setCloseAction("PAUSE");
                              setCloseReason("Budget Freeze");
                              setTargetRevivalDate("");
                              setContractNotes("");
                              setCloseDialogOpen(true);
                            }}
                          >
                            <PauseCircle className="h-3.5 w-3.5" />
                          </Button>
                        )}
                        <Button aria-label="Edit client" size="icon" variant="ghost" className="h-7 w-7" onClick={() => openEdit(c)} data-testid={`edit-client-${c.id}`}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button aria-label="Delete client" size="icon" variant="ghost" className="h-7 w-7 text-destructive hover:text-destructive" onClick={async () => { if (await confirmAction({ title: `Delete ${c.companyName}?`, description: "This deletes the client and can affect its linked projects, invoices and content. This cannot be undone from the app.", confirmLabel: "Delete" })) deleteMutation.mutate({ id: c.id }); }} data-testid={`delete-client-${c.id}`}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    )}
                  </div>

                  {/* Status, Billing, and Payment Behavior Badges */}
                  <div className="flex flex-wrap gap-1.5 mb-2.5">
                    {(() => {
                      const contractSt = CONTRACT_STATUS_MAP[c.status || "ACTIVE"] || CONTRACT_STATUS_MAP.ACTIVE;
                      const paymentBeh = PAYMENT_BEHAVIOR_MAP[c.paymentBehavior || "ON_TIME"] || PAYMENT_BEHAVIOR_MAP.ON_TIME;
                      return (
                        <>
                          <Badge variant="outline" className={cn("text-xs border font-medium", contractSt.className)}>
                            {contractSt.label}
                          </Badge>
                          <Badge variant="outline" className={cn("text-xs border font-medium", paymentBeh.className)}>
                            {paymentBeh.label}
                          </Badge>
                          <Badge variant="outline" className={cn("text-xs border", healthInfo.className)}>
                            {healthInfo.label}
                          </Badge>
                          <Badge variant="secondary" className="text-xs">
                            {clientCategoryLabel(c.category)}
                          </Badge>
                        </>
                      );
                    })()}
                  </div>

                  {/* Paused / Closed Contract Information & Revival Banner */}
                  {(c.status === "CONTRACT_PAUSED" || c.status === "CONTRACT_CLOSED") && (
                    <div className="mb-3 p-2.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/60 text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-amber-800 dark:text-amber-300">
                          {c.status === "CONTRACT_PAUSED" ? "Contract Paused" : "Contract Closed"}
                        </span>
                        {c.targetRevivalDate && (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-purple-700 dark:text-purple-300 bg-purple-50 dark:bg-purple-950/40 px-1.5 py-0.5 rounded">
                            <Calendar className="h-3 w-3" /> Target: {c.targetRevivalDate}
                          </span>
                        )}
                      </div>
                      {c.closeReason && (
                        <p className="text-muted-foreground text-xs">Reason: {c.closeReason}</p>
                      )}
                      <Button
                        size="sm"
                        variant="outline"
                        className="w-full mt-1.5 h-6 text-xs text-emerald-700 bg-white hover:bg-emerald-50 border-emerald-300 dark:bg-transparent dark:text-emerald-300 dark:hover:bg-emerald-950/40 dark:border-emerald-700 gap-1.5 shadow-xs"
                        onClick={() => handleReviveClient(c)}
                        disabled={contractBusy}
                      >
                        <PlayCircle className="h-3.5 w-3.5" /> 1-Click Revive Client
                      </Button>
                    </div>
                  )}

                  <div className="space-y-1.5 text-xs text-muted-foreground pt-1 border-t border-border/50">
                    {c.phone && (
                      <div className="flex items-center gap-1.5 mt-1.5">
                        <Phone className="h-3 w-3 shrink-0" />
                        <span>{c.phone}</span>
                      </div>
                    )}
                    {c.email && (
                      <div className="flex items-center gap-1.5">
                        <Mail className="h-3 w-3 shrink-0" />
                        <span className="truncate">{c.email}</span>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
      <Pagination page={page} total={filtered.length} onPageChange={setPage} noun="clients" />

      {/* Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen} unsavedChanges={isDirty}>
        <DialogContent className="max-w-2xl max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editClient ? "Edit Client" : "Add Client"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4 mt-2">
            <WriteWithAI
              context="client"
              onFill={(fields) => {
                const fill = (key: keyof ClientFormValues) => {
                  const v = fields[key];
                  if (typeof v === "string" && v) setValue(key, v, { shouldDirty: true });
                };
                (["companyName", "contactPerson", "email", "phone", "notes", "category"] as const).forEach(fill);
              }}
            />
            
            {/* Client Name */}
            <div className="space-y-1.5">
              <Label>Client Name *</Label>
              <Input aria-label="Client Name"
                {...register("companyName", { required: "Required", validate: (v) => v.trim().length > 0 || "Required" })}
                placeholder="Acme Corp"
                aria-invalid={!!errors.companyName}
              />
              {errors.companyName && <p className="text-xs text-destructive">{errors.companyName.message}</p>}
            </div>

            {/* Contact Person & Billing Category */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Contact Person</Label>
                <Input aria-label="Contact Person" {...register("contactPerson")} placeholder="John Doe" />
              </div>
              <div className="space-y-1.5">
                <Label>Billing Category</Label>
                <Controller
                  control={control}
                  name="category"
                  render={({ field }) => (
                    <Select value={field.value ?? "RETAINER"} onValueChange={field.onChange}>
                      <SelectTrigger aria-label="Billing Category"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="RETAINER">Retainer</SelectItem>
                        <SelectItem value="ONE_TIME">One-Time</SelectItem>
                        <SelectItem value="PARTNER">Partner</SelectItem>
                        <SelectItem value="LEAD">Lead</SelectItem>
                        <SelectItem value="INACTIVE">Inactive</SelectItem>
                        <SelectItem value="CHURNED">Churned</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
            </div>

            {/* Email & Phone */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Email</Label>
                <Input aria-label="Email" {...register("email")} type="email" placeholder="contact@client.com" aria-invalid={!!errors.email} />
              </div>
              <div className="space-y-1.5">
                <Label>Phone</Label>
                <Input aria-label="Phone" type="tel" inputMode="tel" {...register("phone", { validate: (v) => isValidPhone(v ?? "") || PHONE_ERROR })} placeholder="+91 98765 43210" aria-invalid={!!errors.phone} />
                {errors.phone && <p className="text-xs text-destructive">{errors.phone.message}</p>}
              </div>
            </div>

            {/* Service & Platforms */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Service</Label>
                <Input aria-label="Service" {...register("serviceType")} placeholder="e.g. Social Media Management, Website Dev" />
              </div>
              <div className="space-y-1.5">
                <Label>Platforms</Label>
                <Input aria-label="Platforms" {...register("platforms")} placeholder="e.g. Instagram, Facebook, LinkedIn" />
              </div>
            </div>

            {/* Target Audience */}
            <div className="space-y-1.5">
              <Label>Target Audience</Label>
              <Input aria-label="Target Audience" {...register("targetAudience")} placeholder="e.g. Gen Z, B2B Professionals" />
            </div>

            {/* Notes & Directives */}
            <div className="space-y-1.5 pt-2 border-t border-border">
              <Label className="font-semibold text-foreground">Notes & Directives</Label>
              <Textarea aria-label="Notes & Directives"
                {...register("notes")}
                placeholder="Client instructions, brand guidelines, important reminders, internal comments, meeting notes..."
                rows={3}
              />
            </div>

            {isAdmin && (
              <div className="space-y-1.5 pt-2">
                <Label>Assigned Employee / Account Manager</Label>
                <Controller
                  control={control}
                  name="assignedTo"
                  render={({ field }) => (
                    <Select value={field.value ?? ""} onValueChange={field.onChange}>
                      <SelectTrigger aria-label="Assigned Employee / Account Manager"><SelectValue placeholder="Unassigned (All Admins)" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="UNASSIGNED">Unassigned (All Admins)</SelectItem>
                        {(users ?? []).map((u) => (
                          <SelectItem key={u.id} value={u.id}>
                            {u.name} ({u.email})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
            )}

            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createMutation.isPending || updateMutation.isPending} data-testid="save-client-btn">
                {editClient ? "Save Changes" : "Add Client"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Close or Pause Contract Dialog */}
      <Dialog open={closeDialogOpen} onOpenChange={setCloseDialogOpen}>
        <DialogContent className="sm:max-w-lg max-w-[calc(100%-2rem)] max-h-[85dvh] flex flex-col p-6 gap-0">
          <DialogHeader className="pb-3 border-b border-border/40 shrink-0">
            <DialogTitle className="flex items-center gap-2 text-base font-semibold">
              <PauseCircle className="h-5 w-5 text-amber-700 dark:text-amber-400 shrink-0" />
              <span>Contract Lifecycle: {closeTargetClient?.companyName}</span>
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto pr-1 py-3 space-y-4">
            <div className="p-3.5 bg-blue-50/70 dark:bg-blue-950/30 rounded-lg border border-blue-200/80 dark:border-blue-900/60 text-xs text-blue-900 dark:text-blue-200">
              <p className="font-semibold mb-1 flex items-center gap-1.5">
                Preserve All Historical Records
              </p>
              <p className="leading-relaxed text-blue-800 dark:text-blue-300">
                Closing or pausing this contract keeps all client invoices, proposals, tasks, and project history 100% intact. You can revive this client with 1 click at any time.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Action *</Label>
              <Select value={closeAction} onValueChange={(v) => setCloseAction(v === "CLOSE" ? "CLOSE" : "PAUSE")}>
                <SelectTrigger aria-label="Action" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="PAUSE">Pause Contract (Temporary Hold / Seasonal Break)</SelectItem>
                  <SelectItem value="CLOSE">Close Deal / Conclude Contract Term</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Reason *</Label>
              <Select value={closeReason} onValueChange={(v) => setCloseReason(v ?? "Other")}>
                <SelectTrigger aria-label="Reason" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="Budget Freeze">Client Budget Freeze</SelectItem>
                  <SelectItem value="Seasonal Break">Seasonal Break / Festive Off-season</SelectItem>
                  <SelectItem value="Project Completed">Scope / Project Completed</SelectItem>
                  <SelectItem value="Internal Restructuring">Client Internal Restructuring</SelectItem>
                  <SelectItem value="Agency Switch">Switching Vendors Temporarily</SelectItem>
                  <SelectItem value="Contract Concluded">Contract Concluded on Friendly Terms</SelectItem>
                  <SelectItem value="Other">Other Reason</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Target Revival Date (Optional)</Label>
              <Input aria-label="Target Revival Date (Optional)"
                type="date"
                className="w-full"
                value={targetRevivalDate}
                onChange={e => setTargetRevivalDate(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Set when you expect to follow up or revive this client (e.g. in 2-3 months).
              </p>
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs font-medium">Internal Handover / Accounting Notes</Label>
              <Textarea aria-label="Internal Handover / Accounting Notes"
                rows={3}
                className="w-full resize-none text-xs"
                placeholder="e.g. Retainer paused for Q3. Promised to reconnect for Diwali campaign in October."
                value={contractNotes}
                onChange={e => setContractNotes(e.target.value)}
              />
            </div>
          </div>

          <DialogFooter className="pt-3 border-t border-border/40 shrink-0">
            <Button variant="outline" onClick={() => setCloseDialogOpen(false)}>Cancel</Button>
            <Button
              className="bg-amber-700 hover:bg-amber-800 text-white font-medium shadow-xs"
              onClick={handleCloseContract}
              disabled={contractBusy}
            >
              {closeAction === "PAUSE" ? "Pause Contract" : "Conclude Contract"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
