import {
  GoogleGenerativeAI,
  SchemaType,
  type Schema,
} from "@google/generative-ai";
import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryRecord } from "@/lib/types";
import {
  findByEntity,
  insertMemory,
  logConversation,
  reinforceMemory,
} from "./db";
import { cosineSimilarity, embedBatch } from "./embeddings";

/**
 * Turns raw transcript lines into durable structured memories.
 *
 * Pipeline: transcript batch → Gemini structured extraction → embed each fact
 * → dedup against existing memories (same entity, or high cosine similarity)
 * → reinforce the existing row or insert a new one.
 */

const EXTRACT_SYSTEM = `You are the long-term memory module of a personal voice assistant.
You read fragments of live conversation and decide what is worth remembering about the user's life so future suggestions can be personalized.

Extract ONLY durable, reusable facts. Great memories:
- People: names, relationships, roles ("Sarah is the user's sister")
- Places: home city, favorite spots, places they plan to visit
- Food: favorite cuisines, dishes, restaurants, dietary restrictions
- Preferences: brands, airlines, hobbies, likes/dislikes, budgets
- Plans/events: trips, meetings, appointments — include dates when spoken
- Facts: job, employer, projects, possessions (car model, devices)
- Media: shows, artists, books they mention liking

Rules:
- Skip greetings, filler, one-off trivia, and anything about the assistant itself.
- "entity" is the short canonical subject ("Tokyo", "Delta Airlines", "Mom").
- "fact" is ONE self-contained sentence, understandable with no other context.
- Write facts in third person about "the user".
- importance: 0.9+ identity-level (home city, allergy), 0.6-0.8 stable preference,
  0.3-0.5 plan or situational detail. Below 0.3: do not extract it.
- Return an empty list when nothing qualifies — most small talk qualifies for nothing.`;

const extractionSchema: Schema = {
  type: SchemaType.OBJECT,
  properties: {
    memories: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          category: {
            type: SchemaType.STRING,
            format: "enum",
            enum: [...MEMORY_CATEGORIES],
          },
          entity: { type: SchemaType.STRING },
          fact: { type: SchemaType.STRING },
          importance: { type: SchemaType.NUMBER },
          quote: {
            type: SchemaType.STRING,
            description: "Short transcript excerpt this came from",
          },
        },
        required: ["category", "entity", "fact", "importance"],
      },
    },
  },
  required: ["memories"],
};

type Extracted = {
  category: MemoryCategory;
  entity: string;
  fact: string;
  importance: number;
  quote?: string;
};

/** Two facts about the same entity above this similarity are the same memory. */
const DUPLICATE_SIMILARITY = 0.88;

export type ExtractionResult = {
  saved: MemoryRecord[];
  reinforced: MemoryRecord[];
};

export async function extractAndStore(
  lines: Array<{ speaker: string; text: string; ts?: number }>
): Promise<ExtractionResult> {
  const usable = lines.filter((l) => l.text.trim());
  if (usable.length === 0) return { saved: [], reinforced: [] };

  // Keep the raw conversation regardless of whether anything is memorable.
  logConversation(usable);

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return { saved: [], reinforced: [] };

  const transcript = usable
    .map((l) => `${l.speaker}: ${l.text.trim()}`)
    .join("\n");

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    // Alias tracks the newest flash-lite; pinned versions age out for new keys.
    model: process.env.GEMINI_TEXT_MODEL ?? "gemini-flash-lite-latest",
    systemInstruction: EXTRACT_SYSTEM,
    generationConfig: {
      responseMimeType: "application/json",
      responseSchema: extractionSchema,
      temperature: 0.2,
      maxOutputTokens: 1024,
    },
  });

  let extracted: Extracted[] = [];
  try {
    const result = await model.generateContent(
      `Transcript:\n${transcript}\n\nExtract memories worth keeping.`
    );
    const parsed = JSON.parse(result.response.text()) as {
      memories?: Extracted[];
    };
    extracted = (parsed.memories ?? []).filter(
      (m) => m.entity?.trim() && m.fact?.trim() && m.importance >= 0.3
    );
  } catch {
    return { saved: [], reinforced: [] };
  }
  if (extracted.length === 0) return { saved: [], reinforced: [] };

  const embeddings = await embedBatch(extracted.map((m) => m.fact));

  const saved: MemoryRecord[] = [];
  const reinforced: MemoryRecord[] = [];

  for (let i = 0; i < extracted.length; i++) {
    const m = extracted[i];
    const embedding = embeddings[i];
    const entity = m.entity.trim();
    const importance = Math.min(Math.max(m.importance, 0), 1);

    // Dedup pass 1: same entity in the same category with a near-identical fact.
    const siblings = findByEntity(entity, m.category);
    const dupe = siblings.find(
      (s) =>
        normalized(s.fact) === normalized(m.fact) ||
        cosineSimilarity(s.embedding, embedding) > DUPLICATE_SIMILARITY
    );

    if (dupe) {
      // Same memory heard again — newest phrasing wins, counters ratchet.
      reinforced.push(
        reinforceMemory(dupe.id, {
          fact: m.fact.trim(),
          importance,
          embedding: embedding ?? undefined,
        })
      );
    } else {
      saved.push(
        insertMemory({
          category: m.category,
          entity,
          fact: m.fact.trim(),
          sourceQuote: m.quote?.trim() || null,
          importance,
          embedding,
        })
      );
    }
  }

  return { saved, reinforced };
}

function normalized(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}
