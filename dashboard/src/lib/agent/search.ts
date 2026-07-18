/**
 * Keyless web search for the agent: scrape DuckDuckGo's HTML endpoint.
 * No API key, no SDK — works anywhere the dashboard has internet. If parsing
 * fails the agent still has the real browser to search interactively.
 */

export type SearchResult = { title: string; url: string; snippet: string };

const RESULT_RE =
  /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
const SNIPPET_RE =
  /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x?\d+;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** DDG wraps result URLs as //duckduckgo.com/l/?uddg=<encoded>&... — unwrap. */
function unwrapUrl(href: string): string {
  try {
    const url = new URL(href.startsWith("//") ? `https:${href}` : href);
    const uddg = url.searchParams.get("uddg");
    return uddg ? decodeURIComponent(uddg) : href;
  } catch {
    return href;
  }
}

export async function webSearch(
  query: string,
  limit = 6
): Promise<SearchResult[]> {
  const res = await fetch(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`,
    {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
          "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(12_000),
    }
  );
  if (!res.ok) throw new Error(`Search returned HTTP ${res.status}`);
  const html = await res.text();

  const titles: Array<{ url: string; title: string }> = [];
  for (const m of html.matchAll(RESULT_RE)) {
    titles.push({ url: unwrapUrl(m[1]), title: stripTags(m[2]) });
    if (titles.length >= limit) break;
  }
  const snippets: string[] = [];
  for (const m of html.matchAll(SNIPPET_RE)) {
    snippets.push(stripTags(m[1]));
    if (snippets.length >= limit) break;
  }

  return titles.map((t, i) => ({
    title: t.title,
    url: t.url,
    snippet: snippets[i] ?? "",
  }));
}
