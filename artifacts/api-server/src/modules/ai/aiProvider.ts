import { db } from "@workspace/db";
import { aiSettingsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { logger } from "../../lib/logger";

export interface AiCompletionResult {
  text: string;
  providerUsed: "ollama" | "deterministic_fallback";
  modelUsed: string;
  latencyMs: number;
}

let activeOllamaRequests = 0;

export async function getAiSettings() {
  const [row] = await db
    .select()
    .from(aiSettingsTable)
    .where(eq(aiSettingsTable.id, "default"));
  return (
    row || {
      id: "default",
      killSwitchEnabled: false,
      shadowModeEnabled: false,
      provider: process.env.AI_PROVIDER || "ollama",
      activeModel: process.env.OLLAMA_MODEL || "qwen3.5:9b",
      fastModel: process.env.OLLAMA_FAST_MODEL || "qwen3.5:4b",
      maxConcurrentRequests: Number(process.env.AI_MAX_CONCURRENT_REQUESTS || 1),
      defaultContextTokens: Number(process.env.AI_DEFAULT_CONTEXT_TOKENS || 8192),
      paidFallbackEnabled: false,
      weightStyle: 30,
      weightWorkload: 25,
      weightQuality: 20,
      weightReliability: 15,
      weightFamiliarity: 10,
    }
  );
}

export async function checkOllamaHealth(): Promise<{
  available: boolean;
  baseUrl: string;
  models: string[];
  error?: string;
}> {
  const baseUrl = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 2500);
    const res = await fetch(`${baseUrl}/api/tags`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) {
      return { available: false, baseUrl, models: [], error: `HTTP ${res.status}` };
    }
    const data: any = await res.json().catch(() => ({}));
    const models = Array.isArray(data?.models) ? data.models.map((m: any) => String(m.name)) : [];
    return { available: true, baseUrl, models };
  } catch (err: any) {
    return { available: false, baseUrl, models: [], error: err?.message || "Ollama unreachable" };
  }
}

/**
 * Call local Ollama model with strict concurrency guard and zero silent paid fallback.
 */
export async function callLocalAi(params: {
  systemPrompt: string;
  userPrompt: string;
  fast?: boolean;
  jsonMode?: boolean;
  timeoutMs?: number;
}): Promise<AiCompletionResult | null> {
  const settings = await getAiSettings();
  const baseUrl = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
  const model = params.fast ? settings.fastModel : settings.activeModel;

  if (activeOllamaRequests >= (settings.maxConcurrentRequests || 1)) {
    logger.warn("[AIProvider] Max concurrent local AI requests reached; using deterministic fallback");
    return null;
  }

  activeOllamaRequests++;
  const started = Date.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), params.timeoutMs ?? 25000);
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        model,
        stream: false,
        format: params.jsonMode ? "json" : undefined,
        options: {
          num_ctx: settings.defaultContextTokens || 8192,
          temperature: 0.2,
        },
        messages: [
          { role: "system", content: params.systemPrompt },
          { role: "user", content: params.userPrompt },
        ],
      }),
    });
    clearTimeout(timer);

    if (!res.ok) {
      logger.warn({ status: res.status, model }, "[AIProvider] Ollama returned non-OK status");
      return null;
    }
    const json: any = await res.json().catch(() => ({}));
    const text = json?.message?.content?.trim();
    if (!text) return null;

    return {
      text,
      providerUsed: "ollama",
      modelUsed: model,
      latencyMs: Date.now() - started,
    };
  } catch (err: any) {
    logger.debug({ err: err?.message }, "[AIProvider] Ollama unavailable, falling back deterministically");
    return null;
  } finally {
    activeOllamaRequests = Math.max(0, activeOllamaRequests - 1);
  }
}
