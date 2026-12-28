import type { Context } from "./context";
import { addDays, istInstant, makeGstin, makePan } from "./values";

interface ClientSpec {
  name: string;
  contact: string;
  city: string;
  state: string;
  stateCode: string;
  postalCode: string;
  industry: string;
  service: string;
  retainer: number;
  quotas: Record<string, number>;
  manager: string;
  behaviour?: string;
  /** Days ago the client was signed. */
  since: number;
}

// Four clients in the company's own state (CGST + SGST) and four outside it (IGST).
const CLIENTS: ClientSpec[] = [
  { name: "Moonbeam Bakery", contact: "Charu Crumbleton", city: "Pune", state: "Maharashtra", stateCode: "27", postalCode: "411001", industry: "Food and Beverage", service: "Social Media", retainer: 45000, quotas: { REEL: 6, STATIC: 8, STORY: 10 }, manager: "am", since: 240 },
  { name: "Paper Kite Toys", contact: "Neel Balloonwala", city: "Mumbai", state: "Maharashtra", stateCode: "27", postalCode: "400001", industry: "Retail", service: "Social Media", retainer: 60000, quotas: { REEL: 8, STATIC: 10, STORY: 12 }, manager: "am", since: 210 },
  { name: "Saffron Submarine Cafe", contact: "Mira Periscope", city: "Nagpur", state: "Maharashtra", stateCode: "27", postalCode: "440001", industry: "Food and Beverage", service: "Social Media", retainer: 30000, quotas: { REEL: 4, STATIC: 6, STORY: 8 }, manager: "manager", behaviour: "FREQUENT_DELAYED", since: 180 },
  { name: "Quantum Mango Juices", contact: "Aarav Pulpwell", city: "Bengaluru", state: "Karnataka", stateCode: "29", postalCode: "560001", industry: "Consumer Goods", service: "Performance Marketing", retainer: 75000, quotas: { REEL: 6, STATIC: 6, CAROUSEL: 8 }, manager: "am", since: 160 },
  { name: "Whistling Teapot Hotels", contact: "Diya Steamworth", city: "New Delhi", state: "Delhi", stateCode: "07", postalCode: "110001", industry: "Hospitality", service: "Social Media", retainer: 90000, quotas: { REEL: 10, STATIC: 12, STORY: 15 }, manager: "manager", since: 140 },
  { name: "Velvet Cactus Interiors", contact: "Parth Prickles", city: "Ahmedabad", state: "Gujarat", stateCode: "24", postalCode: "380001", industry: "Interiors", service: "Branding", retainer: 0, quotas: {}, manager: "pm", since: 100 },
  { name: "Marble Otter Fitness", contact: "Simran Splash", city: "Chennai", state: "Tamil Nadu", stateCode: "33", postalCode: "600001", industry: "Fitness", service: "Website", retainer: 25000, quotas: { STATIC: 8 }, manager: "pm", since: 85 },
  { name: "Tin Robot Academy", contact: "Hari Cogsworthy", city: "Nashik", state: "Maharashtra", stateCode: "27", postalCode: "422001", industry: "Education", service: "Website", retainer: 0, quotas: {}, manager: "manager", since: 300 },
];

const QUOTA_LABELS: Record<string, string> = { REEL: "Reels", STATIC: "Posts", STORY: "Stories", CAROUSEL: "Carousels" };

