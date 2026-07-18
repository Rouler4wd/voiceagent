import type { NextRequest } from "next/server";
import {
  clearMemories,
  deleteMemory,
  listMemories,
  memoryCount,
} from "@/lib/memory/db";
import { retrieveRelevant } from "@/lib/memory/retrieve";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET  /api/memory            → newest memories (optionally ?category=)
 * GET  /api/memory?q=...      → relevance-ranked search
 * DELETE /api/memory?id=N     → forget one memory
 * DELETE /api/memory?all=1    → forget everything
 */

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get("q") ?? "").trim();
  const category = request.nextUrl.searchParams.get("category") ?? undefined;
  const limit = Number(request.nextUrl.searchParams.get("limit") ?? 200);

  try {
    if (q) {
      const memories = await retrieveRelevant(q, Math.min(limit, 50));
      return Response.json({ memories, total: memoryCount() });
    }
    return Response.json({
      memories: listMemories({ category, limit }),
      total: memoryCount(),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return Response.json({ error: msg, memories: [], total: 0 }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const id = request.nextUrl.searchParams.get("id");
  const all = request.nextUrl.searchParams.get("all");

  try {
    if (all === "1") {
      return Response.json({ ok: true, deleted: clearMemories() });
    }
    if (id) {
      return Response.json({ ok: deleteMemory(Number(id)) });
    }
    return Response.json(
      { ok: false, error: "Pass ?id=N or ?all=1" },
      { status: 400 }
    );
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return Response.json({ ok: false, error: msg }, { status: 500 });
  }
}
