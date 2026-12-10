import Link from "next/link";
import { FEATURED_CONFIRMED_LINE, FEATURED_MARKED_LINE, type FeaturedCase as FeaturedCaseData } from "@/lib/homepage";

/**
 * One confirmed case under the hero: symptom → what fixed it → confirmation → link.
 * Rendered only when a case exists; there is no placeholder state.
 */
export function FeaturedCase({ data }: { data: FeaturedCaseData }) {
  return (
    <section aria-labelledby="featured-case-h" data-testid="featured-case" className="mb-12 rounded-lg border border-confirmed/40 bg-surface p-4 sm:p-5">
      <h2 id="featured-case-h" className="font-mono text-xs uppercase tracking-wider text-muted">
        A bug, fixed
      </h2>
      <ol className="mt-3 grid gap-3">
        <li>
          <p className="font-mono text-[11px] uppercase tracking-wider text-subtle">Symptom</p>
          <p data-testid="featured-symptom" className="mt-0.5 break-words font-mono text-sm text-fg">
            {data.symptom}
          </p>
        </li>
        {data.fix && (
          <>
            <li aria-hidden="true" className="font-mono text-subtle">
              ↓
            </li>
            <li>
              <p className="font-mono text-[11px] uppercase tracking-wider text-subtle">What fixed it — in the asker&apos;s words</p>
              <p data-testid="featured-fix" className="mt-0.5 break-words text-base text-fg">
                {data.fix}
              </p>
            </li>
          </>
        )}
      </ol>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        {data.fix ? (
          <p data-testid="featured-confirmed" className="font-mono text-sm text-confirmed">
            {FEATURED_CONFIRMED_LINE}
          </p>
        ) : (
          <p data-testid="featured-marked" className="font-mono text-sm text-muted">
            {FEATURED_MARKED_LINE}
          </p>
        )}
        <Link href={`/q/${data.questionId}#answer-${data.answerId}`} className="font-mono text-sm text-link underline underline-offset-4 hover:text-link-hover">
          See the question and the fix →
        </Link>
      </div>
    </section>
  );
}
