"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  CircleNotch,
  Lightning,
  MagnifyingGlass,
  Play,
  Robot,
  Sparkle,
  Stop,
  Warning,
  X,
} from "@phosphor-icons/react";
import type { AgentEvent, AgentTaskProposal } from "@/lib/types";

/**
 * The agent cockpit: run a browsing task (typed, or proposed from live
 * conversation), watch the step feed and live browser screenshots stream in,
 * stop it at any time.
 */

type Props = {
  proposals: AgentTaskProposal[];
  onDismissProposal: (id: string) => void;
  onRunningChange: (running: boolean) => void;
};

type Step = AgentEvent & { id: string };

function uid(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function AgentPanel({
  proposals,
  onDismissProposal,
  onRunningChange,
}: Props) {
  const [task, setTask] = useState("");
  const [running, setRunning] = useState(false);
  const [steps, setSteps] = useState<Step[]>([]);
  const [screenshot, setScreenshot] = useState<{
    dataUrl: string;
    url: string;
    title: string;
  } | null>(null);
  const runIdRef = useRef<string | null>(null);
  const feedRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    onRunningChange(running);
  }, [running, onRunningChange]);

  useEffect(() => {
    feedRef.current?.scrollTo({ top: feedRef.current.scrollHeight });
  }, [steps]);

  const pushStep = (ev: AgentEvent) => {
    if (ev.type === "screenshot") {
      setScreenshot({ dataUrl: ev.dataUrl, url: ev.url, title: ev.title });
      return;
    }
    setSteps((prev) => [...prev.slice(-80), { ...ev, id: uid() }]);
  };

  const run = async (taskText: string) => {
    const clean = taskText.trim();
    if (!clean || running) return;
    const runId = uid();
    runIdRef.current = runId;
    setSteps([]);
    setScreenshot(null);
    setRunning(true);
    setTask(clean);

    try {
      const res = await fetch("/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ task: clean, runId }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => null);
        pushStep({
          type: "error",
          message: data?.error ?? `Agent request failed (${res.status})`,
        });
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const frames = buffer.split("\n\n");
        buffer = frames.pop() ?? "";
        for (const frame of frames) {
          const dataLine = frame
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!dataLine) continue;
          try {
            pushStep(JSON.parse(dataLine.slice(6)) as AgentEvent);
          } catch {
            // malformed frame — skip
          }
        }
      }
    } catch {
      pushStep({ type: "error", message: "Connection to the agent was lost." });
    } finally {
      setRunning(false);
      runIdRef.current = null;
    }
  };

  const stop = async () => {
    const runId = runIdRef.current;
    if (!runId) return;
    await fetch(`/api/agent?runId=${encodeURIComponent(runId)}`, {
      method: "DELETE",
    }).catch(() => {});
  };

  const stepIcon = (s: Step) => {
    const props = { size: 12, weight: "duotone" as const };
    switch (s.type) {
      case "thought":
        return <Sparkle {...props} className="text-fg-faint" />;
      case "action":
        return s.tool === "web_search" ? (
          <MagnifyingGlass {...props} className="text-accent" />
        ) : (
          <Lightning {...props} className="text-accent" />
        );
      case "observation":
        return <CircleNotch {...props} className="text-fg-faint" />;
      case "done":
        return <Robot {...props} className="text-confirm" />;
      case "error":
        return <Warning {...props} className="text-accent" />;
      default:
        return <CircleNotch {...props} className="text-fg-faint" />;
    }
  };

  const stepText = (s: Step): string => {
    switch (s.type) {
      case "status":
        return s.message;
      case "thought":
        return s.text;
      case "action":
        return s.label;
      case "observation":
        return s.summary;
      case "done":
        return s.summary;
      case "error":
        return s.message;
      default:
        return "";
    }
  };

  const doneStep = steps.find((s) => s.type === "done");

  return (
    <div className="flex flex-col gap-3">
      {/* Task input */}
      <div className="flex items-center gap-2">
        <input
          value={task}
          onChange={(e) => setTask(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void run(task);
          }}
          disabled={running}
          placeholder='Try "find a highly rated ramen spot open now"'
          className="flex-1 min-w-0 rounded-lg border border-border bg-white/[0.03] px-3 py-1.5 text-[12px] text-fg placeholder:text-fg-faint outline-none focus:border-border-strong disabled:opacity-50"
        />
        {running ? (
          <button
            type="button"
            onClick={() => void stop()}
            className="shrink-0 flex items-center gap-1 text-[11px] font-medium rounded-md bg-accent text-bg px-2.5 py-1.5 active:scale-[0.97] transition-all"
          >
            <Stop size={12} weight="fill" /> Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void run(task)}
            disabled={!task.trim()}
            className="shrink-0 flex items-center gap-1 text-[11px] font-medium rounded-md bg-accent-soft text-accent hover:bg-[rgba(247,109,86,0.2)] px-2.5 py-1.5 active:scale-[0.97] transition-all disabled:opacity-40"
          >
            <Play size={12} weight="fill" /> Run
          </button>
        )}
      </div>

      {/* Tasks heard in conversation */}
      {proposals.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="text-[10px] tracking-wider uppercase text-fg-faint font-mono px-1">
            heard in conversation
          </div>
          {proposals.map((p) => (
            <div
              key={p.id}
              className="slide-in flex items-center gap-2 rounded-xl border border-border bg-white/[0.02] p-2 pl-2.5"
            >
              <Robot size={13} weight="duotone" className="text-accent shrink-0" />
              <div className="flex-1 min-w-0 text-[12px] text-fg leading-tight truncate">
                {p.label}
              </div>
              <button
                type="button"
                disabled={running}
                onClick={() => {
                  onDismissProposal(p.id);
                  void run(p.task);
                }}
                className="shrink-0 flex items-center gap-1 text-[11px] text-accent font-medium rounded-md bg-accent-soft hover:bg-[rgba(247,109,86,0.2)] px-2 py-1 active:scale-[0.97] transition-all disabled:opacity-40"
              >
                Run <ArrowUpRight size={11} weight="bold" />
              </button>
              <button
                type="button"
                onClick={() => onDismissProposal(p.id)}
                className="shrink-0 text-fg-faint hover:text-fg p-1"
                title="Dismiss"
              >
                <X size={11} weight="bold" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Live browser view */}
      {screenshot && (
        <div className="rounded-xl border border-border overflow-hidden bg-black/30">
          <div className="flex items-center gap-2 px-2.5 py-1.5 border-b border-border">
            <span
              className={`size-1.5 rounded-full ${running ? "bg-accent live-dot" : "bg-confirm"}`}
            />
            <span className="text-[10px] font-mono text-fg-muted truncate">
              {screenshot.title || screenshot.url}
            </span>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={screenshot.dataUrl}
            alt="Agent browser view"
            className="w-full block"
          />
        </div>
      )}

      {/* Step feed */}
      {steps.length > 0 && (
        <div
          ref={feedRef}
          className="flex flex-col gap-1.5 max-h-[220px] overflow-y-auto scrollbar-thin rounded-xl border border-border bg-white/[0.02] p-2.5"
        >
          {steps.map((s) => (
            <div key={s.id} className="flex items-start gap-2">
              <span className="mt-0.5 shrink-0">{stepIcon(s)}</span>
              <span
                className={`text-[11px] leading-snug ${
                  s.type === "error"
                    ? "text-accent"
                    : s.type === "done"
                      ? "text-fg"
                      : s.type === "thought"
                        ? "text-fg-faint italic"
                        : "text-fg-muted"
                }`}
              >
                {stepText(s)}
              </span>
            </div>
          ))}
          {running && (
            <div className="flex items-center gap-2 text-[11px] text-fg-faint">
              <CircleNotch size={12} className="animate-spin" /> working…
            </div>
          )}
        </div>
      )}

      {/* Result */}
      {doneStep?.type === "done" && doneStep.url && (
        <a
          href={doneStep.url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center justify-center gap-1.5 text-[12px] text-accent font-medium rounded-xl bg-accent-soft hover:bg-[rgba(247,109,86,0.2)] px-3 py-2 active:scale-[0.98] transition-all"
        >
          Continue where the agent left off
          <ArrowUpRight size={12} weight="bold" />
        </a>
      )}

      {steps.length === 0 && proposals.length === 0 && (
        <div className="flex flex-col items-center gap-2 py-6 text-center">
          <Robot size={22} weight="duotone" className="text-fg-faint" />
          <div className="text-[12px] text-fg-faint max-w-[250px]">
            Give the agent a task — it searches the web, drives a real browser,
            and uses what it remembers about you. Say things like{" "}
            <span className="text-fg-muted">
              &ldquo;book me a flight to Denver next Friday&rdquo;
            </span>{" "}
            and it&rsquo;ll show up here.
          </div>
        </div>
      )}
    </div>
  );
}
