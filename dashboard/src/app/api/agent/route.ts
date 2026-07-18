import type { NextRequest } from "next/server";
import type { AgentEvent } from "@/lib/types";
import { runAgent, stopRun } from "@/lib/agent/runner";
import { closeSession } from "@/lib/agent/browser";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Agent runs are long-lived (browser navigation + many model round-trips).
export const maxDuration = 600;

/**
 * POST /api/agent { task, runId } → SSE stream of AgentEvent frames.
 * DELETE /api/agent?runId=...    → cancel the run and close its browser.
 *
 * POST (not GET/EventSource) because the task text belongs in the body; the
 * client reads the stream with fetch + ReadableStream.
 */
export async function POST(request: NextRequest) {
  let body: { task?: string; runId?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const task = (body.task ?? "").trim();
  const runId = (body.runId ?? "").trim() || `run-${Date.now()}`;
  if (!task) {
    return Response.json({ error: "Missing task" }, { status: 400 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const emit = (ev: AgentEvent) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`event: agent\ndata: ${JSON.stringify(ev)}\n\n`)
          );
        } catch {
          closed = true;
        }
      };

      request.signal.addEventListener("abort", () => {
        closed = true;
        stopRun(runId);
      });

      runAgent({ runId, task, emit })
        .catch((e) => {
          emit({
            type: "error",
            message: e instanceof Error ? e.message : String(e),
          });
        })
        .finally(() => {
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

export async function DELETE(request: NextRequest) {
  const runId = (request.nextUrl.searchParams.get("runId") ?? "").trim();
  if (!runId) {
    return Response.json({ ok: false, error: "Missing runId" }, { status: 400 });
  }
  const wasRunning = stopRun(runId);
  await closeSession(runId);
  return Response.json({ ok: true, wasRunning });
}
