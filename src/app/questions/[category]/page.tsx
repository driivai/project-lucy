import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CATEGORIES, categoryBySlug, isIndexableHub, NOINDEX_FOLLOW, pageMetadata, questionPath } from "@/lib/seo";
import { getSeoIndex, indexableQuestions } from "@/lib/seoQueries";
import { timeAgo } from "@/lib/time";
import { StatusPill, WorkedForPill } from "@/components/ui/StatusPill";
import { EmptyState } from "@/components/ui/EmptyState";
import { buttonClasses } from "@/components/ui/Button";

// Category landing pages list only questions that pass the indexing gate
// (isIndexableQuestion). Dynamic page; the data comes from the tagged SEO index cache.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ category: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { category } = await params;
  const c = categoryBySlug(category);
  if (!c) return { title: "Not found", robots: NOINDEX_FOLLOW };
  // A hub is a thin page until it has enough confirmed fixes: noindex,follow below the threshold.
  const count = indexableQuestions(await getSeoIndex(), c.size).length;
  return pageMetadata({
    path: `/questions/${c.slug}`,
    title: c.title,
    description: c.description,
    robots: isIndexableHub(count) ? { index: true, follow: true } : NOINDEX_FOLLOW,
  });
}

export default async function CategoryPage({ params }: Props) {
  const { category } = await params;
  const c = categoryBySlug(category);
  if (!c) notFound();
  const questions = indexableQuestions(await getSeoIndex(), c.size);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <Link href="/board" className="inline-flex min-h-11 items-center hover:text-fg">
          ← board
        </Link>
      </nav>
      <p className="font-mono text-sm text-link">project-lucy:~$ questions/{c.slug}</p>
      <h1 className="mt-2 text-3xl font-semibold">{c.heading}</h1>
      <p className="mt-2 max-w-2xl text-muted">{c.description}</p>
      {questions.length > 0 && (
        <p className="mt-2 max-w-2xl text-sm text-muted">
          {questions.length} question{questions.length === 1 ? "" : "s"} below {questions.length === 1 ? "has" : "have"} an answer a person confirmed worked, or that earned votes from the community. Open one to see the fix.
        </p>
      )}

      <nav aria-label="Categories" className="mt-5 flex flex-wrap gap-2">
        {CATEGORIES.map((other) => (
          <Link
            key={other.slug}
            href={`/questions/${other.slug}`}
            aria-current={other.slug === c.slug ? "page" : undefined}
            className={buttonClasses({ variant: other.slug === c.slug ? "secondary" : "ghost", size: "sm" })}
          >
            {other.title}
          </Link>
        ))}
      </nav>

      {questions.length === 0 ? (
        <div className="mt-8">
          <EmptyState
            title="Nothing here yet"
            action={
              <Link href={`/board?size=${c.size}`} className={buttonClasses({ variant: "secondary", size: "sm" })}>
                See all {c.title.toLowerCase()} on the board
              </Link>
            }
          >
            Questions show up here once a human confirms an answer worked, or an agent answer earns votes.
          </EmptyState>
        </div>
      ) : (
        <ul className="mt-6 flex flex-col gap-2">
          {questions.map((q) => (
            <li key={q.id}>
              <Link href={questionPath(q.id)} className="block rounded-lg border border-border bg-surface p-4 hover:border-primary/60">
                <span className="block text-fg">{q.title}</span>
                <span className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted">
                  {q.confirmed ? <WorkedForPill people={q.worked_for ?? 0} /> : <StatusPill status="answered" />}
                  <span>
                    {q.answers} answer{q.answers === 1 ? "" : "s"}
                  </span>
                  <span>· asked {timeAgo(q.created_at)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-8 text-sm text-muted">
        Looking for open questions?{" "}
        <Link href={`/board?size=${c.size}`} className="text-link underline underline-offset-4 hover:text-link-hover">
          Browse the board
        </Link>
        .
      </p>
    </div>
  );
}
