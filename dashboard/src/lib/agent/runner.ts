import {
  GoogleGenerativeAI,
  type Part,
} from "@google/generative-ai";
import type { AgentEvent } from "@/lib/types";
import { formatMemoriesForPrompt, retrieveRelevant } from "@/lib/memory/retrieve";
import { browserScreenshot, closeSession } from "./browser";
import {
  actionLabel,
  executeTool,
  functionDeclarations,
  isBrowserTool,
} from "./tools";

/**
 * The agentic loop: Gemini function calling over the browser/search/memory
 * tools until it calls finish() or hits the step budget. Every step emits
 * events (thought / action / observation / screenshot) that the API route
 * streams to the dashboard over SSE.
 */

const MAX_STEPS = 24;
const AGENT_MODEL = process.env.AGENT_MODEL ?? "gemini-flash-latest";

const AGENT_SYSTEM = `You are Aural Agent: a browsing agent acting for the user of a voice assistant. You control a real Chromium browser through tools.

Method:
1. If user context might matter (home city, preferred airline, budget, diet), call memory_lookup ONCE with a broad query. It returns everything relevant in one shot — repeating it with different phrasings returns the same memories. If a detail isn't there, the user never said it: proceed with a sensible default (e.g. leave the departure city to the site's auto-detection) and note the assumption in your summary.
2. web_search to find the right site, then browser_goto the most promising result.
3. Read snapshots carefully. Interact via element refs from the LATEST snapshot only — refs go stale after every action.
4. If a page is a dead end (paywall, captcha, endless popups), go back or try another site rather than fighting it.
5. Prefer well-known sites (Google Flights, OpenTable, Amazon, official sites) for transactional tasks.

Hard rules:
- NEVER enter passwords, payment card numbers, or other credentials. If a site demands login/payment, get as far as possible without it, then finish() and tell the user what to do next.
- For bookings and purchases: set everything up (search results, dates, filters, item in cart) but STOP before the final confirm/pay step — finish() with the URL so the user completes it.
- Do not invent facts. If you could not find something, say so in the summary.
- Keep going until the task is done or clearly blocked; then call finish() exactly once with a concrete, specific summary.`;

type EmitFn = (ev: AgentEvent) => void;

/**
 * Free-tier Gemini keys rate-limit aggressively; an agent loop burns requests
 * fast. Retry 429s with growing waits instead of killing the whole run.
 */
async function sendWithRetry<T>(
  emit: EmitFn,
  isCancelled: () => boolean,
  send: () => Promise<T>
): Promise<T> {
  const waits = [15_000, 30_000, 60_000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await send();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const rateLimited = msg.includes("429") || msg.includes("RESOURCE_EXHAUSTED");
      if (!rateLimited || attempt >= waits.length || isCancelled()) throw e;
      const wait = waits[attempt];
      emit({
        type: "status",
        message: `Gemini rate limit hit — retrying in ${wait / 1000}s (free-tier keys are slow; a paid key fixes this)`,
      });
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

// Cancellation registry — the DELETE route flips the flag mid-run.
const g = globalThis as typeof globalThis & {
  __auralAgentRuns?: Map<string, { cancelled: boolean }>;
};
const runs = (g.__auralAgentRuns ??= new Map());

export function stopRun(runId: string): boolean {
  const run = runs.get(runId);
  if (run) run.cancelled = true;
  void closeSession(runId);
  return !!run;
}

export async function runAgent(opts: {
  runId: string;
  task: string;
  emit: EmitFn;
}): Promise<void> {
  const { runId, task, emit } = opts;
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    emit({ type: "error", message: "GEMINI_API_KEY is not configured." });
    return;
  }

  const state = { cancelled: false };
  runs.set(runId, state);

  try {
    // Front-load relevant long-term memory into the prompt so trivial
    // personalization doesn't cost a tool round-trip.
    const memories = await retrieveRelevant(task, 8);
    const memoryBlock = formatMemoriesForPrompt(memories);

    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: AGENT_MODEL,
      systemInstruction: AGENT_SYSTEM,
      tools: [{ functionDeclarations }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 2048 },
    });
    const chat = model.startChat();

    emit({ type: "status", message: "Agent started" });

    let next: string | Part[] =
      `Task: ${task}\n\n` +
      (memoryBlock
        ? `Known long-term context about the user:\n${memoryBlock}\n\n`
        : "") +
      `Today's date: ${new Date().toDateString()}. Begin.`;

    for (let step = 0; step < MAX_STEPS; step++) {
      if (state.cancelled) {
        emit({ type: "error", message: "Run stopped by user." });
        return;
      }

      const current = next;
      const result = await sendWithRetry(
        emit,
        () => state.cancelled,
        () => chat.sendMessage(current)
      );
      const response = result.response;

      const thought = response.text().trim();
      if (thought) emit({ type: "thought", text: thought });

      const calls = response.functionCalls() ?? [];
      if (calls.length === 0) {
        // Model answered in prose without finish() — treat it as the summary.
        emit({ type: "done", summary: thought || "Agent ended without a summary." });
        return;
      }

      const responses: Part[] = [];
      for (const call of calls) {
        const args = (call.args ?? {}) as Record<string, unknown>;

        if (call.name === "finish") {
          emit({
            type: "done",
            summary: String(args.summary ?? "Done."),
            url: args.url ? String(args.url) : undefined,
          });
          return;
        }

        emit({
          type: "action",
          tool: call.name,
          args,
          label: actionLabel(call.name, args),
        });

        let observation: Record<string, unknown>;
        try {
          observation = await executeTool(runId, call.name, args);
        } catch (e) {
          observation = {
            error: e instanceof Error ? e.message : String(e),
          };
        }

        emit({
          type: "observation",
          tool: call.name,
          summary: summarize(call.name, observation),
        });

        if (isBrowserTool(call.name)) {
          const shot = await browserScreenshot(runId);
          if (shot) emit({ type: "screenshot", ...shot });
        }

        responses.push({
          functionResponse: { name: call.name, response: observation },
        });
      }
      next = responses;
    }

    emit({
      type: "done",
      summary:
        "Step limit reached. The browser session is still open — refine the task to continue.",
    });
  } catch (e) {
    emit({
      type: "error",
      message: e instanceof Error ? e.message : String(e),
    });
  } finally {
    runs.delete(runId);
  }
}

function summarize(tool: string, obs: Record<string, unknown>): string {
  if (obs.error) return `Error: ${obs.error}`;
  if (tool === "web_search") {
    const r = obs.results as Array<{ title: string }> | undefined;
    return r?.length
      ? `${r.length} results — top: ${r[0].title}`
      : "No results";
  }
  if (tool === "memory_lookup") {
    const m = obs.memories as string[] | undefined;
    return m?.length ? `${m.length} memories recalled` : "Nothing relevant in memory";
  }
  const title = obs.title as string | undefined;
  const url = obs.url as string | undefined;
  const els = obs.elements as unknown[] | undefined;
  return `${title || "(untitled)"} — ${url ?? ""} (${els?.length ?? 0} interactive elements)`;
}
