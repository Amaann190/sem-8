import { round2, toNumber } from "./money";

export interface ProposalTier { id: string; name: string; price: number; description?: string }
export interface ProposalAddOn { id: string; name: string; price: number; description?: string }

export class ProposalSelectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProposalSelectionError";
  }
}

export interface PricedProposal {
  tierId: string | null;
  addOnIds: string[];
  /** One entry per priced line (the tier, or the proposal value when it has no tiers, then each add-on). */
  items: { description: string; qty: number; unitPrice: number }[];
  /** Sum of the item prices before tax. */
  subtotal: number;
}

function price(value: unknown, what: string): number {
  const n = toNumber(value, NaN);
  if (!Number.isFinite(n) || n < 0) throw new ProposalSelectionError(`${what} has no valid price`);
  return round2(n);
}

/**
 * The price a client agrees to when they accept a proposal, from the proposal's OWN tiers and add-ons (never from
 * numbers sent by the client): the chosen tier's price (or the proposal value when it has no tiers) plus every
 * selected add-on. Throws ProposalSelectionError (400) for an unknown tier or add-on, or no tier when tiers exist.
 */
export function priceProposalSelection(
  proposal: { title?: string | null; value?: unknown; pricingTiers?: unknown; optionalAddOns?: unknown; selectedTierId?: string | null },
  chosenTierId: unknown,
  chosenAddOnIds: unknown,
): PricedProposal {
  const tiers = (Array.isArray(proposal.pricingTiers) ? proposal.pricingTiers : []) as ProposalTier[];
  const addOns = (Array.isArray(proposal.optionalAddOns) ? proposal.optionalAddOns : []) as ProposalAddOn[];
  const title = (proposal.title || "Proposal").trim() || "Proposal";

  if (chosenTierId !== undefined && chosenTierId !== null && typeof chosenTierId !== "string") {
    throw new ProposalSelectionError("Unknown pricing tier");
  }
  if (chosenAddOnIds !== undefined && chosenAddOnIds !== null && !Array.isArray(chosenAddOnIds)) {
    throw new ProposalSelectionError("selectedAddOnIds must be a list");
  }

  const items: PricedProposal["items"] = [];
  let tierId: string | null = null;
  if (tiers.length > 0) {
    tierId = (typeof chosenTierId === "string" && chosenTierId) || proposal.selectedTierId || null;
    if (!tierId) throw new ProposalSelectionError("Choose a pricing tier to accept this proposal");
    const tier = tiers.find((t) => t.id === tierId);
    if (!tier) throw new ProposalSelectionError("Unknown pricing tier");
    items.push({ description: `${title} - ${tier.name}`, qty: 1, unitPrice: price(tier.price, `Tier "${tier.name}"`) });
  } else {
    if (typeof chosenTierId === "string" && chosenTierId) throw new ProposalSelectionError("Unknown pricing tier");
    const base = round2(toNumber(proposal.value, 0));
    if (base > 0) items.push({ description: title, qty: 1, unitPrice: base });
  }

  const addOnIds: string[] = [];
  for (const raw of (chosenAddOnIds ?? []) as unknown[]) {
    if (typeof raw !== "string" || !addOns.some((a) => a.id === raw)) throw new ProposalSelectionError("Unknown add-on");
    if (!addOnIds.includes(raw)) addOnIds.push(raw);
  }
  for (const id of addOnIds) {
    const addOn = addOns.find((a) => a.id === id)!;
    items.push({ description: `${title} - add-on: ${addOn.name}`, qty: 1, unitPrice: price(addOn.price, `Add-on "${addOn.name}"`) });
  }

  const subtotal = round2(items.reduce((sum, i) => sum + i.unitPrice * i.qty, 0));
  return { tierId, addOnIds, items, subtotal };
}
