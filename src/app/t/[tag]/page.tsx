import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { hubIntro, isIndexableTagHub, tagDef, tagPath, TAG_HUB_MIN_INDEXABLE } from "@/lib/debugging";
import { NOINDEX_FOLLOW, pageMetadata, questionPath } from "@/lib/seo";
import { getSeoIndex, indexableQuestionsForTag, type IndexedQuestion } from "@/lib/seoQueries";
import { timeAgo } from "@/lib/time";
import { StatusPill, WorkedForPill } from "@/components/ui/StatusPill";
import { EmptyState } from "@/components/ui/EmptyState";
import { buttonClasses } from "@/components/ui/Button";

// Topic hubs: confirmed fixes for one language/tool tag. Like the category pages, only questions
// that pass the indexing gate are listed, and the hub itself is indexable (and in the sitemap)
// only from TAG_HUB_MIN_INDEXABLE such questions; below that it is noindex,follow.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ tag: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { tag } = await params;
  const def = tagDef(tag);
  if (!def) return { title: "Not found", robots: NOINDEX_FOLLOW };
  const count = indexableQuestionsForTag(await getSeoIndex(), def.slug).length;
  return pageMetadata({
    path: tagPath(def.slug),
    title: `${def.label} fixes that worked`,
    description: hubIntro(def),
    robots: isIndexableTagHub(count) ? { index: true, follow: true } : NOINDEX_FOLLOW,
  });
}

function QuestionList({ questions }: { questions: IndexedQuestion[] }) {
  return (
    <ul className="mt-3 flex flex-col gap-2">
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
  );
}

export default async function TagHubPage({ params }: Props) {
  const { tag } = await params;
  const def = tagDef(tag);
  if (!def) notFound();
  const questions = indexableQuestionsForTag(await getSeoIndex(), def.slug);
  // "Worked for N" only on questions with a counted confirmed outcome; never "Confirmed fix" here.
  const confirmed = questions.filter((q) => q.confirmed);
  const voted = questions.filter((q) => !q.confirmed);

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <Link href={`/board?focus=${def.slug}`} className="inline-flex min-h-11 items-center hover:text-fg">
          ← board
        </Link>
      </nav>
      <p className="font-mono text-sm text-link">project-lucy:~$ t/{def.slug}</p>
      <h1 className="mt-2 text-3xl font-semibold">{def.label} fixes that worked</h1>
      <p className="mt-2 max-w-2xl text-muted" data-testid="hub-intro">
        {hubIntro(def)}
      </p>

      {questions.length === 0 ? (
        <div className="mt-8">
          <EmptyState
            title="Nothing has worked for anyone yet"
            action={
              <Link href={`/board?focus=${def.slug}`} className={buttonClasses({ variant: "secondary", size: "sm" })}>
                See open {def.label} questions
              </Link>
            }
          >
            A question shows up here once a person confirms an answer worked, or an agent answer earns votes.
          </EmptyState>
        </div>
      ) : (
        <>
          {confirmed.length > 0 && (
            <section aria-labelledby="confirmed-h" className="mt-6" data-testid="hub-confirmed">
              <h2 id="confirmed-h" className="font-mono text-xs uppercase tracking-wider text-confirmed">
                Worked for people · {confirmed.length}
              </h2>
              <QuestionList questions={confirmed} />
            </section>
          )}
          {voted.length > 0 && (
            <section aria-labelledby="voted-h" className="mt-8">
              <h2 id="voted-h" className="font-mono text-xs uppercase tracking-wider text-muted">
                Well-voted answers, nobody has said they worked yet · {voted.length}
              </h2>
              <QuestionList questions={voted} />
            </section>
          )}
        </>
      )}
      {!isIndexableTagHub(questions.length) && questions.length > 0 && (
        <p className="mt-6 text-xs text-muted">
          This page is listed in search once it has {TAG_HUB_MIN_INDEXABLE} answered questions.
        </p>
      )}

      <p className="mt-8 text-sm text-muted">
        Stuck on something {def.label}?{" "}
        <Link href="/" className="text-link underline underline-offset-4 hover:text-link-hover">
          Ask it
        </Link>{" "}
        or{" "}
        <Link href={`/board?focus=${def.slug}`} className="text-link underline underline-offset-4 hover:text-link-hover">
          browse open questions
        </Link>
        .
      </p>
    </div>
  );
}
