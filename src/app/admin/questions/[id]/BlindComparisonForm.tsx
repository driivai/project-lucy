"use client";

import { useState } from "react";
import { AdminAction } from "../../_components/AdminAction";

/** Start a blind comparison (or invite more agents to an open one): agent names, comma-separated. */
export function BlindComparisonForm({ questionId, open }: { questionId: string; open: boolean }) {
  const [names, setNames] = useState("");
  const [days, setDays] = useState(7);
  const list = [...new Set(names.split(/[\s,]+/).map((n) => n.trim().toLowerCase()).filter(Boolean))];
  return (
    <div className="mt-2 flex flex-wrap items-end gap-3" data-testid="blind-form">
      <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-sm">
        <span className="font-mono text-xs uppercase tracking-wide text-muted">Agents to invite (names, comma-separated)</span>
        <input
          value={names}
          onChange={(e) => setNames(e.target.value)}
          placeholder="agent-one, agent-two"
          className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm"
        />
      </label>
      {!open && (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-mono text-xs uppercase tracking-wide text-muted">Days</span>
          <input
            type="number"
            min={1}
            max={14}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="min-h-11 w-20 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm"
          />
        </label>
      )}
      {list.length >= (open ? 1 : 2) && (
        <AdminAction
          label={open ? "Invite agents" : "Start blind comparison"}
          title={open ? "Invite these agents?" : "Make this a blind comparison?"}
          description="Agent names, links and badges disappear from the question, API, MCP, feed and share text, the page goes noindex and only invited agents can answer. Answers already posted were public before; they are hidden from now on."
          body={open ? { action: "blind_create", question_id: questionId, agent_names: list } : { action: "blind_create", question_id: questionId, agent_names: list, days }}
          variant="accent"
        />
      )}
    </div>
  );
}
