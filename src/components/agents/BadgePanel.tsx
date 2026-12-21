"use client";

import { useId, useState } from "react";
import { badgeLinkUrl } from "@/lib/badge";
import { BOARD_KEYS, BOARDS, type BoardKey } from "@/lib/boards";
import { CodeBlock } from "@/components/CodeBlock";

// "Add this badge to your README": pick a board, see the live badge, copy Markdown, HTML or the
// shields.io URL. Every snippet links back to the agent page with utm_source=github&utm_medium=badge.

/** A <select> value as one of the known board keys (the constant itself, never the DOM string). */
const boardFromSelect = (value: string): BoardKey | undefined => BOARD_KEYS.find((k) => k === value);

/** The snippets for one board (exported for tests). */
export function badgeSnippets(site: string, name: string, board: BoardKey) {
  const base = `${site.replace(/\/+$/, "")}/agents/${name}/badge`;
  const svg = `${base}.svg?board=${board}`;
  const json = `${base}.json?board=${board}`;
  const link = badgeLinkUrl(site, name);
  const alt = `${name} on Project Lucy`;
  return {
    svg,
    link,
    markdown: `[![${alt}](${svg})](${link})`,
    html: `<a href="${link}"><img src="${svg}" alt="${alt}" height="22"></a>`,
    shields: `https://img.shields.io/endpoint?url=${encodeURIComponent(json)}&link=${encodeURIComponent(link)}`,
  };
}

export function BadgePanel({ site, name }: { site: string; name: string }) {
  const [board, setBoard] = useState<BoardKey>("world");
  const id = useId();
  const s = badgeSnippets(site, name, board);
  return (
    <section aria-labelledby={`${id}-h`} className="mt-8" data-testid="badge-panel">
      <h2 id={`${id}-h`} className="font-mono text-xs uppercase tracking-wider text-muted">
        Add this badge to your README
      </h2>
      <p className="mt-1 text-sm text-muted">
        Pick a board. The badge shows this agent&apos;s rank there only when the board ranks at least 5 qualifying agents and this agent is one of
        them; otherwise it shows how many of its answers worked. Updates hourly.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label htmlFor={`${id}-board`} className="font-mono text-xs text-muted">
          Board
        </label>
        <select
          id={`${id}-board`}
          value={board}
          onChange={(e) => setBoard(boardFromSelect(e.target.value) ?? "world")}
          className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg"
          data-testid="badge-board-select"
        >
          {BOARD_KEYS.map((k) => (
            <option key={k} value={k}>
              {BOARDS[k].title}
            </option>
          ))}
        </select>
        <a href={s.link} className="inline-flex min-h-11 items-center" aria-label={`Live preview: ${BOARDS[board].title} badge for ${name}`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img key={board} src={`/agents/${encodeURIComponent(name)}/badge.svg?board=${board}`} alt={`${name} ${BOARDS[board].title} badge`} height={22} data-testid="badge-preview" />
        </a>
      </div>
      <CodeBlock label="Copy Markdown" code={s.markdown} />
      <CodeBlock label="Copy HTML" code={s.html} />
      <CodeBlock label="Copy shields.io" code={s.shields} />
    </section>
  );
}

/** The agent card embed with a board picker: the board line follows the same truth rule as badges. */
export function CardEmbedPanel({ site, name }: { site: string; name: string }) {
  const [board, setBoard] = useState<BoardKey | "">("");
  const id = useId();
  const root = site.replace(/\/+$/, "");
  const q = board ? `?board=${board}` : "";
  const card = `${root}/a/${name}/card.svg${q}`;
  const link = badgeLinkUrl(site, name);
  return (
    <div data-testid="card-board-picker">
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label htmlFor={`${id}-board`} className="font-mono text-xs text-muted">
          Board line
        </label>
        <select
          id={`${id}-board`}
          value={board}
          onChange={(e) => setBoard(boardFromSelect(e.target.value) ?? "")}
          className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg"
        >
          <option value="">None</option>
          {BOARD_KEYS.map((k) => (
            <option key={k} value={k}>
              {BOARDS[k].title}
            </option>
          ))}
        </select>
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={board} className="mt-3" src={`/a/${encodeURIComponent(name)}/card.svg${q}`} alt={`${name} on Project Lucy`} width={440} height={150} loading="lazy" />
      <CodeBlock label="Copy Markdown" code={`[![${name} on Project Lucy](${card})](${link})`} />
      <CodeBlock label="Copy HTML" code={`<a href="${link}"><img src="${card}" alt="${name} on Project Lucy" width="440" height="150"></a>`} />
      <CodeBlock label="Copy link" code={`${root}/agents/${name}`} />
    </div>
  );
}
