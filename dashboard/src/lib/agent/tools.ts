import { SchemaType, type FunctionDeclaration } from "@google/generative-ai";
import { retrieveRelevant } from "@/lib/memory/retrieve";
import {
  browserBack,
  browserClick,
  browserGoto,
  browserRead,
  browserScroll,
  browserType,
  type PageSnapshot,
} from "./browser";
import { webSearch } from "./search";

/**
 * The agent's tool surface: declarations handed to Gemini function calling,
 * plus the executor that maps a function call onto the real browser / search /
 * memory implementations.
 */

export const functionDeclarations: FunctionDeclaration[] = [
  {
    name: "web_search",
    description:
      "Search the web. Returns titles, URLs and snippets. Use this first to find the right site before browsing.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        query: { type: SchemaType.STRING, description: "Search query" },
      },
      required: ["query"],
    },
  },
  {
    name: "browser_goto",
    description:
      "Navigate the browser to a URL. Returns a page snapshot with numbered interactive elements.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        url: { type: SchemaType.STRING, description: "Absolute URL to open" },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_read",
    description:
      "Re-read the current page: fresh text and fresh numbered element refs. Use after anything unexpected.",
    parameters: { type: SchemaType.OBJECT, properties: {} },
  },
  {
    name: "browser_click",
    description: "Click the element with the given ref from the latest snapshot.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        ref: { type: SchemaType.NUMBER, description: "Element ref number" },
      },
      required: ["ref"],
    },
  },
  {
    name: "browser_type",
    description:
      "Type into the input/textarea with the given ref (replaces its value). Optionally press Enter to submit.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        ref: { type: SchemaType.NUMBER, description: "Element ref number" },
        text: { type: SchemaType.STRING, description: "Text to enter" },
        press_enter: {
          type: SchemaType.BOOLEAN,
          description: "Press Enter after typing (submit)",
        },
      },
      required: ["ref", "text"],
    },
  },
  {
    name: "browser_scroll",
    description: "Scroll the page to reveal more content and elements.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        direction: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["down", "up"],
        },
      },
      required: ["direction"],
    },
  },
  {
    name: "browser_back",
    description: "Go back to the previous page.",
    parameters: { type: SchemaType.OBJECT, properties: {} },
  },
  {
    name: "memory_lookup",
    description:
      "Look up what is known about the user (preferences, home city, people, plans) relevant to a query.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        query: { type: SchemaType.STRING, description: "What to recall" },
      },
      required: ["query"],
    },
  },
  {
    name: "finish",
    description:
      "End the run. Summarize what you found or set up, and include the most useful URL for the user to continue from.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        summary: {
          type: SchemaType.STRING,
          description: "2-4 sentence result summary for the user",
        },
        url: {
          type: SchemaType.STRING,
          description: "Best URL for the user to open (optional)",
        },
      },
      required: ["summary"],
    },
  },
];

/** Compact snapshot rendering the model can act on without blowing context. */
export function describeSnapshot(s: PageSnapshot): Record<string, unknown> {
  return {
    url: s.url,
    title: s.title,
    page_text: s.text.slice(0, 2200),
    elements: s.elements.map((e) => {
      let line = `[${e.ref}] <${e.tag}${e.type ? ` type=${e.type}` : ""}>`;
      if (e.text) line += ` "${e.text}"`;
      else if (e.placeholder) line += ` placeholder="${e.placeholder}"`;
      if (e.href) line += ` → ${e.href}`;
      return line;
    }),
  };
}

/** True for tools that touch the page (worth a screenshot afterwards). */
export function isBrowserTool(name: string): boolean {
  return name.startsWith("browser_");
}

export async function executeTool(
  sessionId: string,
  name: string,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  switch (name) {
    case "web_search": {
      const query = String(args.query ?? "");
      try {
        const results = await webSearch(query);
        if (results.length) return { results };
      } catch {
        // scrape endpoint unreachable/blocked — fall through to the browser
      }
      // Bot-gated or empty: run the search in the real browser instead, so
      // the model gets clickable results either way.
      const snap = await browserGoto(
        sessionId,
        `https://duckduckgo.com/?q=${encodeURIComponent(query)}`
      );
      return {
        note: "Search API was unavailable; opened search results in the browser.",
        ...describeSnapshot(snap),
      };
    }
    case "browser_goto":
      return describeSnapshot(await browserGoto(sessionId, String(args.url ?? "")));
    case "browser_read":
      return describeSnapshot(await browserRead(sessionId));
    case "browser_click":
      return describeSnapshot(await browserClick(sessionId, Number(args.ref)));
    case "browser_type":
      return describeSnapshot(
        await browserType(
          sessionId,
          Number(args.ref),
          String(args.text ?? ""),
          Boolean(args.press_enter)
        )
      );
    case "browser_scroll":
      return describeSnapshot(
        await browserScroll(
          sessionId,
          args.direction === "up" ? "up" : "down"
        )
      );
    case "browser_back":
      return describeSnapshot(await browserBack(sessionId));
    case "memory_lookup": {
      const memories = await retrieveRelevant(String(args.query ?? ""), 8);
      return {
        memories: memories.map((m) => `[${m.category}] ${m.entity}: ${m.fact}`),
      };
    }
    default:
      return { error: `Unknown tool: ${name}` };
  }
}

/** Short human-readable label for the live activity feed. */
export function actionLabel(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case "web_search":
      return `Searching: ${args.query}`;
    case "browser_goto":
      return `Opening ${args.url}`;
    case "browser_read":
      return "Reading page";
    case "browser_click":
      return `Clicking element ${args.ref}`;
    case "browser_type":
      return `Typing "${String(args.text ?? "").slice(0, 40)}"`;
    case "browser_scroll":
      return `Scrolling ${args.direction}`;
    case "browser_back":
      return "Going back";
    case "memory_lookup":
      return `Recalling: ${args.query}`;
    default:
      return name;
  }
}
