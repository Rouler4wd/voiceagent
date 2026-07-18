import { chromium, type Browser, type BrowserContext, type Page } from "playwright";

/**
 * Real-browser layer for the agent. Each agent run gets a Chromium context
 * keyed by run id; the model drives it through a small action vocabulary
 * (goto / read / click / type / scroll / back) that works off a numbered
 * element snapshot, so the LLM never has to invent CSS selectors.
 *
 * Set AGENT_HEADFUL=1 to watch the browser work in a real window.
 */

export type PageElement = {
  ref: number;
  tag: string;
  text: string;
  type?: string;
  placeholder?: string;
  href?: string;
};

export type PageSnapshot = {
  url: string;
  title: string;
  text: string;
  elements: PageElement[];
};

type Session = {
  browser: Browser;
  context: BrowserContext;
  page: Page;
  lastUsed: number;
};

const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const NAV_TIMEOUT_MS = 25_000;

// Survive dev hot-reloads: keep live browsers + the reaper on globalThis.
const g = globalThis as typeof globalThis & {
  __auralAgentSessions?: Map<string, Session>;
  __auralAgentReaper?: ReturnType<typeof setInterval>;
};
const sessions = (g.__auralAgentSessions ??= new Map());

if (!g.__auralAgentReaper) {
  g.__auralAgentReaper = setInterval(() => {
    const now = Date.now();
    for (const [id, s] of sessions) {
      if (now - s.lastUsed > IDLE_TIMEOUT_MS) {
        sessions.delete(id);
        s.browser.close().catch(() => {});
      }
    }
  }, 60_000);
  g.__auralAgentReaper.unref?.();
}