export async function seedClients(ctx: Context): Promise<void> {
  const root = ctx.as("root");
  for (const [index, c] of CLIENTS.entries()) {
    const pan = makePan("C", index + 3);
    const created = await root.post("/clients", {
      companyName: c.name,
      contactPerson: c.contact,
      email: `accounts@${c.name.toLowerCase().replace(/[^a-z]+/g, "-")}.example.com`,
      category: c.retainer > 0 ? "RETAINER" : "ONE_TIME",
      status: "ACTIVE",
      paymentBehavior: c.behaviour ?? "ON_TIME",
      serviceType: c.service,
      onboardingDate: addDays(ctx.today, -c.since),
      assignedTo: ctx.id(c.manager),
      monthlyRetainer: c.retainer,
      deliverableQuotas: Object.entries(c.quotas).map(([type, monthlyQuota]) => ({ type, label: QUOTA_LABELS[type], monthlyQuota })),
      gstin: makeGstin(c.stateCode, pan),
      panNumber: pan,
      state: c.state,
      city: c.city,
      postalCode: c.postalCode,
      billingAddress: `${12 + index} Make-Believe Lane, ${c.city}`,
      targetAudience: `${c.industry} customers in ${c.city}`,
      notes: "Fictional demo client.",
    });
    ctx.clients.push({ id: created.id, name: c.name, contact: c.contact, state: c.state, status: "ACTIVE" });
    // Direct write: the API stamps the creation time itself.
    await ctx.pool.query("UPDATE clients SET created_at = $2 WHERE id = $1", [created.id, istInstant(addDays(ctx.today, -c.since))]);
  }
  // The last client has paused its contract, through the real endpoint.
  const paused = ctx.clients[7];
  await root.post(`/clients/${paused.id}/close-contract`, { action: "PAUSE", reason: "Between academic terms; resumes with the next batch." });
  paused.status = "CONTRACT_PAUSED";

  const portal = await root.post(`/clients/${ctx.clients[0].id}/portal-token/rotate`);
  const { rows } = await ctx.pool.query("SELECT portal_token FROM clients WHERE id = $1", [ctx.clients[0].id]);
  ctx.links.portal = `/portal/${portal?.portalToken ?? rows[0].portal_token}`;
}

// title, contact, stage, value, probability, days ago it came in, next call (days from today)
const LEADS: Array<[string, string, string, number, number, number, number | null]> = [
  ["Cloudberry Pet Spa", "Anya Whiskers", "LEAD", 35000, 10, 2, 1],
  ["Lucky Pickle Foods", "Bharat Brineman", "LEAD", 50000, 10, 4, 0],
  ["Origami Travel Desk", "Celina Foldsworth", "LEAD", 28000, 10, 6, 2],
  ["Bamboo Rocket Labs", "Dhruv Launchpad", "CONTACTED", 80000, 25, 9, 1],
  ["Pocket Orchestra School", "Esha Violine", "CONTACTED", 32000, 25, 12, -1],
  ["Silver Snail Couriers", "Firoz Slowden", "CONTACTED", 42000, 30, 15, 3],
  ["Jellybean Dental Studio", "Geet Molarwala", "DEMO_GIVEN", 55000, 45, 18, 2],
  ["Umbrella Tree Resorts", "Hina Drizzle", "DEMO_GIVEN", 120000, 50, 22, 4],
  ["Copper Kettle Kitchens", "Ishan Simmers", "PROPOSAL_SENT", 65000, 60, 26, 1],
  ["Dancing Lamp Decor", "Jhanvi Glowworth", "PROPOSAL_SENT", 48000, 60, 30, -2],
  ["Turbo Tortoise Cycles", "Karan Shellby", "NEGOTIATION", 95000, 75, 34, 0],
  ["Velcro Cloud Mattress", "Lata Snoozeman", "NEGOTIATION", 70000, 80, 38, 1],
  ["Sleepy Volcano Tea", "Manav Embers", "LOST", 40000, 0, 45, null],
  ["Upside Down Books", "Naina Pageturner", "LOST", 22000, 0, 52, null],
];

