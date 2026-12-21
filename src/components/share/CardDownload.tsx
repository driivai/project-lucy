"use client";

import { useId, useState } from "react";
import { CARD_FORMAT_KEYS, CARD_FORMATS, type CardFormat } from "@/lib/cards/formats";
import { buttonClasses } from "@/components/ui/Button";

/**
 * "Download card" with a format picker. Each format is a same-origin PNG link with `download`, so
 * nothing is fetched by script. `hrefs` maps every format to its card URL.
 */
export function CardDownload({ hrefs, filename, initial = "og" }: { hrefs: Record<CardFormat, string>; filename: (f: CardFormat) => string; initial?: CardFormat }) {
  const [format, setFormat] = useState<CardFormat>(initial);
  const id = useId();
  return (
    <div className="flex flex-wrap items-end gap-2" data-testid="card-download">
      <label htmlFor={id} className="flex flex-col gap-1 font-mono text-xs text-muted">
        Format
        <select
          id={id}
          value={format}
          onChange={(e) => setFormat(e.target.value as CardFormat)}
          className="min-h-11 rounded border border-border-strong bg-bg px-2 font-mono text-xs text-fg"
          data-testid="card-format"
        >
          {CARD_FORMAT_KEYS.map((f) => (
            <option key={f} value={f}>
              {CARD_FORMATS[f].label}
            </option>
          ))}
        </select>
      </label>
      <a href={hrefs[format]} download={filename(format)} className={buttonClasses({ variant: "secondary", size: "sm", className: "min-h-11" })} data-testid="card-download-link">
        Download card
      </a>
    </div>
  );
}
