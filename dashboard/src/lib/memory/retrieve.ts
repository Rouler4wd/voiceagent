import type { MemoryRecord } from "@/lib/types";
import { allForScoring, keywordSearch } from "./db";
import { cosineSimilarity, embedText } from "./embeddings";

/**
 * Hybrid memory retrieval: semantic similarity (Gemini embeddings) blended
 * with FTS5 keyword hits, recency, and how often a memory has been reinforced.
 *
 * Score = (0.55·cosine + 0.20·keyword + 0.15·recency + 0.10·strength)
 *         · (0.6 + 0.4·importance)
 *
 * Recency half-life is ~10 days on last mention, so stale one-off details fade
 * while identity-level facts (high importance, many mentions) stay reachable.
 */

const RECENCY_HALF_LIFE_MS = 10 * 24 * 60 * 60 * 1000;

export type ScoredMemory = MemoryRecord & { score: number };

export async function retrieveRelevant(
  query: string,
  k = 6
): Promise<ScoredMemory[]> {
  const q = query.trim();
  if (!q) return [];

  const candidates = allForScoring();
  if (candidates.length === 0) return [];

  const [queryEmbedding, keywordHits] = await Promise.all([
    embedText(q),
    Promise.resolve(keywordSearch(q)),
  ]);

  const now = Date.now();
  const scored: ScoredMemory[] = [];

  for (const m of candidates) {
    const cos = queryEmbedding
      ? Math.max(0, cosineSimilarity(m.embedding, queryEmbedding))
      : 0;
    const kw = keywordHits.get(m.id) ?? 0;
    const age = now - m.lastMentionedAt;
    const recency = Math.pow(0.5, age / RECENCY_HALF_LIFE_MS);
    const strength = Math.min(1, Math.log2(m.mentionCount + 1) / 3);

    const base = 0.55 * cos + 0.2 * kw + 0.15 * recency + 0.1 * strength;
    const score = base * (0.6 + 0.4 * m.importance);

    // Without embeddings (no key / offline) lean on keywords alone.
    const floor = queryEmbedding ? 0.18 : 0.05;
    if ((queryEmbedding ? cos > 0.35 : false) || kw > 0) {
      if (score > floor) {
        const { embedding: _drop, ...record } = m;
        void _drop;
        scored.push({ ...record, score });
      }
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, k);
}

/** Render memories as a compact prompt block for Gemini calls. */
export function formatMemoriesForPrompt(memories: MemoryRecord[]): string {
  if (memories.length === 0) return "";
  return memories
    .map((m) => `- [${m.category}] ${m.entity}: ${m.fact}`)
    .join("\n");
}