async function createLead(ctx: Context, [company, contact, stage, value, probability, daysAgo, nextCall]: (typeof LEADS)[number]): Promise<{ id: string }> {
  const sales = ctx.as("sales");
  const lead = await sales.post("/leads", {
    title: `${company} - marketing retainer`,
    companyName: company,
    contactName: contact,
    email: `hello@${company.toLowerCase().replace(/[^a-z]+/g, "-")}.example.com`,
    stage,
    value,
    probability,
    source: ["Referral", "Website", "Event", "Cold outreach"][daysAgo % 4],
    description: `${company} is looking for a monthly marketing partner.`,
    expectedCloseDate: addDays(ctx.today, 30 - Math.min(daysAgo, 25)),
    ...(nextCall === null ? {} : { nextCallDate: addDays(ctx.today, nextCall) }),
  });
  if (stage !== "LEAD") {
    await sales.post(`/leads/${lead.id}/contacts`, { type: "CALL", subject: "Introduction call", body: "Talked through goals, budget and timelines." });
  }
  if (["PROPOSAL_SENT", "NEGOTIATION", "LOST"].includes(stage)) {
    await sales.post(`/leads/${lead.id}/contacts`, {
      type: "EMAIL", subject: "Proposal sent",
      body: stage === "LOST" ? "They chose to keep the work in-house this year." : "Shared scope and pricing; waiting for feedback.",
    });
  }
  // Direct write: leads and their contact notes are stamped "now" by the API.
  await ctx.pool.query("UPDATE leads SET created_at = $2, stage_changed_at = $3 WHERE id = $1", [
    lead.id, istInstant(addDays(ctx.today, -daysAgo), "11:00"), istInstant(addDays(ctx.today, -Math.floor(daysAgo / 2)), "15:00"),
  ]);
  await ctx.pool.query(
    "UPDATE lead_contacts SET created_at = $2::timestamptz + CASE WHEN subject = 'Proposal sent' THEN interval '3 days' ELSE interval '1 day' END WHERE lead_id = $1",
    [lead.id, istInstant(addDays(ctx.today, -daysAgo), "12:00")],
  );
  return lead;
}

export async function seedLeads(ctx: Context): Promise<void> {
  for (const spec of LEADS) await createLead(ctx, spec);
}

/** Runs after the invoices, because the conversion makes a document dated today and numbers should follow the dates. */
export async function seedConversions(ctx: Context): Promise<void> {
  // Two won leads go through the real conversion: one with a project and a quotation, one with the first month's draft proforma.
  const won: Array<[(typeof LEADS)[number], Record<string, unknown>]> = [
    [["Biscuit Balloon Events", "Ojas Confettiwala", "NEGOTIATION", 40000, 90, 20, null], { monthlyRetainer: 40000, createProject: true, projectTemplate: "SOCIAL_MEDIA", createDocument: "QUOTATION" }],
    [["Purple Compass Maps", "Prisha Northway", "NEGOTIATION", 35000, 90, 28, null], { monthlyRetainer: 35000, createProject: false, createDocument: "INVOICE" }],
  ];
  for (const [spec, options] of won) {
    const lead = await createLead(ctx, spec);
    const result = await ctx.as("root").post(`/leads/${lead.id}/convert`, options);
    ctx.clients.push({ id: result.client.id, name: spec[0], contact: spec[1], state: "Maharashtra", status: "ACTIVE" });
    if (result.project) {
      // Conversion gives everything to the person who converts; hand the work over to the delivery team.
      await ctx.as("root").patch(`/projects/${result.project.id}`, { assignedTo: ctx.id("pm") });
      const { rows } = await ctx.pool.query("SELECT id FROM tasks WHERE project_id = $1 ORDER BY due_date", [result.project.id]);
      const team = ["am", "pc", "strategist", "contentLead", "strategist", "designer", "pc", "pc"];
      for (const [i, task] of rows.entries()) {
        await ctx.as("root").patch(`/tasks/${task.id}`, { assigneeId: ctx.id(team[i % team.length]) });
      }
    }
    await ctx.as("root").patch(`/clients/${result.client.id}`, { assignedTo: ctx.id("am"), city: "Mumbai", state: "Maharashtra" });
  }
}
