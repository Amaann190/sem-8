import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import OpenAI from "openai";
import { db } from "@workspace/db";
import { clientsTable, contentPostsTable, tasksTable, projectsTable } from "@workspace/db/schema";
import {
  AiFillFormBody,
  AiGenerateCalendarBody,
  AiGenerateClauseBody,
  AiGenerateTemplateBody,
  AiGenerateTextBody,
} from "@workspace/api-zod";
import { eq } from "drizzle-orm";
import { asyncHandler } from "../lib/asyncHandler";
import { createError } from "../middleware/errorHandler";
import { hasPermission, requireAnyPermission, requirePermission, type Permission } from "../middleware/auth";
import { tagGuard } from "../middleware/guardMeta";
import { validateBody } from "../middleware/validate";
import { CONTENT_PLATFORMS, CONTENT_POST_TYPES } from "../lib/contentStages";
import { assertClientAccess } from "../lib/clientAccess";
import { logger } from "../lib/logger";

const router = Router();

// Per-user quota (the route is behind requireAuth, so req.userId is always set).
const aiLimiter = tagGuard(rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Math.max(1, parseInt(process.env.AI_RATE_LIMIT_MAX || "40", 10) || 40),
  keyGenerator: (req) => String((req as any).userId || "anonymous"),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "AI rate limit reached. Please wait a few minutes before generating more content." },
  validate: { trustProxy: false },
}), { kind: "helper", name: "aiLimiter" });

// Every AI endpoint spends paid tokens. Form filling needs the permission to create that form's record; anything that
// reads client brand data or writes content needs content.create.
const CONTEXT_PERMISSIONS: Record<string, Permission> = {
  quotation: "quotations.create",
  invoice: "invoices.create",
  proposal: "proposals.create",
  "purchase-order": "purchase_orders.create",
  task: "tasks.create",
  "content-post": "content.create",
  client: "clients.create",
  lead: "sales.create",
};
const anyFormPermission = requireAnyPermission(...Object.values(CONTEXT_PERMISSIONS));
const contentAi = [requirePermission("content.create"), aiLimiter];

/** Which forms this user can fill with AI, and whether an AI key is set up: the web app hides the button otherwise. */
router.get("/status", anyFormPermission, asyncHandler(async (req, res) => {
  res.json({
    configured: Boolean(getAIClient()),
    contexts: Object.keys(CONTEXT_PERMISSIONS).filter((c) => hasPermission(req, CONTEXT_PERMISSIONS[c])),
  });
}));

const MAX_PROMPT_CHARS = 4000;
function boundedText(value: unknown, name: string, max = MAX_PROMPT_CHARS): string {
  if (typeof value !== "string") throw createError(`${name} is required`, 400);
  const trimmed = value.trim();
  if (!trimmed) throw createError(`${name} is required`, 400);
  if (trimmed.length > max) throw createError(`${name} is too long (max ${max} characters)`, 400);
  return trimmed;
}

/**
 * Reads the list of posts out of an AI reply. The model is asked for JSON, and "JSON mode" answers are objects, so
 * the list may be the reply itself, the first array property of an object ({"posts": [...]}), or an array embedded
 * in text. Anything else is an empty list (the caller treats that as a failure, it never invents posts).
 */