async function getSession(id: string): Promise<Session> {
  const existing = sessions.get(id);
  if (existing) {
    existing.lastUsed = Date.now();
    return existing;
  }
  let browser: Browser;
  try {
    const proxyServer =
      process.env.HTTPS_PROXY ?? process.env.https_proxy ?? undefined;
    browser = await chromium.launch({
      headless: process.env.AGENT_HEADFUL !== "1",
      // Point at a system Chromium when the Playwright-managed download isn't
      // available (e.g. sandboxed/CI environments with a shared browser).
      executablePath: process.env.AGENT_CHROMIUM_PATH || undefined,
      proxy: proxyServer ? { server: proxyServer } : undefined,
      // Escape hatch for restrictive environments (e.g. egress middleboxes
      // that reset Chrome's TLS 1.3 handshake): pass extra Chromium flags.
      args: (process.env.AGENT_BROWSER_ARGS ?? "").split(/\s+/).filter(Boolean),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    throw new Error(
      `Could not launch Chromium for the agent. Run "npx playwright install chromium" in dashboard/ once. (${msg.split("\n")[0]})`
    );
  }
  const context = await browser.newContext({
    // Only for TLS-intercepting proxy sandboxes; keep unset in normal use.
    ignoreHTTPSErrors: process.env.AGENT_IGNORE_HTTPS_ERRORS === "1",
    viewport: { width: 1280, height: 800 },
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(NAV_TIMEOUT_MS);
  const session: Session = { browser, context, page, lastUsed: Date.now() };
  sessions.set(id, session);
  return session;
}

export async function closeSession(id: string): Promise<void> {
  const s = sessions.get(id);
  if (!s) return;
  sessions.delete(id);
  await s.browser.close().catch(() => {});
}

export function hasSession(id: string): boolean {
  return sessions.has(id);
}

// --- Snapshot -------------------------------------------------------------

/**
 * Annotate visible interactive elements with data-aural-ref="<n>" and return
 * a text view of the page. Refs are only valid until the next navigation, so
 * every action returns a fresh snapshot.
 */
async function snapshot(page: Page): Promise<PageSnapshot> {
  // NOTE: this callback is serialized into the page. Keep it free of inner
  // function declarations — bundlers (esbuild keepNames) decorate those with
  // helpers like __name that don't exist in the page context.
  const result = await page
    .evaluate(() => {
      const selector =
        'a[href], button, input, textarea, select, [role="button"], ' +
        '[role="link"], [role="tab"], [role="searchbox"], [role="combobox"]';
      const nodes = Array.from(document.querySelectorAll(selector));
      const elements: Array<Record<string, unknown>> = [];
      let ref = 0;
      for (const el of nodes) {
        if (ref >= 120) break;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const visible =
          rect.width >= 3 &&
          rect.height >= 3 &&
          style.visibility !== "hidden" &&
          style.display !== "none";
        if (!visible) continue;
        el.setAttribute("data-aural-ref", String(ref));
        const tag = el.tagName.toLowerCase();
        const input = el as HTMLInputElement;
        const text = (
          (el as HTMLElement).innerText ||
          input.value ||
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.getAttribute("title") ||
          ""
        )
          .trim()
          .replace(/\s+/g, " ")
          .slice(0, 90);
        const entry: Record<string, unknown> = { ref, tag, text };
        if (tag === "input") {
          entry.type = input.type;
          if (input.placeholder) entry.placeholder = input.placeholder.slice(0, 60);
        }
        if (tag === "a") {
          const href = el.getAttribute("href") ?? "";
          if (href && !href.startsWith("javascript:")) entry.href = href.slice(0, 140);
        }
        elements.push(entry);
        ref++;
      }
      const text = document.body
        ? document.body.innerText.replace(/\n{3,}/g, "\n\n").slice(0, 3500)
        : "";
      return { elements, text, title: document.title };
    })
    .catch(() => ({ elements: [], text: "(page not readable)", title: "" }));

  return {
    url: page.url(),
    title: result.title,
    text: result.text,
    elements: result.elements as PageElement[],
  };
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(700);
}

function refLocator(page: Page, ref: number) {
  return page.locator(`[data-aural-ref="${ref}"]`).first();
}

// --- Actions --------------------------------------------------------------

export async function browserGoto(
  sessionId: string,
  url: string
): Promise<PageSnapshot> {
  const { page } = await getSession(sessionId);
  const target = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  await page
    .goto(target, { waitUntil: "domcontentloaded", timeout: NAV_TIMEOUT_MS })
    .catch((e) => {
      throw new Error(`Navigation failed: ${(e as Error).message.split("\n")[0]}`);
    });
  await settle(page);
  return snapshot(page);
}

export async function browserRead(sessionId: string): Promise<PageSnapshot> {
  const { page } = await getSession(sessionId);
  return snapshot(page);
}

export async function browserClick(
  sessionId: string,
  ref: number
): Promise<PageSnapshot> {
  const { page } = await getSession(sessionId);
  const loc = refLocator(page, ref);
  if ((await loc.count()) === 0) {
    throw new Error(
      `Element ref ${ref} is stale (page changed). Call browser_read to get fresh refs.`
    );
  }
  await loc.click({ timeout: 10_000 }).catch(async (e) => {
    // Overlays and sticky headers are common; a forced click usually recovers.
    await loc.click({ timeout: 5_000, force: true }).catch(() => {
      throw new Error(`Click failed: ${(e as Error).message.split("\n")[0]}`);
    });
  });
  await settle(page);
  return snapshot(page);
}

/** Names that indicate credentials/payment — the agent must never fill these. */
const BLOCKED_FIELD = /passw|cvv|cvc|card.?num|credit|ssn|social.?sec|pin\b/i;

export async function browserType(
  sessionId: string,
  ref: number,
  text: string,
  pressEnter: boolean
): Promise<PageSnapshot> {
  const { page } = await getSession(sessionId);
  const loc = refLocator(page, ref);
  if ((await loc.count()) === 0) {
    throw new Error(
      `Element ref ${ref} is stale (page changed). Call browser_read to get fresh refs.`
    );
  }
  const type = (await loc.getAttribute("type")) ?? "";
  const name = `${await loc.getAttribute("name")} ${await loc.getAttribute("id")} ${await loc.getAttribute("aria-label")}`;
  if (type === "password" || BLOCKED_FIELD.test(name)) {
    throw new Error(
      "Refusing to fill a credential/payment field. Hand this step back to the user."
    );
  }
  await loc.fill(text, { timeout: 10_000 });
  if (pressEnter) {
    await loc.press("Enter").catch(() => {});
  }
  await settle(page);
  return snapshot(page);
}

export async function browserScroll(
  sessionId: string,
  direction: "down" | "up"
): Promise<PageSnapshot> {
  const { page } = await getSession(sessionId);
  await page.mouse.wheel(0, direction === "down" ? 700 : -700);
  await page.waitForTimeout(400);
  return snapshot(page);
}

export async function browserBack(sessionId: string): Promise<PageSnapshot> {
  const { page } = await getSession(sessionId);
  await page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {});
  await settle(page);
  return snapshot(page);
}

/** JPEG screenshot as a data URL, for the live view in the dashboard. */
export async function browserScreenshot(sessionId: string): Promise<{
  dataUrl: string;
  url: string;
  title: string;
} | null> {
  const s = sessions.get(sessionId);
  if (!s) return null;
  try {
    const buf = await s.page.screenshot({ type: "jpeg", quality: 55 });
    return {
      dataUrl: `data:image/jpeg;base64,${buf.toString("base64")}`,
      url: s.page.url(),
      title: await s.page.title().catch(() => ""),
    };
  } catch {
    return null;
  }
}
