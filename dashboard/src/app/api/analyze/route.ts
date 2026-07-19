import { GoogleGenerativeAI, SchemaType, type Schema } from "@google/generative-ai";
import type { NextRequest } from "next/server";
import { formatMemoriesForPrompt, retrieveRelevant } from "@/lib/memory/retrieve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SYSTEM_PROMPT = `You are a real-time conversation co-pilot watching a live transcript.

Your job: scan the latest snippet for SPECIFIC, ACTIONABLE references the speaker made — products, places, people, businesses, topics — and surface a tiny "would you like to act on this?" card with a useful link.

Rules:
- Only surface concrete entities the speaker actually mentioned. No speculation.
- Prefer ONE great suggestion over three weak ones. Often the right answer is zero.
- Skip greetings, filler, abstract concepts, and anything already obvious.
- Be terse. Title under 40 chars. Description one short sentence.
- When "Known context about the user" is provided, USE it to personalize:
  their home city for travel, dietary preferences for food, favorite brands
  for shopping. Personalized beats generic.

Kinds and link formats:
- "shop": product purchase intent → https://www.amazon.com/s?k=<query>
- "search": research / look-up intent → https://www.google.com/search?q=<query>
- "map": place, restaurant, address → https://www.google.com/maps/search/?api=1&query=<query>
- "calendar": event being scheduled → https://calendar.google.com/calendar/u/0/r/eventedit?text=<title>
- "info": general knowledge card → Wikipedia URL https://en.wikipedia.org/wiki/Special:Search?search=<query>

Encode the query with %20 for spaces.

Agent tasks:
Separately, if the LATEST line contains an explicit multi-step request that a
browsing agent should handle — "book me a flight to Denver", "find a sushi
place near downtown and check availability", "order more coffee filters",
"compare prices for the Sony XM5" — set agentTask:
- "task": a complete instruction for the agent, enriched with any relevant
  known user context (e.g. departure city) and dates from the conversation.
- "label": a short imperative label under 45 chars.
Only set agentTask for clear directives or strong intent, not casual mentions.
Set hasAgentTask=false and leave task/label empty when there is none (most turns).

Return the JSON object only.`;

const responseSchema: Schema = {
  type: SchemaType.OBJECT,
  properties: {
    suggestions: {
      type: SchemaType.ARRAY,
      items: {
        type: SchemaType.OBJECT,
        properties: {
          kind: {
            type: SchemaType.STRING,
            format: "enum",
            enum: ["shop", "search", "map", "calendar", "info"],
          },
          title: { type: SchemaType.STRING },
          description: { type: SchemaType.STRING },
          url: { type: SchemaType.STRING },
          actionLabel: { type: SchemaType.STRING },
        },
        required: ["kind", "title", "description", "url", "actionLabel"],
      },
    },
    hasAgentTask: { type: SchemaType.BOOLEAN },
    agentTask: {
      type: SchemaType.OBJECT,
      properties: {
        task: { type: SchemaType.STRING },
        label: { type: SchemaType.STRING },
      },
      required: ["task", "label"],
    },
  },
  required: ["suggestions", "hasAgentTask"],
};

export async function POST(request: NextRequest) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return Response.json(
      { error: "GEMINI_API_KEY not configured", suggestions: [] },
      { status: 500 }
    );
  }

  let body: { recent?: string; lastFinal?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON", suggestions: [] }, { status: 400 });
  }

  const recent = (body.recent ?? "").trim();
  const lastFinal = (body.lastFinal ?? "").trim();

  if (!lastFinal && !recent) {
    return Response.json({ suggestions: [] });
  }

  // Pull long-term memory relevant to what was just said so suggestions and
  // agent tasks are personalized (home city, diets, brands, ongoing plans).
  let memoryBlock = "";
  try {
    const memories = await retrieveRelevant(
      [lastFinal, recent].filter(Boolean).join("\n"),
      6
    );
    memoryBlock = formatMemoriesForPrompt(memories);
  } catch {
    // memory is best-effort; suggestions still work without it
  }

  const userPrompt =
    (memoryBlock
      ? `Known context about the user (long-term memory):\n${memoryBlock}\n\n`
      : "") +
    `Recent context:\n${recent || "(no prior context)"}\n\nLatest line:\n"${lastFinal}"\n\nDoes the latest line reference something specific and actionable? Return suggestions JSON.`;

  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      // Alias tracks the newest flash-lite; pinned versions age out for new keys.
      model: process.env.GEMINI_TEXT_MODEL ?? "gemini-flash-lite-latest",
      systemInstruction: SYSTEM_PROMPT,
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema,
        temperature: 0.3,
        maxOutputTokens: 768,
      },
    });

    const result = await model.generateContent(userPrompt);
    const text = result.response.text();
    const parsed = JSON.parse(text) as {
      suggestions?: unknown[];
      hasAgentTask?: boolean;
      agentTask?: { task?: string; label?: string };
    };
    return Response.json({
      suggestions: parsed.suggestions ?? [],
      agentTask:
        parsed.hasAgentTask && parsed.agentTask?.task?.trim()
          ? {
              task: parsed.agentTask.task.trim(),
              label:
                parsed.agentTask.label?.trim() ||
                parsed.agentTask.task.trim().slice(0, 45),
            }
          : null,
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return Response.json(
      { error: msg, suggestions: [] },
      { status: 500 }
    );
  }
}