export function extractPostsArray(raw: string): any[] {
  const keep = (list: unknown[]): any[] => list.filter((p) => p && typeof p === "object" && !Array.isArray(p));
  const fromParsed = (value: unknown): any[] | null => {
    if (Array.isArray(value)) return keep(value);
    if (value && typeof value === "object") {
      for (const v of Object.values(value as Record<string, unknown>)) if (Array.isArray(v)) return keep(v);
    }
    return null;
  };
  try {
    const direct = fromParsed(JSON.parse(raw));
    if (direct) return direct;
  } catch {
    // fall through to the embedded-array search
  }
  const match = raw.match(/\[[\s\S]*\]/);
  if (match) {
    try {
      const embedded = fromParsed(JSON.parse(match[0]));
      if (embedded) return embedded;
    } catch {
      // unreadable
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Shared AI client factory
// Priority: OPENROUTER_API_KEY → OPENAI_API_KEY (auto-detect OpenRouter) → Gemini via OpenRouter
// ---------------------------------------------------------------------------

function buildOpenRouterClient(apiKey: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL: "https://openrouter.ai/api/v1",
    defaultHeaders: {
      "HTTP-Referer": "https://agencyos.app",
      "X-Title": "Agency OS",
    },
  });
}

function buildOpenAIClient(apiKey: string): OpenAI {
  return new OpenAI({ apiKey, baseURL: "https://api.openai.com/v1" });
}

function getAIClient(): { client: OpenAI; model: string } | null {
  const openrouterKey = process.env.OPENROUTER_API_KEY;
  const openaiKey = process.env.OPENAI_API_KEY;

  if (openrouterKey) {
    return { client: buildOpenRouterClient(openrouterKey), model: "google/gemini-2.5-flash" };
  }

  if (openaiKey) {
    // Auto-detect OpenRouter keys (start with sk-or-)
    const isOpenRouter = openaiKey.startsWith("sk-or-") || openaiKey.includes("openrouter");
    if (isOpenRouter) {
      return { client: buildOpenRouterClient(openaiKey), model: "google/gemini-2.5-flash" };
    }
    return { client: buildOpenAIClient(openaiKey), model: "gpt-4o-mini" };
  }

  return null;
}

async function generateWithAI(systemPrompt: string, userPrompt: string, maxTokens = 1200): Promise<string> {
  const config = getAIClient();

  if (!config) {
    throw createError(
      "AI assistant is not configured. Add an OPENROUTER_API_KEY or OPENAI_API_KEY environment variable to enable it.",
      503,
    );
  }

  const { client, model } = config;
  const completion = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    response_format: { type: "json_object" },
    temperature: 0.4,
    max_tokens: maxTokens,
  });
  return completion.choices[0]?.message?.content?.trim() || "{}";
}

async function generateTextWithAI(systemPrompt: string, userPrompt: string): Promise<string> {
  const config = getAIClient();

  if (!config) {
    throw createError(
      "AI assistant is not configured. Add an OPENROUTER_API_KEY or OPENAI_API_KEY environment variable to enable it.",
      503,
    );
  }

  const { client, model } = config;
  const completion = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
    temperature: 0.5,
    max_tokens: 2000,
  });
  return completion.choices[0]?.message?.content?.trim() || "";
}

// ---------------------------------------------------------------------------
// Prompt schemas for the fill-form feature
// ---------------------------------------------------------------------------

