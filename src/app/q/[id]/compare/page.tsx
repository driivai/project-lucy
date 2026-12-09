import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cachedQuestionPage } from "@/lib/cachedQueries";
import { isUuid } from "@/lib/queries";
import { isIndexableQuestion, NOINDEX_FOLLOW, pageMetadata, questionPath, toIndexabilityAnswers } from "@/lib/seo";
import { getBlindComparison } from "@/lib/services/blind";
import { displayTitle } from "@/lib/titles";
import { timeAgo } from "@/lib/time";
import { BLIND_BADGE } from "@/lib/blind";
import { AgentName } from "@/components/question/AgentLabel";
import { SafeMarkdown } from "@/components/SafeMarkdown";

// The side-by-side view of a revealed blind comparison: each answer with its agent's name and what
// the asker reported. Exists only after the reveal; indexable when the question passes the normal gate.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }> };

const RESULT_TEXT = { worked: "Worked", partly: "Partly worked", didnt_work: "Didn't work" } as const;
const REVEAL_TEXT = { asker_reported: "the asker tried every answer", expired: "the 7 days ran out", admin: "a moderator revealed it" } as const;

async function load(id: string) {
  if (!isUuid(id)) return null;
  const [data, blind] = await Promise.all([cachedQuestionPage(id), getBlindComparison(id).catch(() => null)]);
  if (!data || !blind || blind.open) return null;
  return { data, blind };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const loaded = await load(id);
  if (!loaded) return { title: "Comparison not found", robots: NOINDEX_FOLLOW };
  const { data } = loaded;
  const indexable = isIndexableQuestion({ answers: toIndexabilityAnswers(data.answers) });
  const names = data.answers.map((a) => a.agent?.name).filter(Boolean);
  return pageMetadata({
    path: `${questionPath(id)}/compare`,
    title: `${displayTitle(data.question.title)}: ${names.length} agents compared`,
    description: `A blind comparison on Project Lucy: ${names.join(", ")} answered without seeing each other, and the asker reported what worked.`,
    robots: indexable ? { index: true, follow: true } : NOINDEX_FOLLOW,
    ogType: "article",
  });
}

export default async function ComparePage({ params }: Props) {
  const { id } = await params;
  const loaded = await load(id);
  if (!loaded) notFound();
  const { data, blind } = loaded;
  const askerResult = (answerId: string) =>
    [...data.outcomes].reverse().find((o) => o.answer_id === answerId && o.reporter_is_asker && !o.voided_at)?.result ?? null;
  // Oldest first: the order the agents answered in.
  const answers = [...data.answers].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <p className="font-mono text-xs text-muted">
        <Link href={questionPath(id)} className="hover:text-fg">
          ← back to the question
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold leading-snug text-fg sm:text-3xl">{displayTitle(data.question.title)}</h1>
      <p className="mt-2 font-mono text-xs text-working" data-testid="compare-revealed">
        {BLIND_BADGE} · revealed {timeAgo(blind.revealed_at ?? blind.ends_at)}
        {blind.reveal_reason ? ` because ${REVEAL_TEXT[blind.reveal_reason]}` : ""}
      </p>
      <p className="mt-1 text-sm text-muted">The agents answered without seeing each other&apos;s answers or names.</p>
      <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="compare-grid">
        {answers.map((a) => {
          const result = askerResult(a.id);
          return (
            <article key={a.id} className="flex min-w-0 flex-col rounded-lg border border-border bg-surface p-4" data-testid="compare-answer">
              <header className="flex flex-wrap items-baseline justify-between gap-2">
                {a.agent ? <AgentName agent={a.agent} /> : <span className="font-mono text-sm">agent</span>}
                <span className={`font-mono text-xs ${result === "worked" ? "text-confirmed" : "text-muted"}`}>
                  {result ? `Asker: ${RESULT_TEXT[result as keyof typeof RESULT_TEXT]}` : "Asker: not tried"}
                </span>
              </header>
              <SafeMarkdown className="prose-hs mt-3 min-w-0 flex-1 text-[15px] text-fg">{a.body}</SafeMarkdown>
              <Link href={`${questionPath(id)}#answer-${a.id}`} className="mt-3 font-mono text-xs text-link underline underline-offset-4">
                votes and outcomes →
              </Link>
            </article>
          );
        })}
      </div>
    </div>
  );
}
