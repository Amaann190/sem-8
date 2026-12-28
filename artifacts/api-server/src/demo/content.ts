import type { Context } from "./context";
import { drawPicture, type PictureKind } from "./pictures";
import { addDays, istInstant, monthStart } from "./values";

const HOOKS: Record<number, string[]> = {
  0: ["Midnight brownie pour", "A baker's morning", "Three layers, one cake", "Guess the secret spice", "Fresh from the oven at six", "Your birthday cake, step by step"],
  1: ["What is inside the Wonder Box?", "Toys that need no batteries", "Rainy day play ideas", "The kite that never lands", "Meet the toy tester", "Build it in five minutes"],
  2: ["Breakfast at periscope depth", "Our quietest corner", "Filter coffee, slow motion", "The yellow door story", "Saturday brunch in 15 seconds"],
  3: ["One mango, zero nonsense", "From tree to bottle", "Two-ingredient summer cooler", "Which flavour are you?", "The crunch test"],
  4: ["Room with a whistle", "High tea, higher floor", "A night at the front desk", "Five things in our lobby", "Check-in to chill-out", "The teapot collection"],
  6: ["Thirty-second warm-up", "Myth: you need an hour", "Trainer tip of the week", "First class nerves", "The slowest push-up"],
};
const TYPES = ["REEL", "POST", "CAROUSEL", "REEL", "STORY"] as const;
const PLATFORMS = ["INSTAGRAM", "FACEBOOK", "LINKEDIN", "INSTAGRAM", "YOUTUBE"];
const PLATFORM_NAMES: Record<string, string> = { INSTAGRAM: "Instagram", FACEBOOK: "Facebook", LINKEDIN: "LinkedIn", YOUTUBE: "YouTube" };

/** How far a post is through the pipeline. */
type Stage =
  | "IDEA" | "SCRIPTING" | "SHOOTING" | "PRODUCTION" | "INTERNAL_REVIEW" | "CLIENT_REVIEW" | "NEEDS_CHANGES"
  | "APPROVED" | "SCHEDULED" | "PUBLISHED" | "COMPLETED";

// stage, how many posts, first scheduled day, days between posts
const PLAN: Array<[Stage, number, number, number]> = [
  ["COMPLETED", 8, -44, 4], ["PUBLISHED", 6, -12, 2],
  ["SCHEDULED", 4, 1, 1], ["APPROVED", 3, 4, 2], ["CLIENT_REVIEW", 5, 5, 2], ["NEEDS_CHANGES", 2, 7, 2],
  ["INTERNAL_REVIEW", 4, 8, 1], ["PRODUCTION", 3, 11, 2], ["SHOOTING", 2, 14, 2], ["SCRIPTING", 2, 18, 3], ["IDEA", 3, 22, 4],
];

export async function seedContent(ctx: Context): Promise<void> {
  const pc = ctx.as("pc");
  const clientOrder = [0, 1, 4, 3, 2, 6];
  const perClient = new Map<number, number>();
  // One shoot day per client: its posts share the footage.
  const footage = new Map<number, string>();
  let n = 0;

  for (const [stage, count, firstDay, step] of PLAN) {
    for (let i = 0; i < count; i++, n++) {
      // The first client gets most of the posts that wait for a client decision: it owns the two public links.
      const client = stage === "CLIENT_REVIEW" && i % 2 === 0 ? 0 : clientOrder[n % clientOrder.length];
      const nth = perClient.get(client) ?? 0;
      perClient.set(client, nth + 1);
      const hooks = HOOKS[client];
      const hook = hooks[nth % hooks.length] + (nth >= hooks.length ? " (part 2)" : "");
      const contentType = TYPES[n % TYPES.length];
      const day = firstDay + i * step;
      const maker = contentType === "REEL" ? "editor" : "designer";
      const caption = `${hook}. Tell us what you think in the comments.`;
      const post = await pc.post("/content", {
        title: `${ctx.clients[client].name}: ${hook}`,
        clientId: ctx.clients[client].id,
        contentType, platform: PLATFORMS[n % PLATFORMS.length],
        status: "IDEA", caption, conceptHook: hook,
        // The API refuses dates in the past; past posts get their real date further down.
        scheduledAt: istInstant(addDays(ctx.today, Math.max(day, 1)), "18:00").toISOString(),
        assigneeId: ctx.id(maker), ideationAssignedTo: ctx.id("strategist"),
        videographerId: ctx.id("videographer"), editorId: ctx.id("editor"), approverId: ctx.id("contentLead"), publisherId: ctx.id("pc"),
      });
      await advance(ctx, { id: post.id, client, contentType, platform: PLATFORMS[n % PLATFORMS.length] }, stage, n, footage);
      await backdatePost(ctx, post.id, day, stage);
    }
  }

  const share = await pc.post("/content/shares", {
    clientId: ctx.clients[0].id, label: "Monthly calendar for review", expiresAt: istInstant(addDays(ctx.today, 60)).toISOString(),
  });
  ctx.links.calendar = `/content-calendar/share/${share.shareToken ?? share.token}`;

  // One change request comes from the client through the public calendar link.
  const { rows } = await ctx.pool.query(
    "SELECT id FROM content_posts WHERE client_id = $1 AND internal_approval_status = 'APPROVED' AND approval_status = 'PENDING' ORDER BY scheduled_at LIMIT 1",
    [ctx.clients[0].id],
  );
  await ctx.anonymous.post(`/public/calendar/${share.shareToken ?? share.token}/request-changes/${rows[0].id}`, {
    subject: "Show the cake earlier", category: "DESIGN", description: "Please show the cake in the first two seconds.", priority: "MEDIUM",
  });
}

