"use client";

import type { PageShare } from "@/lib/share";
import { ShareOptions } from "@/components/question/ShareMenu";

// A row of share actions for a whole page: the native share sheet where available, X, Facebook
// and Reddit links, Copy link, and the page's share cards in every format (opened in a new tab,
// ready to save). Plain links only: no network's SDK, script or pixel loads.
export function ShareBar({ share, label = "Share" }: { share: PageShare; label?: string }) {
  return (
    <section aria-label={label} data-testid="share-bar" className="mt-6 rounded-lg border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="font-mono text-xs uppercase tracking-wider text-muted">{label}</span>
        <ShareOptions share={share} layout="inline" />
      </div>
      {share.cards.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-mono text-xs text-muted">Cards:</span>
          {share.cards.map((c) => (
            <a
              key={c.format}
              href={c.url}
              target="_blank"
              rel="noopener noreferrer"
              data-testid={`share-card-${c.format}`}
              className="inline-flex min-h-11 items-center font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover"
            >
              {c.label}
            </a>
          ))}
        </div>
      )}
    </section>
  );
}
