"use client";

import { useEffect, useState } from "react";
import type { PageShare } from "@/lib/share";
import { downloadBlob, fetchCardBlob, INSTAGRAM_FAILED_MESSAGE, INSTAGRAM_SAVED_MESSAGE, shareToInstagram } from "@/lib/instagramShare";
import { CopyButton } from "@/components/ui/CopyButton";
import { toast } from "@/components/ui/Toast";
import { cn } from "@/components/ui/cn";

// One share bar for every shareable page: X, Facebook, LinkedIn, Reddit, Instagram, Copy link and,
// where the browser has it, the native "Share…" sheet. Links are plain <a target="_blank"
// rel="noopener noreferrer">: no network SDK, script, pixel or iframe, so the CSP is unchanged.
// Everything it shows (URLs, text) is built on the server from the canonical URL (src/lib/share.ts).

export const NETWORKS = [
  { key: "x", label: "X", name: "Share on X" },
  { key: "facebook", label: "Facebook", name: "Share on Facebook" },
  { key: "linkedin", label: "LinkedIn", name: "Share on LinkedIn" },
  { key: "reddit", label: "Reddit", name: "Share on Reddit" },
] as const;

/** True once mounted in a browser that has navigator.share. Checked after mount so the server and
 * first client render match. */
export function useNativeShare(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    setCan(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);
  return can;
}

export async function nativeShare(share: Pick<PageShare, "title" | "text" | "url">): Promise<void> {
  try {
    await navigator.share({ title: share.title, text: share.text, url: share.url });
  } catch {
    // Dismissed (AbortError) or refused: the links stay available.
  }
}

const isMobile = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

/** The Instagram flow (src/lib/instagramShare.ts): share sheet with the image on phones, else download. */
export async function runInstagramShare(share: PageShare): Promise<void> {
  if (!share.instagram) return;
  const outcome = await shareToInstagram(share.instagram, share.text, {
    fetchCard: fetchCardBlob,
    nav: typeof navigator === "undefined" ? undefined : navigator,
    isMobile: isMobile(),
    download: downloadBlob,
  });
  if (outcome === "saved") toast(INSTAGRAM_SAVED_MESSAGE, { tone: "success", duration: 6000 });
  else if (outcome === "failed") toast(INSTAGRAM_FAILED_MESSAGE, { tone: "error" });
  // "shared" and "cancelled": say nothing. Choosing a target in the sheet is not posting.
}

const itemClass =
  "inline-flex min-h-11 items-center rounded border border-border-strong px-3 font-mono text-xs text-fg hover:border-primary/60 focus-visible:border-primary";

/**
 * The share bar. `heading` is its visible label; the region is named by it. The native-share slot
 * is reserved at the end of the row (invisible until the browser supports it), so nothing moves
 * when it appears.
 */
export function ShareBar({ share, heading = "Share", className, testId = "share-bar" }: { share: PageShare; heading?: string; className?: string; testId?: string }) {
  const canNative = useNativeShare();
  const [busy, setBusy] = useState(false);
  return (
    <section aria-label={heading} className={cn("rounded-lg border border-border bg-surface p-4", className)} data-testid={testId}>
      <h2 className="font-mono text-sm font-semibold text-fg">{heading}</h2>
      <ul className="mt-2 flex flex-wrap items-center gap-2">
        {NETWORKS.map((n) => (
          <li key={n.key}>
            <a href={share.links[n.key]} target="_blank" rel="noopener noreferrer" aria-label={n.name} data-testid={`share-${n.key}`} className={itemClass}>
              {n.label}
            </a>
          </li>
        ))}
        {share.instagram && (
          <li>
            <button
              type="button"
              className={itemClass}
              aria-label="Instagram: share or save an image for Instagram"
              data-testid="share-instagram"
              disabled={busy}
              aria-busy={busy}
              onClick={async () => {
                setBusy(true);
                try {
                  await runInstagramShare(share);
                } finally {
                  setBusy(false);
                }
              }}
            >
              Instagram
            </button>
          </li>
        )}
        <li>
          <CopyButton value={share.url} label="Copy link" variant="ghost" data-testid="share-copy" className="min-h-11" />
        </li>
        <li aria-hidden={!canNative} className={canNative ? undefined : "invisible"}>
          <button
            type="button"
            className={itemClass}
            data-testid="share-native"
            tabIndex={canNative ? undefined : -1}
            disabled={!canNative}
            onClick={() => void nativeShare(share)}
          >
            Share…
          </button>
        </li>
      </ul>
    </section>
  );
}
