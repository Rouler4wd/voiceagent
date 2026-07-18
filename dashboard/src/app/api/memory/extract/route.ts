import type { NextRequest } from "next/server";
import { extractAndStore } from "@/lib/memory/extract";
import { memoryCount } from "@/lib/memory/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/memory/extract { lines: [{speaker, text, ts?}] }
 * The dashboard batches finalized transcript lines here; Gemini distills them
 * into long-term memories (see src/lib/memory/extract.ts).
 */
export async function POST(request: NextRequest) {
  let body: {
    lines?: Array<{ speaker?: string; text?: string; ts?: number }>;
  };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const lines = (body.lines ?? [])
    .filter((l) => typeof l.text === "string" && l.text.trim())
    .map((l) => ({
      speaker: (l.speaker ?? "You").slice(0, 40),
      text: l.text!.trim().slice(0, 2000),
      ts: typeof l.ts === "number" ? l.ts : undefined,
    }))
    .slice(0, 50);

  if (lines.length === 0) {
    return Response.json({ saved: [], reinforced: [], total: memoryCount() });
  }

  try {
    const { saved, reinforced } = await extractAndStore(lines);
    return Response.json({ saved, reinforced, total: memoryCount() });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return Response.json(
      { error: msg, saved: [], reinforced: [] },
      { status: 500 }
    );
  }
}