const FILL_FORM_SCHEMAS: Record<string, { prompt: string; schema: string }> = {
  quotation: {
    prompt: `You are an AI assistant for a creative agency management platform. The user will describe a quotation/estimate they need to create. Extract information and return a JSON object with these optional fields:
- clientName (string): client company or person name
- clientEmail (string): client email
- clientPhone (string): client phone
- currency (string): one of "INR", "USD", "EUR", "GBP", "AED" — default to INR
- notes (string): additional notes for the client, 1–2 sentences
- termsAndConditions (string): payment terms, validity, delivery conditions
- lineItems (array): each item has { itemName (string), description (string), qty (number, default 1), unitPrice (number), taxPercent (number, default 18), hsnSac (string, optional) }
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "quotation",
  },
  invoice: {
    prompt: `You are an AI assistant for a creative agency management platform. The user will describe an invoice they need to create. Extract information and return a JSON object with these optional fields:
- currency (string): one of "INR", "USD", "EUR", "GBP", "AED" — default to INR
- notes (string): invoice notes, 1–2 sentences
- termsAndConditions (string): payment terms and conditions
- lineItems (array): each item has { description (string), qty (number, default 1), unitPrice (number), taxPercent (number, default 18), hsnSac (string, optional) }
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "invoice",
  },
  proposal: {
    prompt: `You are an AI assistant for a creative agency management platform. The user will describe a proposal they need. Extract information and return a JSON object with these optional fields:
- title (string): proposal title, e.g. "Social Media Management Proposal for Acme Corp"
- notes (string): full proposal body content — write this as a well-structured, persuasive agency proposal covering scope, approach, deliverables, and value. Use plain text with line breaks between sections, no markdown.
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "proposal",
  },
  "purchase-order": {
    prompt: `You are an AI assistant for a creative agency management platform. The user will describe a purchase order they need. Extract information and return a JSON object with these optional fields:
- notes (string): PO notes or special instructions
- termsAndConditions (string): delivery, payment terms
- lineItems (array): each item has { description (string), qty (number, default 1), unitPrice (number), taxPercent (number, default 18), hsnSac (string, optional) }
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "purchase-order",
  },
  task: {
    prompt: `You are an AI assistant for a project management tool. The user will describe a task they need to create. Extract information and return a JSON object with these optional fields:
- title (string): short, actionable task title (max 80 chars)
- description (string): detailed task description with clear acceptance criteria or steps
- priority (string): one of "LOW", "MEDIUM", "HIGH" — infer from urgency language
- dueDate (string): ISO date YYYY-MM-DD if a deadline is mentioned, otherwise omit
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "task",
  },
  "content-post": {
    prompt: `You are an AI assistant for a social media content calendar tool. The user will describe a content post they need. Extract information and return a JSON object with these optional fields:
- title (string): post name/title
- platform (string): one of ${CONTENT_PLATFORMS.map((p) => `"${p}"`).join(", ")}
- contentType (string): one of ${CONTENT_POST_TYPES.map((t) => `"${t}"`).join(", ")}
- caption (string): the full social media caption text — write it in an engaging, on-brand tone. No markdown, no hashtags unless asked.
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "content-post",
  },
  client: {
    prompt: `You are an AI assistant for a CRM inside an agency management platform. The user will describe a new client they want to add. Extract information and return a JSON object with these optional fields:
- companyName (string): company or client name
- contactPerson (string): primary contact person's name
- email (string): contact email
- phone (string): phone number
- notes (string): relevant notes about the client, their business, requirements
- category (string): one of "RETAINER", "ONE_TIME", "PROJECT" — infer from context, default RETAINER
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "client",
  },
  lead: {
    prompt: `You are an AI assistant for a sales CRM inside an agency management platform. The user will describe a new lead/prospect. Extract information and return a JSON object with these optional fields:
- title (string): lead title / service they need, e.g. "Social Media Management"
- companyName (string): prospect company name
- contactName (string): contact person name
- email (string): contact email
- value (number): estimated deal value in the local currency
- stage (string): one of "LEAD", "PROPOSAL", "NEGOTIATION", "WON", "LOST" — infer from context, default LEAD
Only include fields you can reasonably infer. Return valid JSON only.`,
    schema: "lead",
  },
};

// ---------------------------------------------------------------------------
// Finance document generation prompts
// ---------------------------------------------------------------------------

function getFinanceSystemPrompt(type: "invoice" | "proposal" | "agreement"): string {
  if (type === "invoice") {
    return `You are a professional accounting AI for a creative agency. Based on the client details and parameters provided, draft a professional invoice.
Respond with a raw JSON object matching this schema exactly. Do not wrap in markdown. Output only JSON:
{
  "lineDescription": "Professional Creative Retainer / Custom services name describing the work",
  "subtotal": 75000,
  "gstRate": 18,
  "dueDate": "YYYY-MM-DD"
}`;
  }
  if (type === "proposal") {
    return `You are a professional agency business development AI. Based on the client details and requirements, draft a professional business proposal.
Respond with a raw JSON object matching this schema exactly. Do not wrap in markdown. Output only JSON:
{
  "title": "Proposal for [service] for [client]",
  "subtotal": 125000,
  "discount": 10000,
  "templateKey": "website",
  "scopeDescription": "Describe the main deliverables, scope of work, timeline, and value proposition in 2-3 clear paragraphs."
}
templateKey MUST be one of: 'website', 'social', 'performance', 'retainer', 'branding'`;
  }
  return `You are an expert corporate legal counsel. Based on the client details, draft a comprehensive agency service contract agreement.
Respond with a raw JSON object matching this schema exactly. Do not wrap in markdown. Output only JSON:
{
  "title": "Master Services Agreement: [Client Company Name] & Agency",
  "content": "Full markdown agreement text with sections for: Scope of Services, Payment Terms, Term and Termination, Confidentiality & IP, SLA"
}`;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

// Fill form with AI (used by WriteWithAI component for structured forms)
router.post(
  "/fill-form",
  anyFormPermission,
  aiLimiter,
  validateBody(AiFillFormBody),
  asyncHandler(async (req, res) => {
    const { prompt, context, clientId } = req.body as { prompt?: string; context?: string; clientId?: string };

    boundedText(prompt, "prompt");
    if (!context || !Object.prototype.hasOwnProperty.call(FILL_FORM_SCHEMAS, context)) {
      throw createError(`Unknown context. Must be one of: ${Object.keys(FILL_FORM_SCHEMAS).join(", ")}`, 400);
    }

    if (!hasPermission(req, CONTEXT_PERMISSIONS[context])) {
      throw createError(`Forbidden: Missing required permission ${CONTEXT_PERMISSIONS[context]}`, 403);
    }

    let brandContext = "";
    if (clientId) {
      if (!hasPermission(req, "content.create")) throw createError("Forbidden: Missing required permission content.create", 403);
      await assertClientAccess(req, clientId);
      const [client] = await db.select({ companyName: clientsTable.companyName, brandKit: clientsTable.brandKit }).from(clientsTable).where(eq(clientsTable.id, clientId));
      if (client?.brandKit) {
        brandContext = `\n\nClient Brand Kit for ${client.companyName}:\n${JSON.stringify(client.brandKit, null, 2)}`;
      }
    }

    const { prompt: baseSystemPrompt } = FILL_FORM_SCHEMAS[context];
    const systemPrompt = `${baseSystemPrompt}${brandContext}`;
    const raw = await generateWithAI(systemPrompt, prompt);
    let fields: Record<string, unknown> = {};
    try {
      fields = JSON.parse(raw);
    } catch {
      fields = {};
    }

    res.json({ fields });
  }),
);

// Free-text generation (used by WriteWithAI for text expansion)
router.post(
  "/generate",
  ...contentAi,
  validateBody(AiGenerateTextBody),
  asyncHandler(async (req, res) => {
    const { prompt, context, existingText, clientId } = req.body as { prompt?: string; context?: string; existingText?: string; clientId?: string };

    boundedText(prompt, "prompt");
    if (existingText !== undefined && (typeof existingText !== "string" || existingText.length > 20000)) {
      throw createError("existingText must be a string of at most 20000 characters", 400);
    }

    let brandContext = "";
    if (clientId) {
      await assertClientAccess(req, clientId);
      const [client] = await db.select({ companyName: clientsTable.companyName, brandKit: clientsTable.brandKit }).from(clientsTable).where(eq(clientsTable.id, clientId));
      if (client?.brandKit) {
        brandContext = `\n\nClient Brand Kit for ${client.companyName}:\n${JSON.stringify(client.brandKit, null, 2)}`;
      }
    }

    const systemPrompt = `You are a professional assistant writing content for an agency management system. Context: ${context || "general"}.${brandContext} ${existingText ? `Existing text to improve or base on: ${existingText}` : ""} Return clear, polished response text.`;
    const text = await generateTextWithAI(systemPrompt, prompt);
    res.json({ text });
  }),
);

// Finance document generation (invoice / proposal / agreement) — used by Finance AI Copilot dialog
router.post(
  "/generate-template",
  ...contentAi,
  validateBody(AiGenerateTemplateBody),
  asyncHandler(async (req, res) => {
    const { type, prompt } = req.body as { type?: string; prompt?: string };

    if (!type || !["invoice", "proposal", "agreement"].includes(type)) {
      throw createError("type must be one of: invoice, proposal, agreement", 400);
    }
    boundedText(prompt, "prompt");

    const systemPrompt = getFinanceSystemPrompt(type as "invoice" | "proposal" | "agreement");
    const raw = await generateWithAI(systemPrompt, `Client Description and Parameters:\n"${prompt}"`);

    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(raw);
    } catch {
      // Try to extract JSON from the response
      const match = raw.match(/\{[\s\S]*\}/);
      if (match) {
        try { data = JSON.parse(match[0]); } catch { data = {}; }
      }
    }

    res.json({ data });
  }),
);

// Contract clause generation — used by Finance Agreement clause writer
router.post(
  "/generate-clause",
  ...contentAi,
  validateBody(AiGenerateClauseBody),
  asyncHandler(async (req, res) => {
    const { prompt, existingContent } = req.body as { prompt?: string; existingContent?: string };

    boundedText(prompt, "prompt");
    if (existingContent !== undefined && typeof existingContent !== "string") {
      throw createError("existingContent must be a string", 400);
    }

    const systemPrompt = `You are an expert corporate legal counsel. Write a contract clause based on the user's prompt.
Integrate it nicely to match the styling of a standard Master Services Agreement.
Output ONLY the markdown clause text. Do not write any conversational intro or outro.`;

    const userPrompt = `${existingContent ? `Existing Contract Context (brief): ${existingContent.substring(0, 500)}...\n\n` : ""}Draft a clause for: "${prompt}"`;
    const clause = await generateTextWithAI(systemPrompt, userPrompt);

    res.json({ clause: `\n\n${clause.trim()}` });
  }),
);

// 1-Click AI Monthly Calendar Autopilot: generates full month of posts tailored to client's brandKit and saves to DB
router.post(
  "/generate-calendar",
  ...contentAi,
  validateBody(AiGenerateCalendarBody),
  asyncHandler(async (req, res) => {
    const {
      clientId,
      month = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()).slice(0, 7),
      campaignTheme,
      reelCount = 8,
      carouselCount = 4,
      staticCount = 6,
    } = req.body || {};

    if (!clientId || typeof clientId !== "string") throw createError("clientId is required", 400);
    await assertClientAccess(req, clientId);
    if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      throw createError("month must be in YYYY-MM format", 400);
    }
    const counts = [reelCount, carouselCount, staticCount].map((n) => Number(n));
    if (counts.some((n) => !Number.isInteger(n) || n < 0 || n > 31) || counts.reduce((a, b) => a + b, 0) > 40) {
      throw createError("Post counts must be whole numbers between 0 and 31 (max 40 posts in total)", 400);
    }
    if (campaignTheme !== undefined && (typeof campaignTheme !== "string" || campaignTheme.length > 300)) {
      throw createError("campaignTheme must be a string of at most 300 characters", 400);
    }
    // Bound how many calendars one client can receive per month so the endpoint cannot be used to flood a content board.
    const [client] = await db.select().from(clientsTable).where(eq(clientsTable.id, clientId));
    if (!client) throw createError("Client not found", 404);

    const brandKit = client.brandKit || {};
    const companyName = client.companyName;

    const totalPosts = Number(reelCount) + Number(carouselCount) + Number(staticCount);

    const systemPrompt = `You are a world-class social media strategist and viral creative director for top-tier digital agencies.
Generate a structured monthly social media content calendar for the client "${companyName}".
Client Brand Identity:
${JSON.stringify(brandKit, null, 2)}

Target Month: ${month}
Campaign Theme: ${campaignTheme || "Brand Authority, Growth & Conversions"}
Required Format Distribution:
- Reels / Shorts: ${reelCount}
- Carousels: ${carouselCount}
- Static Posts / Graphics: ${staticCount}
Total Posts: ${totalPosts}

Return strictly a JSON object of the form {"posts": [...]} where "posts" is an array of objects with the following schema:
[
  {
    "title": "Short punchy internal title",
    "platform": "INSTAGRAM", // or LINKEDIN, FACEBOOK, YOUTUBE
    "contentType": "REEL", // or CAROUSEL, POST
    "format": "Reel / 9:16", // or Carousel / 4:5, Static Post
    "dayOfMonth": 2, // integer between 1 and 28
    "caption": "Full engaging caption with hook, value points, and call to action",
    "script": "Script hook, visual cue, and audio recommendation (especially for Reels)",
    "ideation": "Strategic objective and concept rationale"
  }
]
Output ONLY the valid JSON object without any markdown wrappers or surrounding explanation.`;

    // The AI must produce the posts. If it is unavailable, fails, or answers with something unreadable, the request
    // fails (502) and NOTHING is saved: the old behaviour of saving canned posts and answering 201 made a failed
    // generation look like a success (B-19).
    let postsData: any[];
    try {
      const raw = await generateWithAI(
        systemPrompt,
        `Generate ${totalPosts} viral, brand-aligned social media posts for ${companyName} for ${month}. Return a JSON object {"posts": [ ... ]}.`,
        4000,
      );
      postsData = extractPostsArray(raw);
    } catch (err: any) {
      if (err?.statusCode === 503) throw err; // AI not configured: already a clear 503 message
      logger.warn({ err }, "AI calendar generation failed");
      throw createError(
        "The AI service could not generate the calendar. Nothing was saved. Please try again in a moment.",
        502,
        "AI_GENERATION_FAILED",
      );
    }
    if (postsData.length === 0) {
      throw createError(
        "The AI service returned no usable posts. Nothing was saved. Please try again.",
        502,
        "AI_GENERATION_FAILED",
      );
    }

    const insertedRows = [];
    for (const p of postsData.slice(0, 40)) {
      const day = Math.min(28, Math.max(1, Math.floor(Number(p?.dayOfMonth)) || 1));
      const dayStr = String(day).padStart(2, "0");
      const scheduledAt = `${month}-${dayStr}`;

      const [row] = await db
        .insert(contentPostsTable)
        .values({
          clientId,
          title: String(p.title || `${companyName} Post`).slice(0, 200),
          platform: ["INSTAGRAM", "LINKEDIN", "FACEBOOK", "YOUTUBE", "X", "TIKTOK"].includes(p.platform) ? p.platform : "INSTAGRAM",
          contentType: ["REEL", "CAROUSEL", "POST", "STORY", "VIDEO"].includes(p.contentType) ? p.contentType : "POST",
          format: p.format || "Post",
          status: "IDEA",
          approvalStatus: "PENDING",
          scheduledAt,
          caption: p.caption || null,
          script: p.script || null,
          ideation: p.ideation || null,
        })
        .returning();

      insertedRows.push(row);
    }

    return res.status(201).json({
      success: true,
      count: insertedRows.length,
      month,
      posts: insertedRows,
    });
  }),
);

export default router;
