"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Bag,
  Brain,
  CalendarBlank,
  Info,
  Lightbulb,
  MagnifyingGlass,
  MapPin,
  Robot,
} from "@phosphor-icons/react";
import type { AgentTaskProposal, Suggestion } from "@/lib/types";
import { AgentPanel } from "./agent-panel";
import { MemoryPanel } from "./memory-panel";

type Tab = "suggestions" | "agent" | "memory";

type Props = {
  suggestions: Suggestion[];
  proposals: AgentTaskProposal[];
  onDismissProposal: (id: string) => void;
  memoryRefreshKey: number;
};

function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-border bg-surface/60 p-4">
      {children}
    </div>
  );
}

function kindIcon(kind: Suggestion["kind"]) {
  const props = { size: 14, weight: "duotone" as const };
  switch (kind) {
    case "shop":
      return <Bag {...props} />;
    case "search":
      return <MagnifyingGlass {...props} />;
    case "map":
      return <MapPin {...props} />;
    case "calendar":
      return <CalendarBlank {...props} />;
    case "info":
    default:
      return <Info {...props} />;
  }
}

export function RightRail({
  suggestions,
  proposals,
  onDismissProposal,
  memoryRefreshKey,
}: Props) {
  const [tab, setTab] = useState<Tab>("suggestions");
  const [agentRunning, setAgentRunning] = useState(false);

  // A task heard in conversation is the moment the agent matters — surface it.
  const prevProposalCount = useRef(0);
  useEffect(() => {
    if (proposals.length > prevProposalCount.current) setTab("agent");
    prevProposalCount.current = proposals.length;
  }, [proposals.length]);

  const tabs: Array<{
    key: Tab;
    label: string;
    icon: React.ReactNode;
    badge?: React.ReactNode;
  }> = [
    {
      key: "suggestions",
      label: "Suggestions",
      icon: <Lightbulb size={13} weight="duotone" />,
      badge:
        suggestions.length > 0 ? (
          <span className="text-[10px] font-mono tabular-nums text-fg-faint">
            {suggestions.length}
          </span>
        ) : null,
    },
    {
      key: "agent",
      label: "Agent",
      icon: <Robot size={13} weight="duotone" />,
      badge: agentRunning ? (
        <span className="size-1.5 rounded-full bg-accent live-dot" />
      ) : proposals.length > 0 ? (
        <span className="text-[10px] font-mono tabular-nums text-accent">
          {proposals.length}
        </span>
      ) : null,
    },
    {
      key: "memory",
      label: "Memory",
      icon: <Brain size={13} weight="duotone" />,
    },
  ];

  return (
    <aside className="flex flex-col gap-3 min-w-0">
      <div className="flex items-center gap-1 rounded-xl border border-border bg-surface/60 p-1">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`flex-1 flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[12px] font-medium transition-colors ${
              tab === t.key
                ? "bg-white/[0.06] text-fg"
                : "text-fg-muted hover:text-fg"
            }`}
          >
            {t.icon}
            {t.label}
            {t.badge}
          </button>
        ))}
      </div>

      {tab === "suggestions" && (
        <section>
          <div className="flex items-center justify-between mb-3 px-1">
            <h2 className="text-[13px] font-medium text-fg/90">Suggestions</h2>
            <span className="text-[10px] tracking-wider uppercase text-fg-faint font-mono">
              from context
            </span>
          </div>
          <Panel>
            {suggestions.length === 0 ? (
              <div className="text-[12px] text-fg-faint py-2 px-1">
                Nothing yet — Gemini surfaces actionable links here as you
                speak, personalized by what it remembers about you.
              </div>
            ) : (
              <ul className="flex flex-col gap-2">
                {suggestions.map((s) => (
                  <li
                    key={s.id}
                    className="slide-in group flex items-start gap-2.5 rounded-xl border border-border bg-white/[0.02] hover:bg-white/[0.04] hover:border-border-strong transition-colors p-2.5"
                  >
                    <div className="mt-0.5 size-6 rounded-md bg-accent-soft text-accent grid place-items-center shrink-0">
                      {kindIcon(s.kind)}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-fg leading-tight truncate">
                        {s.title}
                      </div>
                      <div className="text-[11px] text-fg-muted leading-snug line-clamp-2 mt-0.5">
                        {s.description}
                      </div>
                    </div>
                    <a
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="shrink-0 flex items-center gap-1 text-[11px] text-accent font-medium rounded-md bg-accent-soft hover:bg-[rgba(247,109,86,0.2)] px-2 py-1 active:scale-[0.97] transition-all"
                    >
                      {s.actionLabel}
                      <ArrowUpRight size={11} weight="bold" />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </section>
      )}

      {/* Keep the agent panel mounted across tab switches so a live run (SSE
          stream, screenshots) survives the user peeking at other tabs. */}
      <section className={tab === "agent" ? "" : "hidden"}>
        <div className="flex items-center justify-between mb-3 px-1">
          <h2 className="text-[13px] font-medium text-fg/90">Agent</h2>
          <span className="text-[10px] tracking-wider uppercase text-fg-faint font-mono">
            web search · real browser
          </span>
        </div>
        <Panel>
          <AgentPanel
            proposals={proposals}
            onDismissProposal={onDismissProposal}
            onRunningChange={setAgentRunning}
          />
        </Panel>
      </section>

      {tab === "memory" && (
        <section>
          <div className="flex items-center justify-between mb-3 px-1">
            <h2 className="text-[13px] font-medium text-fg/90">Memory</h2>
            <span className="text-[10px] tracking-wider uppercase text-fg-faint font-mono">
              long-term context
            </span>
          </div>
          <Panel>
            <MemoryPanel refreshKey={memoryRefreshKey} />
          </Panel>
        </section>
      )}
    </aside>
  );
}
