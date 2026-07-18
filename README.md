# Aural Intel - Made by Interns Pranauv & Nandan
*note the name Aural Intel is temporary set for testing.



Real-time conversation co-pilot: speak into your phone, see a live transcript on the dashboard, and get Gemini-powered suggestion cards.

The dashboard also has:

- **Long-term memory** — the app distills what you talk about (cities, foods,
  people, preferences, plans) into a local SQLite database and uses that
  context to personalize suggestions and agent tasks. Browse/search/forget it
  all in the **Memory** tab.
- **A browsing agent** — say "book me a flight to Denver next Friday" (or type
  a task in the **Agent** tab) and an agent with web search and a real Chromium
  browser goes and does it, streaming its steps and live screenshots to the
  dashboard. It stops short of payment/login steps and hands you the URL to
  finish.

See `docs/superpowers/specs/2026-07-18-memory-and-agent-actions-design.md` for
how these work.

## Projects

| Directory | Description |
|-----------|-------------|
| `dashboard/` | Next.js web app (Aural Intel) |
| `android-voice/` | Android companion app (Aural Voice) |
| `docs/` | Design specs and architecture notes |

## Quick start

### Dashboard

```bash
cd dashboard
cp .env.example .env.local        # add your Gemini API key
npm install
npx playwright install chromium   # one-time: browser for the agent
npm run dev
```

Open http://localhost:3000 in Chrome.

### Android app

1. Open `android-voice/` in Android Studio
2. Run on a physical device (same Wi-Fi as your Mac)
3. Scan the QR code on the dashboard, tap **Start mic**, and speak

See `android-voice/README.md` for full setup details.

## Environment

- `GEMINI_API_KEY` — required for suggestion cards, memory extraction, and the
  browsing agent
- `AGENT_MODEL` (optional) — model for the agent loop, default `gemini-2.5-flash`
- `AGENT_HEADFUL=1` (optional) — watch the agent's Chromium window instead of
  headless
- `AURAL_DB_PATH` (optional) — where the memory database lives, default
  `dashboard/data/aural-memory.db` (git-ignored)

ANOTHER IMPORTANT NOTE (Nandan Found This):

Make sure you use a PAID GEMINI API Key, as a Free one will have rate limits and the analysis will not work as well as it would have otherwise.

Never commit `.env.local` or other secret files.
