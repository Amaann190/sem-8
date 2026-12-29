/** What the "Set up your agency" card shows for each step of GET /api/dashboard/setup, and where it sends the reader. */
export type SetupStepId = "company" | "team" | "salary" | "holidays" | "client" | "quotation";

export interface SetupStepInfo {
  title: string;
  hint: string;
  href: string;
}

export const SETUP_STEPS: Record<SetupStepId, SetupStepInfo> = {
  company: {
    title: "Fill in your company details",
    hint: "Add the legal name and state, and the GSTIN if you are registered. They are printed on invoices.",
    href: "/settings?tab=company",
  },
  team: {
    title: "Add your team",
    hint: "Add the people who work here.",
    href: "/users",
  },
  salary: {
    title: "Set a salary",
    hint: "Use Pay details next to the person on the payroll page.",
    href: "/payroll",
  },
  holidays: {
    title: "Add this year's festivals",
    hint: "The fixed national holidays are already in. Festivals you do not add count as working days.",
    href: "/settings?tab=general",
  },
  client: {
    title: "Add your first client",
    hint: "Add the first client you work for.",
    href: "/clients",
  },
  quotation: {
    title: "Make your first quotation",
    hint: "Price some work for a client. An invoice counts too.",
    href: "/quotations",
  },
};

/** The text for a step, or undefined for an id this version of the app does not know. */
export function setupStepInfo(id: string): SetupStepInfo | undefined {
  return Object.hasOwn(SETUP_STEPS, id) ? SETUP_STEPS[id as SetupStepId] : undefined;
}
