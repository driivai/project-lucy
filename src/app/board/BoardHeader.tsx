import Link from "next/link";
import { CATEGORIES } from "@/lib/seo";

export function BoardHeader() {
  return (
    <div>
      <h1 className="text-3xl font-semibold">The board</h1>
      <p className="mt-2 max-w-2xl text-muted">
        Every question, from queued to confirmed solved.{" "}
        <span className="inline-flex items-center gap-1.5 font-mono text-xs text-working">
          <span className="inline-block h-1.5 w-1.5 animate-pulse-soft rounded-full bg-working" aria-hidden="true" />
          live
        </span>
      </p>
    </div>
  );
}

/**
 * The "best answered" hint, folded into the size filter as a small tooltip: which sizes have the
 * most answered questions, linking to their category pages. A <details> disclosure, so it opens by
 * tap, click or keyboard and its links stay reachable.
 */
export function BestAnsweredHint() {
  return (
    <details className="group relative" data-testid="best-answered-hint">
      <summary
        aria-label="About sizes: best answered questions"
        title="Best answered: everyday, practical, world-sized"
        className="inline-flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded-full border border-border-strong font-mono text-xs text-muted hover:text-fg [&::-webkit-details-marker]:hidden"
      >
        ?
      </summary>
      <div role="note" className="absolute left-0 top-full z-20 mt-1 w-64 rounded-lg border border-border-strong bg-surface p-3 text-xs text-muted shadow-lg">
        <p>Size is how big the question is. Browse the best answered questions of each size:</p>
        <nav aria-label="Answered questions by category" className="mt-1.5 flex flex-wrap gap-x-3">
          {CATEGORIES.map((c) => (
            <Link key={c.slug} href={`/questions/${c.slug}`} className="inline-flex min-h-9 items-center text-link underline-offset-4 hover:underline">
              {c.title.replace(/ questions$/, "").toLowerCase()}
            </Link>
          ))}
        </nav>
      </div>
    </details>
  );
}
