export const STAGES = [
  { key: "LEAD", label: "Lead", color: "border-t-slate-400" },
  { key: "CONTACTED", label: "Contacted", color: "border-t-blue-400" },
  { key: "DEMO_GIVEN", label: "Demo Given", color: "border-t-indigo-400" },
  { key: "PROPOSAL_SENT", label: "Proposal Sent", color: "border-t-violet-400" },
  { key: "NEGOTIATION", label: "Negotiation", color: "border-t-amber-400" },
  { key: "WON", label: "Won", color: "border-t-emerald-500" },
  { key: "LOST", label: "Lost", color: "border-t-rose-400" },
] as const;

export type StageKey = (typeof STAGES)[number]["key"];

export const isStageKey = (value: string): value is StageKey => STAGES.some((s) => s.key === value);
