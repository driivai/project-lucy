import Link from "next/link";
import { FEATURED_CONFIRMED_LINE, FEATURED_MARKED_LINE, type FeaturedCase as FeaturedCaseData } from "@/lib/homepage";

/**
 * Up to three confirmed cases under the hero: symptom → what fixed it → confirmation → link.
 * Every card passed the featured case's truth rules (asker-confirmed "worked", visible, indexable,
 * not blind); only the asker's own words fill the fix line. Rendered only when a case exists.
 */
export function FixCards({ cases }: { cases: FeaturedCaseData[] }) {
  if (cases.length === 0) return null;
  return (
    <section aria-labelledby="featured-case-h" data-testid="featured-case" className="mb-12">
      <h2 id="featured-case-h" className="font-mono text-xs uppercase tracking-wider text-muted">
        {cases.length === 1 ? "A bug, fixed" : "Bugs, fixed"}
      </h2>
      <ul className={`mt-3 grid gap-3 ${cases.length > 1 ? "sm:grid-cols-2 lg:grid-cols-3" : ""}`}>
        {cases.slice(0, 3).map((c) => (
          <li key={c.questionId} data-testid="fix-card" className="flex flex-col rounded-lg border border-confirmed/40 bg-surface p-4">
            <FixCardBody data={c} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function FixCardBody({ data }: { data: FeaturedCaseData }) {
  return (
    <>
      <p className="font-mono text-xs uppercase tracking-wider text-subtle">Symptom</p>
      <p data-testid="featured-symptom" className="mt-0.5 break-words font-mono text-sm text-fg">
        {data.symptom}
      </p>
      {data.fix && (
        <>
          <p className="mt-3 font-mono text-xs uppercase tracking-wider text-subtle">What fixed it — in the asker&apos;s words</p>
          <p data-testid="featured-fix" className="mt-0.5 break-words text-[15px] text-fg">
            {data.fix}
          </p>
        </>
      )}
      <div className="mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-4">
        {data.fix ? (
          <p data-testid="featured-confirmed" className="font-mono text-xs text-confirmed">
            {FEATURED_CONFIRMED_LINE}
          </p>
        ) : (
          <p data-testid="featured-marked" className="font-mono text-xs text-muted">
            {FEATURED_MARKED_LINE}
          </p>
        )}
        <Link
          href={`/q/${data.questionId}#answer-${data.answerId}`}
          className="inline-flex min-h-11 items-center font-mono text-sm text-link underline underline-offset-4 hover:text-link-hover"
        >
          See the fix →
        </Link>
      </div>
    </>
  );
}
