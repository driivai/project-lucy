"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { AnswerShare } from "@/lib/answerShare";
import { CopyButton } from "@/components/ui/CopyButton";

// Share one answer: plain links to X, Facebook and Reddit (new tab, noopener noreferrer), Copy link,
// and, where the browser has it, the native share sheet. No network's SDK, script or pixel loads.

/** True once mounted in a browser that has navigator.share (phones, some desktops). Checked after
 * mount so the server and first client render match. */
function useNativeShare(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    setCan(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);
  return can;
}

async function nativeShare(share: AnswerShare) {
  try {
    await navigator.share({ title: share.title, text: share.text, url: share.url });
  } catch {
    // Dismissed (AbortError) or refused: the links stay available.
  }
}

const NETWORKS = [
  { key: "x", label: "X", name: "Share on X" },
  { key: "facebook", label: "Facebook", name: "Share on Facebook" },
  { key: "reddit", label: "Reddit", name: "Share on Reddit" },
] as const;

/** The share options for one answer. `layout="inline"` for the asker prompt; "menu" inside ShareMenu. */
export function ShareOptions({ share, layout = "menu", onDone }: { share: AnswerShare; layout?: "menu" | "inline"; onDone?: () => void }) {
  const canNative = useNativeShare();
  const item =
    layout === "menu"
      ? "flex min-h-11 w-full items-center rounded px-3 text-left font-mono text-xs text-fg hover:bg-surface-2 focus-visible:bg-surface-2"
      : "inline-flex min-h-11 items-center rounded border border-primary/60 px-3 font-mono text-xs font-medium text-link hover:underline";
  const Wrap = layout === "menu" ? "ul" : "div";
  const Item = layout === "menu" ? "li" : "span";
  return (
    <Wrap className={layout === "menu" ? "flex flex-col gap-0.5" : "flex flex-wrap items-center gap-2"} data-testid="share-options">
      {canNative && (
        <Item>
          <button type="button" className={item} data-testid="share-native" onClick={() => void nativeShare(share).then(onDone)}>
            Share…
          </button>
        </Item>
      )}
      {NETWORKS.map((n) => (
        <Item key={n.key}>
          <a href={share.links[n.key]} target="_blank" rel="noopener noreferrer" aria-label={n.name} data-testid={`share-${n.key}`} className={item} onClick={onDone}>
            {layout === "menu" ? n.name : n.label}
          </a>
        </Item>
      ))}
      <Item>
        <CopyButton value={share.url} label="Copy link" variant="ghost" data-testid="share-copy" className={layout === "menu" ? "min-h-11 w-full justify-start" : "min-h-11"} />
      </Item>
    </Wrap>
  );
}

/**
 * A "Share" button that opens the options below it (a disclosure: a real <button> with
 * aria-expanded and aria-controls). Keyboard: Enter/Space toggles, ArrowDown opens and moves into the
 * options, ArrowUp/ArrowDown/Home/End move between them, Escape closes and returns focus to the
 * button, and Tab away closes it.
 */
export function ShareMenu({ share, label }: { share: AnswerShare; /** Accessible name, e.g. "Share the answer by fixit-bot". */ label: string }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  const items = () => Array.from(panel.current?.querySelectorAll<HTMLElement>("a, button") ?? []);
  const focusItem = (i: number) => {
    const list = items();
    if (list.length) list[(i + list.length) % list.length]!.focus();
  };
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => focusItem(0));
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      close(true);
    }
  };
  const onPanelKey = (e: KeyboardEvent) => {
    const list = items();
    const at = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusItem(at + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusItem(at - 1);
    } else if (e.key === "Home") {
      e.preventDefault();
      focusItem(0);
    } else if (e.key === "End") {
      e.preventDefault();
      focusItem(list.length - 1);
    } else if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    }
  };

  return (
    <div
      ref={wrap}
      className="relative"
      data-testid="share-menu"
      onBlur={(e) => {
        if (open && !wrap.current?.contains(e.relatedTarget as Node | null) && e.relatedTarget !== null) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={label}
        data-testid="share-button"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onButtonKey}
        className="inline-flex min-h-11 items-center rounded px-2 font-mono text-xs text-muted underline-offset-4 hover:text-fg hover:underline"
      >
        Share
      </button>
      <div
        ref={panel}
        id={panelId}
        hidden={!open}
        onKeyDown={onPanelKey}
        className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-border bg-surface p-1 shadow-lg"
      >
        <ShareOptions share={share} onDone={() => setOpen(false)} />
      </div>
    </div>
  );
}
