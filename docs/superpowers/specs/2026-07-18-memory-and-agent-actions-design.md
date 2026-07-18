# Agent Memory + Agentic Browser Actions — Design

**Date:** 2026-07-18
**Status:** Implemented

## Summary

Two major capabilities on top of the existing live-transcription dashboard:

1. **Long-term memory.** The app listens to the conversation, distills durable
   facts about the user (cities, foods, people, preferences, plans) into a
   SQLite database, and injects the relevant ones back into every Gemini call
   so suggestions and agent tasks are personalized.
2. **Agentic actions.** A browsing agent that takes a task — typed, or heard in
   conversation ("book me a flight to Denver") — and executes it with web
   search plus a real Chromium browser (Playwright), streaming its steps and
   live screenshots to the dashboard.

## Architecture

```
finalized transcript lines ──batch──▶ POST /api/memory/extract
                                          │ Gemini structured extraction
                                          ▼
                              SQLite (data/aural-memory.db)
                              memories + embeddings + FTS5 + conversation_log
                                          ▲                    │
        POST /api/analyze ── retrieveRelevant(hybrid ranking) ─┘
              │ suggestions personalized by memory
              │ + agentTask detected from explicit spoken directives
              ▼
        dashboard right rail: Suggestions │ Agent │ Memory tabs
                                          │ run task
                                          ▼
        POST /api/agent (SSE) ── Gemini function-calling loop
              tools: web_search · browser_goto/read/click/type/scroll/back
                     · memory_lookup · finish
              browser: Playwright Chromium, numbered-element snapshots,
                       live JPEG screenshots streamed to the UI
```

## Memory subsystem (`src/lib/memory/`)

- **`db.ts`** — better-sqlite3 (WAL). Tables: `memories` (category, entity,
  fact, importance, mention_count, embedding blob, timestamps),
  `memories_fts` (FTS5, trigger-synced), `conversation_log` (every finalized
  line). Handle cached on `globalThis` to survive dev hot reloads, same trick
  as `relay.ts`.
- **`embeddings.ts`** — Gemini `text-embedding-004`; embeddings stored as
  Float32 blobs. All calls degrade to `null` (keyword-only mode) without a key.
- **`extract.ts`** — batches of transcript lines → Gemini
  (`gemini-2.5-flash-lite`, structured output) → memories with category /
  entity / one-sentence fact / importance. Dedup: same entity+category with
  near-identical fact (normalized match or cosine > 0.88) **reinforces** the
  existing row (mention_count++, newest phrasing wins, importance ratchets)
  instead of inserting.
- **`retrieve.ts`** — hybrid ranking:
  `(0.55·cosine + 0.20·keyword + 0.15·recency + 0.10·strength) · (0.6 + 0.4·importance)`
  with a ~10-day recency half-life. Used by `/api/analyze`, the agent's system
  prompt, the `memory_lookup` tool, and Memory-tab search.

Extraction cadence (dashboard): lines queue up and flush to
`/api/memory/extract` after a 6 s lull or 4 lines, and on mic stop.

## Agent subsystem (`src/lib/agent/`)

- **`browser.ts`** — Playwright Chromium session per run id, reaped after
  5 idle minutes. Pages are exposed to the model as *snapshots*: visible
  interactive elements annotated with `data-aural-ref="<n>"` plus page text,
  so the model clicks/types by ref and never invents selectors. Guardrail:
  refuses to fill password/payment fields. Env knobs: `AGENT_HEADFUL`,
  `AGENT_CHROMIUM_PATH`, `AGENT_BROWSER_ARGS`, `AGENT_IGNORE_HTTPS_ERRORS`,
  honors `HTTPS_PROXY`.
- **`search.ts`** — keyless web search scraping DuckDuckGo's HTML endpoint;
  if it's bot-gated the executor falls back to searching inside the real
  browser.
- **`tools.ts`** — Gemini function declarations + executor + compact snapshot
  serializer (≤120 elements, ~2 KB text) to keep loop context small.
- **`runner.ts`** — the loop: memory context front-loaded into the prompt,
  `gemini-2.5-flash` (override: `AGENT_MODEL`) with function calling, max 24
  steps, each browser action followed by a JPEG screenshot event. Safety rules
  in the system prompt: never enter credentials; stop before final
  purchase/booking confirmation and hand the URL back to the user.

## API

| Route | What |
|---|---|
| `GET /api/memory` | list (or `?q=` relevance search) + total |
| `DELETE /api/memory?id=N` / `?all=1` | forget one / everything |
| `POST /api/memory/extract` | transcript batch → stored memories |
| `POST /api/agent` | `{task, runId}` → SSE stream of agent events |
| `DELETE /api/agent?runId=` | cancel run, close its browser |
| `POST /api/analyze` | now memory-aware; also returns `agentTask` when the latest line is an explicit directive |

## Dashboard

The static demo right rail was replaced with live tabs:

- **Suggestions** — as before, now personalized by memory.
- **Agent** — task input, "heard in conversation" proposals (auto-surfaced
  when `/api/analyze` detects a directive; the rail auto-switches to this
  tab), streaming step feed, live browser screenshot, stop button, "continue
  where the agent left off" link. Panel stays mounted across tab switches so
  a live run survives.
- **Memory** — searchable list of everything remembered, per-item forget and
  forget-all.

## Decisions

- **SQLite over a vector DB** — single-user local app; brute-force cosine over
  ≤2000 rows is microseconds, and FTS5 gives keyword recall for free.
- **Numbered-element snapshots over screenshots-to-model** — an order of
  magnitude cheaper per step and far more reliable for clicking; screenshots
  are still captured for the *human* watching the run.
- **Proposals, not auto-runs** — a task heard in speech becomes a one-click
  chip, never an automatic browser run; overheard speech is too noisy to
  spend agent actions on unconfirmed.
- **Keyless DDG search with browser fallback** — no second API key; datacenter
  bot-walls degrade gracefully into browsing a search page.