interface NewPost {
  id: string;
  client: number;
  contentType: (typeof TYPES)[number];
  platform: string;
}

/** Draws a placeholder picture, uploads it like the asset section of the content drawer does, and returns its URL. */
function uploadPicture(ctx: Context, kind: PictureKind, client: number, variant: number, name: string): Promise<string> {
  return ctx.as("pc").upload(`${name}.png`, "image/png", drawPicture(kind, client, variant));
}

/** Moves a new post to its stage with the same calls the content workspace makes. */
async function advance(ctx: Context, { id, client, contentType, platform }: NewPost, stage: Stage, n: number, footage: Map<number, string>): Promise<void> {
  const pc = ctx.as("pc");
  const lead = ctx.as("contentLead");
  const path = `/content/${id}`;
  if (stage === "IDEA") return;
  await pc.patch(path, { status: "SCRIPTING", script: "Opening line, one clear message, call to action." });
  if (stage === "SCRIPTING") return;
  await pc.post(`${path}/handoff`, { action: "TO_SHOOTING", payload: { note: "Script is ready. Shoot in daylight." } });
  if (stage === "SHOOTING") return;
  if (!footage.has(client)) footage.set(client, await uploadPicture(ctx, "footage", client, 0, `footage-${client + 1}`));
  await pc.post(`${path}/handoff`, {
    action: "TO_PRODUCTION", payload: { rawFootageUrl: footage.get(client), videographerNotes: "Footage uploaded. The second take is the best one.", editorId: ctx.id("editor") },
  });
  if (stage === "PRODUCTION") return;
  // The creative exists from the first review on. Reels and stories get a still in their 9:16 format.
  const kind = contentType === "REEL" || contentType === "STORY" ? "tall" : "square";
  const creatives: string[] = [];
  for (let slide = 0; slide < (contentType === "CAROUSEL" ? 3 : 1); slide++) {
    creatives.push(await uploadPicture(ctx, kind, client, n * 10 + slide, `creative-${n + 1}-${slide + 1}`));
  }
  await pc.post(`${path}/handoff`, {
    action: "TO_IN_REVIEW", payload: { assetsLink: creatives[0], mediaFiles: creatives, note: "First version for review.", approverId: ctx.id("contentLead") },
  });
  if (stage === "INTERNAL_REVIEW") return;
  if (stage === "NEEDS_CHANGES") {
    // What the approval studio sends for "request changes": the post and its task go back to the editor.
    await lead.post(`${path}/handoff`, {
      action: "ROUTE_REVISION", payload: { targetRole: "EDITOR", revisionNote: "The opening is too slow. Please start with the product." },
    });
    return;
  }
  await lead.post(`${path}/internal-approve`);
  if (stage === "CLIENT_REVIEW") return;
  await ctx.as("am").post(`${path}/client-approve`);
  if (stage === "APPROVED") return;
  await pc.patch(path, { status: "SCHEDULED" });
  if (stage === "SCHEDULED") return;
  await pc.post(`${path}/final-upload`, {
    finalFileName: `creative-${n + 1}-1.png`, finalFileType: "image/png", finalFileVersion: "v1", finalStorageLocation: creatives[0],
  });
  await pc.post(`${path}/publish`, {
    publishedPlatform: PLATFORM_NAMES[platform], publishedAccount: "@demo.account", publishedUrl: `https://social.example.com/p/${n + 1}`,
    publicationProofUrl: await uploadPicture(ctx, "proof", client, n * 10, `proof-${n + 1}`), publishedAt: new Date().toISOString(),
  });
  if (stage === "PUBLISHED") return;
  await ctx.as("manager").post(`${path}/verify-publication`);
}

