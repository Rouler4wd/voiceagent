export type TranscriptLine = {
  id: string;
  ts: string;
  speaker: string;
  text: string;
  isFinal: boolean;
};

export type Suggestion = {
  id: string;
  kind: "shop" | "search" | "map" | "calendar" | "info";
  title: string;
  description: string;
  url: string;
  actionLabel: string;
  createdAt: number;
};

// --- Memory ---------------------------------------------------------------

export const MEMORY_CATEGORIES = [
  "person",
  "place",
  "food",
  "preference",
  "event",
  "plan",
  "fact",
  "media",
  "other",
] as const;

export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export type MemoryRecord = {
  id: number;
  category: MemoryCategory;
  entity: string;
  fact: string;
  sourceQuote: string | null;
  importance: number;
  mentionCount: number;
  createdAt: number;
  updatedAt: number;
  lastMentionedAt: number;
};

// --- Agent ----------------------------------------------------------------

/** A task the analyzer heard in conversation and proposes to the browsing agent. */
export type AgentTaskProposal = {
  id: string;
  task: string;
  label: string;
  createdAt: number;
};

/** One event in a streaming agent run, delivered over SSE. */
export type AgentEvent =
  | { type: "status"; message: string }
  | { type: "thought"; text: string }
  | { type: "action"; tool: string; args: Record<string, unknown>; label: string }
  | { type: "observation"; tool: string; summary: string }
  | { type: "screenshot"; dataUrl: string; url: string; title: string }
  | { type: "done"; summary: string; url?: string }
  | { type: "error"; message: string };
