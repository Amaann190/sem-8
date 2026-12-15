import { db } from "@workspace/db";
import { aiMemoryTable } from "@workspace/db/schema";
import { desc, ilike, or } from "drizzle-orm";

export async function generateLocalEmbedding(text: string): Promise<number[] | null> {
  const baseUrl = process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434";
  const model = process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({ model, prompt: text.slice(0, 2000) }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json: any = await res.json().catch(() => ({}));
    return Array.isArray(json?.embedding) ? json.embedding : null;
  } catch {
    return null;
  }
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}

export async function searchAgencyMemory(query: string) {
  const q = query.trim();
  if (!q) {
    return db.select().from(aiMemoryTable).orderBy(desc(aiMemoryTable.createdAt)).limit(30);
  }

  // Try semantic ranking via nomic-embed-text if Ollama is online, else SQL ilike
  const qVec = await generateLocalEmbedding(q);
  if (qVec) {
    const recent = await db.select().from(aiMemoryTable).orderBy(desc(aiMemoryTable.createdAt)).limit(40);
    const scored = await Promise.all(
      recent.map(async (row) => {
        const text = `${row.title} ${row.content}`;
        const directMatch = text.toLowerCase().includes(q.toLowerCase()) ? 0.35 : 0;
        const rVec = await generateLocalEmbedding(text);
        const sim = rVec ? cosineSimilarity(qVec, rVec) : 0;
        return { ...row, relevanceScore: Number((sim + directMatch).toFixed(3)) };
      })
    );
    return scored.sort((a, b) => b.relevanceScore - a.relevanceScore).slice(0, 20);
  }

  return db
    .select()
    .from(aiMemoryTable)
    .where(or(ilike(aiMemoryTable.title, `%${q}%`), ilike(aiMemoryTable.content, `%${q}%`)))
    .orderBy(desc(aiMemoryTable.createdAt))
    .limit(30);
}
