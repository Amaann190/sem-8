import { useState, useEffect } from "react";
import { useRoute } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, Sparkles, ShieldCheck, PenTool } from "lucide-react";
import { apiJson } from "@/lib/api-fetch";
import { serverMessage } from "@/lib/server-error";
import { formatINR } from "@/lib/money";

interface PricingTier {
  id: string;
  name?: string;
  description?: string;
  price?: number | string | null;
  features?: string[];
}

interface AddOn {
  id: string;
  name?: string;
  description?: string;
  price?: number | string | null;
}

/** What the public proposal endpoint returns (only the fields this page reads). */
interface PublicProposal {
  title?: string | null;
  clientName?: string | null;
  scope?: string | null;
  scopeSummary?: string | null;
  value?: number | string | null;
  totalAmount?: number | string | null;
  status?: string | null;
  validUntil?: string | null;
  /** Past its "valid until" day and never signed: it can no longer be accepted. */
  expired?: boolean;
  signedAt?: string | null;
  signatureName?: string | null;
  pricingTiers?: PricingTier[] | null;
  optionalAddOns?: AddOn[] | null;
  selectedTierId?: string | null;
  selectedAddOnIds?: string[] | null;
}

export default function ProposalSharePage({ params: propParams }: { params?: { token?: string } } = {}) {
  const [, routeParams] = useRoute("/share/proposal/:token");
  const queryToken = typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("proposal") || new URLSearchParams(window.location.search).get("token")
    : null;
  const token = propParams?.token || routeParams?.token || queryToken;

  const [loading, setLoading] = useState(true);
  const [proposal, setProposal] = useState<PublicProposal | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [selectedTierId, setSelectedTierId] = useState<string>("");
  const [selectedAddOnIds, setSelectedAddOnIds] = useState<string[]>([]);
  const [signerName, setSignerName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [signedSuccess, setSignedSuccess] = useState(false);

  useEffect(() => {
    if (!token) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    apiJson<PublicProposal>(`/api/public/proposals/${encodeURIComponent(token)}`)
      .then((data) => {
        if (cancelled) return;
        setProposal(data);
        if (data.selectedTierId) setSelectedTierId(data.selectedTierId);
        if (Array.isArray(data.selectedAddOnIds)) setSelectedAddOnIds(data.selectedAddOnIds);
        if (data.status === "ACCEPTED" || data.status === "APPROVED" || data.signedAt) setSignedSuccess(true);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(serverMessage(err, "Proposal not found or expired"));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [token]);

  if (loading) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="text-center space-y-3">
          <div className="h-10 w-10 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="text-sm font-semibold text-muted-foreground">Loading interactive proposal…</p>
        </div>
      </div>
    );
  }

  if (error || !proposal) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full bg-card border border-border p-8 rounded-2xl text-center space-y-4 shadow-lg">
          <div className="h-14 w-14 rounded-full bg-red-100 text-red-700 flex items-center justify-center mx-auto text-2xl font-bold dark:bg-red-500/15 dark:text-red-300">
            ✕
          </div>
          <h1 className="text-xl font-bold">Proposal Link Unavailable</h1>
          <p className="text-sm text-muted-foreground">{error || "This proposal link may have expired or is invalid."}</p>
        </div>
      </div>
    );
  }

  // Only tiers and add-ons that exist on the proposal are offered. When it has no tiers, one summary card shows
  // the proposal value and no tier id is sent (the server rejects an id it does not know).
  const serverTiers: PricingTier[] = Array.isArray(proposal.pricingTiers) ? proposal.pricingTiers : [];
  const hasRealTiers = serverTiers.length > 0;
  const tiers: PricingTier[] = hasRealTiers
    ? serverTiers
    : [{ id: "proposal-value", name: proposal.title || "Proposed engagement", price: Number(proposal.value ?? proposal.totalAmount) || 0 }];
  const addOns: AddOn[] = Array.isArray(proposal.optionalAddOns) ? proposal.optionalAddOns : [];

  const activeTier = tiers.find((t) => t.id === selectedTierId) || tiers[0];
  const tierPrice = activeTier ? Number(activeTier.price) || 0 : 0;
  const addOnsTotal = addOns
    .filter((a) => selectedAddOnIds.includes(a.id))
    .reduce((sum, a) => sum + (Number(a.price) || 0), 0);
  const totalInvestment = tierPrice + addOnsTotal;

  const handleAccept = async () => {
    if (submitting) return;
    if (!signerName.trim()) {
      toast.error("Please enter your legal full name to sign this agreement");
      return;
    }

    try {
      setSubmitting(true);
      await apiJson(`/api/public/proposals/${encodeURIComponent(token ?? "")}/accept`, {
        method: "POST",
        body: {
          ...(hasRealTiers && activeTier ? { selectedTierId: activeTier.id } : {}),
          selectedAddOnIds,
          signatureName: signerName.trim(),
        },
      });

      setSignedSuccess(true);
      toast.success("Proposal successfully signed and verified!");
    } catch (err: unknown) {
      toast.error(serverMessage(err, "Failed to accept proposal"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh bg-slate-50 dark:bg-slate-950 py-12 px-4 sm:px-6">
      <div className="max-w-4xl mx-auto space-y-8">
        {/* Brand Header */}
        <div className="flex items-center justify-between border-b border-border pb-6 flex-wrap gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-8 w-8 rounded-lg bg-primary text-primary-foreground font-black flex items-center justify-center text-sm">
                AO
              </span>
              <span className="font-bold text-lg tracking-tight font-heading">AGENCY OS</span>
            </div>
          </div>
          <Badge className="bg-primary/10 text-primary border-primary/20 text-xs px-3 py-1">
            Official Client Proposal
          </Badge>
        </div>

        {/* Title & Scope */}
        <div className="space-y-3">
          <h1 className="text-3xl font-extrabold tracking-tight font-heading">{proposal.title}</h1>
          <p className="text-muted-foreground text-sm">
            Prepared exclusively for <strong className="text-foreground">{proposal.clientName}</strong>
          </p>
          {(typeof proposal.scope === "string" ? proposal.scope : proposal.scopeSummary) && (
            <div className="p-4 rounded-xl bg-card border border-border text-sm leading-relaxed whitespace-pre-wrap">
              {typeof proposal.scope === "string" ? proposal.scope : proposal.scopeSummary}
            </div>
          )}
        </div>

        {/* Pricing Tiers */}
        <div className="space-y-4">
          <h2 className="text-lg font-bold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" /> Select Retainer Tier
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {tiers.map((tier) => {
              const isSelected = activeTier?.id === tier.id;
              return (
                <div
                  key={tier.id}
                  role="button"
                  tabIndex={signedSuccess ? -1 : 0}
                  aria-pressed={isSelected}
                  onClick={() => !signedSuccess && setSelectedTierId(tier.id)}
                  onKeyDown={(e) => { if (!signedSuccess && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); setSelectedTierId(tier.id); } }}
                  className={`p-5 rounded-2xl border-2 transition-all cursor-pointer ${
                    isSelected
                      ? "border-primary bg-primary/[0.03] shadow-md ring-2 ring-primary/20"
                      : "border-border bg-card hover:border-border/80"
                  } ${signedSuccess ? "cursor-default" : ""}`}
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <h3 className="font-bold text-base">{tier.name}</h3>
                      <p className="text-xs text-muted-foreground mt-1">{tier.description}</p>
                    </div>
                    {isSelected && (
                      <CheckCircle2 className="h-5 w-5 text-primary shrink-0" />
                    )}
                  </div>
                  <div className="mt-4 pt-3 border-t border-border flex items-baseline gap-1">
                    <span className="text-2xl font-black font-heading flex items-center">
                      {formatINR(Number(tier.price) || 0, { decimals: 0 })}
                    </span>
                    <span className="text-xs text-muted-foreground">/ month</span>
                  </div>
                  {Array.isArray(tier.features) && tier.features.length > 0 && (
                    <ul className="mt-3 space-y-1.5 text-xs text-muted-foreground">
                      {tier.features.map((f, i) => (
                        <li key={i} className="flex items-center gap-2">
                          <span className="text-primary font-bold">✓</span> {f}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Optional Add-Ons */}
        {addOns.length > 0 && (
          <div className="space-y-4">
            <h2 className="text-lg font-bold">Optional Accelerators & Add-Ons</h2>
            <div className="space-y-3">
              {addOns.map((addon) => {
                const isChecked = selectedAddOnIds.includes(addon.id);
                return (
                  <div
                    key={addon.id}
                    role="checkbox"
                    aria-checked={isChecked}
                    tabIndex={signedSuccess ? -1 : 0}
                    onKeyDown={(e) => {
                      if (!signedSuccess && (e.key === "Enter" || e.key === " ")) {
                        e.preventDefault();
                        setSelectedAddOnIds((ids) => (ids.includes(addon.id) ? ids.filter((id) => id !== addon.id) : [...ids, addon.id]));
                      }
                    }}
                    onClick={() => {
                      if (signedSuccess) return;
                      if (isChecked) {
                        setSelectedAddOnIds(selectedAddOnIds.filter((id) => id !== addon.id));
                      } else {
                        setSelectedAddOnIds([...selectedAddOnIds, addon.id]);
                      }
                    }}
                    className={`p-4 rounded-xl border flex items-center justify-between gap-4 transition-all cursor-pointer ${
                      isChecked ? "border-primary/50 bg-primary/[0.02]" : "border-border bg-card"
                    } ${signedSuccess ? "cursor-default" : ""}`}
                  >
                    <div className="flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        readOnly
                        tabIndex={-1}
                        aria-hidden="true"
                        className="h-4 w-4 rounded text-primary focus:ring-primary"
                      />
                      <div>
                        <p className="font-semibold text-sm">{addon.name}</p>
                        <p className="text-xs text-muted-foreground">{addon.description}</p>
                      </div>
                    </div>
                    <span className="font-bold text-sm text-foreground shrink-0 flex items-center">
                      +{formatINR(Number(addon.price) || 0, { decimals: 0 })}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Investment Summary */}
        <div className="p-6 rounded-2xl bg-card border-2 border-primary/20 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-border pb-4">
            <div>
              <p className="text-xs uppercase font-bold text-muted-foreground tracking-wider">Total Monthly Investment</p>
              <p className="text-3xl font-extrabold font-heading text-primary flex items-center mt-1">
                {formatINR(totalInvestment, { decimals: 0 })}
                <span className="text-xs font-normal text-muted-foreground ml-2">+ applicable GST</span>
              </p>
            </div>
            <ShieldCheck className="h-8 w-8 text-emerald-700 dark:text-emerald-400" />
          </div>

          {signedSuccess ? (
            <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-center space-y-2">
              <CheckCircle2 className="h-8 w-8 text-emerald-700 dark:text-emerald-400 mx-auto" />
              <h3 className="font-bold text-base text-emerald-900 dark:text-emerald-100">
                Proposal Signed & Confirmed!
              </h3>
              <p className="text-xs text-emerald-700 dark:text-emerald-300">
                Signed by: <strong>{proposal.signatureName || signerName}</strong>
              </p>
            </div>
          ) : proposal.expired ? (
            <div role="status" className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-center space-y-1">
              <h3 className="font-bold text-base text-amber-900 dark:text-amber-100">This proposal has expired</h3>
              <p className="text-xs text-amber-800 dark:text-amber-200">
                It was valid until {proposal.validUntil?.slice(0, 10)}. Please ask the agency for an updated proposal.
              </p>
            </div>
          ) : (
            <div className="space-y-4 pt-2">
              <div className="space-y-1.5">
                <label className="text-xs font-bold uppercase tracking-wider flex items-center gap-1.5 text-muted-foreground">
                  <PenTool className="h-3.5 w-3.5" /> Sign Proposal Digitally
                </label>
                <Input
                  aria-label="Your legal full name"
                  placeholder="Type your legal full name (e.g. John Doe, CEO)"
                  value={signerName}
                  onChange={(e) => setSignerName(e.target.value)}
                  className="font-serif italic text-base border-primary/40 focus-visible:ring-primary"
                />
                <p className="text-xs text-muted-foreground">
                  By clicking Accept, you agree to AGENCY OS terms of engagement and authorize generation of onboarding quotation/invoice.
                </p>
              </div>

              <Button
                size="lg"
                className="w-full gap-2 font-bold text-base bg-emerald-700 hover:bg-emerald-800 text-white shadow-md cursor-pointer"
                disabled={submitting || !signerName.trim()}
                onClick={handleAccept}
              >
                <CheckCircle2 className="h-5 w-5" />
                {submitting ? "Signing & Launching…" : "Accept & Digitally Sign Proposal"}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