/** Direct write: the API refuses past dates and stamps "now"; this gives posts (and their linked tasks) their real dates. */
async function backdatePost(ctx: Context, id: string, day: number, stage: Stage): Promise<void> {
  const scheduled = istInstant(addDays(ctx.today, day), "18:00");
  const created = istInstant(addDays(ctx.today, Math.min(day - 16, -1)), "11:00");
  // The last step before publishing: the day before the post for past posts, yesterday at the latest.
  const ready = istInstant(addDays(ctx.today, Math.min(day - 1, -1)), "16:00");
  const between = (share: number) => new Date(created.getTime() + (ready.getTime() - created.getTime()) * share);
  const later = (minutes: number) => new Date(scheduled.getTime() + minutes * 60_000);
  const stamps: Record<string, Date> = {
    shoot_completed_at: between(0.4), internal_approved_at: between(0.8), approved_at: ready, client_approved_at: ready,
    final_uploaded_at: later(-120), published_at: later(7), verified_at: later(16 * 60),
  };
  const { rows: posts } = await ctx.pool.query(
    `UPDATE content_posts SET created_at = $2, scheduled_at = $3,
            ${Object.keys(stamps).map((column, i) => `${column} = CASE WHEN ${column} IS NULL THEN NULL ELSE $${i + 4}::timestamptz END`).join(", ")}
      WHERE id = $1 RETURNING linked_task_id, asset_versions`,
    [id, created, scheduled, ...Object.values(stamps)],
  );
  const { linked_task_id: taskId, asset_versions: versions } = posts[0];
  if (versions?.length > 0) {
    const dated = versions.map((version: object) => ({ ...version, createdAt: between(0.6).toISOString() }));
    await ctx.pool.query("UPDATE content_posts SET asset_versions = $2 WHERE id = $1", [id, JSON.stringify(dated)]);
  }
  if (!taskId) return;

  await ctx.pool.query("UPDATE tasks SET created_at = $2, due_date = $3, updated_at = $4 WHERE id = $1", [
    taskId, created, istInstant(addDays(ctx.today, day - 1), "18:00"), stage === "IDEA" ? created : ready,
  ]);
  // The task's status changes in order: work starts when the post is created and the last change is when it was ready.
  const { rows: events } = await ctx.pool.query("SELECT id FROM task_events WHERE task_id = $1 ORDER BY occurred_at, id", [taskId]);
  for (const [i, event] of events.entries()) {
    await ctx.pool.query("UPDATE task_events SET occurred_at = $2 WHERE id = $1", [event.id, i === 0 ? created : between(i / (events.length - 1))]);
  }
}

type IdeaEnd = "DRAFT" | "SUBMITTED" | "UNDER_REVIEW" | "CHANGES_REQUESTED" | "APPROVED" | "REJECTED";

export async function seedIdeation(ctx: Context): Promise<void> {
  const lead = ctx.as("contentLead");
  const ideas: Array<[number, string, string, IdeaEnd]> = [
    [0, "Rolling pin orchestra", "Kitchen sounds edited into a tune while the dough is rolled.", "APPROVED"],
    [0, "The last slice debate", "Two friends argue politely over the last slice.", "SUBMITTED"],
    [0, "Flour in slow motion", "One continuous slow-motion shot with a one-line caption.", "DRAFT"],
    [1, "Toy box time travel", "Grandparents and children compare their favourite toys.", "SUBMITTED"],
    [1, "Unbox it blindfolded", "Guess the toy by touch only.", "CHANGES_REQUESTED"],
    [1, "The kite's point of view", "A short film from the height of a kite.", "REJECTED"],
    [4, "The whistle that wakes the hotel", "Morning routine told through the kettle's whistle.", "UNDER_REVIEW"],
    [4, "Postcards from room 7", "Weekly postcard written by a fictional guest.", "APPROVED"],
    [4, "Tea menu for every mood", "Carousel pairing moods with teas.", "SUBMITTED"],
    [3, "Mango personality quiz", "A story quiz that ends with a flavour.", "DRAFT"],
  ];
  const month = ctx.today.slice(0, 7);
  const plans = new Map<number, string>();
  for (const client of [0, 1, 4, 3]) {
    const plan = await lead.post("/ideation/plans", { clientId: ctx.clients[client].id, month, targets: { REEL: 6, STATIC_POST: 4, CAROUSEL: 2 }, notes: "Plan for the month." });
    plans.set(client, plan.id);
  }
  const strategist = ctx.as("strategist");
  for (const [i, [client, title, mainConcept, end]] of ideas.entries()) {
    const idea = await strategist.post("/ideation/ideas", {
      clientId: ctx.clients[client].id, planId: plans.get(client), title, month,
      proposedDate: addDays(monthStart(ctx.today, 1), i * 2), contentType: (["REEL", "CAROUSEL", "STATIC_POST"] as const)[i % 3],
      contentPillar: ["Brand story", "Product", "Community"][i % 3], mainConcept, hook: `${title}: would you stop scrolling?`,
      outline: "Opening shot, main moment, closing line.", cta: "Save this for later", complexity: "MEDIUM", reviewerId: ctx.id("contentLead"),
      references: [{ type: "URL", title: "Mood reference", url: `https://ideas.example.com/${i + 1}`, notes: "For the pace and framing." }],
    });
    if (end === "DRAFT") continue;
    await strategist.post(`/ideation/ideas/${idea.id}/submit`);
    if (end === "SUBMITTED") continue;
    const comment = {
      UNDER_REVIEW: "Looking at this with the client's plan.", CHANGES_REQUESTED: "Lovely start. Please add a clear link to the product.",
      APPROVED: "Approved, great idea.", REJECTED: "Too costly for this month.",
    }[end];
    await lead.post(`/ideation/ideas/${idea.id}/review`, { action: end, comment });
  }
}
