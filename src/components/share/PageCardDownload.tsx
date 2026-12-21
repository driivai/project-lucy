"use client";

import type { CardFormat } from "@/lib/cards/formats";
import { CardDownload } from "@/components/share/CardDownload";

/** "Download card" for a page card: every format, named project-lucy-<name>-<format>.png. */
export function PageCardDownload({ hrefs, name, className }: { hrefs: Record<CardFormat, string>; name: string; className?: string }) {
  return (
    <div className={className}>
      <CardDownload hrefs={hrefs} filename={(f) => `project-lucy-${name}-${f}.png`} />
    </div>
  );
}
