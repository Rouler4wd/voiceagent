"use client";

import { useEffect, useRef, useState } from "react";
import {
  Brain,
  CalendarBlank,
  CheckSquare,
  Circle,
  FilmStrip,
  ForkKnife,
  Heart,
  Info,
  MapPin,
  Trash,
  User,
  X,
} from "@phosphor-icons/react";
import type { MemoryCategory, MemoryRecord } from "@/lib/types";

/**
 * Live view of the agent's long-term memory: everything Gemini has distilled
 * from conversation, searchable and individually forgettable.
 */

function categoryIcon(category: MemoryCategory) {
  const props = { size: 13, weight: "duotone" as const };
  switch (category) {
    case "person":
      return <User {...props} />;
    case "place":
      return <MapPin {...props} />;
    case "food":
      return <ForkKnife {...props} />;
    case "preference":
      return <Heart {...props} />;
    case "event":
      return <CalendarBlank {...props} />;
    case "plan":
      return <CheckSquare {...props} />;
    case "media":
      return <FilmStrip {...props} />;
    case "fact":
      return <Info {...props} />;
    default:
      return <Circle {...props} />;
  }
}

function timeAgo(ts: number): string {
  const s = Math.max(1, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export function MemoryPanel({ refreshKey }: { refreshKey: number }) {
  const [memories, setMemories] = useState<MemoryRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [confirmClear, setConfirmClear] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = async (q: string) => {
    try {
      const res = await fetch(
        q ? `/api/memory?q=${encodeURIComponent(q)}` : "/api/memory"
      );
      if (!res.ok) return;
      const data: { memories?: MemoryRecord[]; total?: number } =
        await res.json();
      setMemories(data.memories ?? []);
      setTotal(data.total ?? 0);
    } catch {
      // transient — leave the current list
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const onSearch = (q: string) => {
    setQuery(q);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => void load(q), 300);
  };

  const forget = async (id: number) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
    setTotal((t) => Math.max(0, t - 1));
    await fetch(`/api/memory?id=${id}`, { method: "DELETE" }).catch(() => {});
  };

  const forgetAll = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      setTimeout(() => setConfirmClear(false), 3000);
      return;
    }
    setConfirmClear(false);
    setMemories([]);
    setTotal(0);
    await fetch(`/api/memory?all=1`, { method: "DELETE" }).catch(() => {});
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <input
          value={query}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Search memory…"
          className="flex-1 min-w-0 rounded-lg border border-border bg-white/[0.03] px-3 py-1.5 text-[12px] text-fg placeholder:text-fg-faint outline-none focus:border-border-strong"
        />
        <span className="shrink-0 text-[10px] font-mono text-fg-faint tabular-nums">
          {total} stored
        </span>
        {total > 0 && (
          <button
            type="button"
            onClick={() => void forgetAll()}
            title="Forget everything"
            className={`shrink-0 flex items-center gap-1 text-[11px] font-medium rounded-md px-2 py-1 transition-all active:scale-[0.97] ${
              confirmClear
                ? "bg-accent text-bg"
                : "bg-white/[0.04] text-fg-muted hover:text-accent border border-border"
            }`}
          >
            <Trash size={12} weight="duotone" />
            {confirmClear ? "Sure?" : ""}
          </button>
        )}
      </div>

      {loading ? (
        <div className="text-[12px] text-fg-faint py-3 px-1">Loading memory…</div>
      ) : memories.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <Brain size={22} weight="duotone" className="text-fg-faint" />
          <div className="text-[12px] text-fg-faint max-w-[240px]">
            {query
              ? "Nothing relevant in memory."
              : "Nothing remembered yet — as you talk, durable facts (places, foods, people, plans) are saved here and used to personalize suggestions."}
          </div>
        </div>
      ) : (
        <ul className="flex flex-col gap-2 max-h-[420px] overflow-y-auto scrollbar-thin pr-0.5">
          {memories.map((m) => (
            <li
              key={m.id}
              className="slide-in group flex items-start gap-2.5 rounded-xl border border-border bg-white/[0.02] p-2.5"
            >
              <div className="mt-0.5 size-6 rounded-md bg-accent-soft text-accent grid place-items-center shrink-0">
                {categoryIcon(m.category)}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="text-[13px] font-medium text-fg leading-tight truncate">
                    {m.entity}
                  </span>
                  <span className="text-[9px] tracking-wider uppercase font-mono text-fg-faint shrink-0">
                    {m.category}
                  </span>
                </div>
                <div className="text-[11px] text-fg-muted leading-snug mt-0.5">
                  {m.fact}
                </div>
                <div className="text-[10px] text-fg-faint font-mono mt-1 tabular-nums">
                  {m.mentionCount > 1 ? `×${m.mentionCount} · ` : ""}
                  {timeAgo(m.lastMentionedAt)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void forget(m.id)}
                title="Forget this"
                className="shrink-0 opacity-0 group-hover:opacity-100 text-fg-faint hover:text-accent transition-opacity p-1"
              >
                <X size={12} weight="bold" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
