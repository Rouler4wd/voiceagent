import { GoogleGenerativeAI } from "@google/generative-ai";

/**
 * Thin wrapper around Gemini's embedding model. Embeddings power semantic
 * memory retrieval; every function degrades gracefully (returns null) when
 * the API key is missing or the call fails, so the memory system still works
 * in keyword-only mode.
 */

// gemini-embedding-001 is the current GA embedding model; text-embedding-004
// was retired for new API keys.
const EMBEDDING_MODEL =
  process.env.GEMINI_EMBEDDING_MODEL ?? "gemini-embedding-001";

function client(): GoogleGenerativeAI | null {
  const key = process.env.GEMINI_API_KEY;
  return key ? new GoogleGenerativeAI(key) : null;
}

export async function embedText(text: string): Promise<Float32Array | null> {
  const genAI = client();
  if (!genAI) return null;
  try {
    const model = genAI.getGenerativeModel({ model: EMBEDDING_MODEL });
    const res = await model.embedContent(text.slice(0, 6000));
    return Float32Array.from(res.embedding.values);
  } catch {
    return null;
  }
}

/** Batch variant — one API round-trip for a set of extracted facts. */
export async function embedBatch(
  texts: string[]
): Promise<Array<Float32Array | null>> {
  const genAI = client();
  if (!genAI || texts.length === 0) return texts.map(() => null);
  try {
    const model = genAI.getGenerativeModel({ model: EMBEDDING_MODEL });
    const res = await model.batchEmbedContents({
      requests: texts.map((t) => ({
        content: { role: "user", parts: [{ text: t.slice(0, 6000) }] },
      })),
    });
    return res.embeddings.map((e) => Float32Array.from(e.values));
  } catch {
    return texts.map(() => null);
  }
}

export function cosineSimilarity(
  a: Float32Array | null,
  b: Float32Array | null
): number {
  if (!a || !b || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
