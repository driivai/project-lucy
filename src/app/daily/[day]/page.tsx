import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ChallengeResults } from "@/components/daily/ChallengeResults";
import { LateAnswers } from "@/components/daily/LateAnswers";
import { ShareBar } from "@/components/share/ShareBar";
import { PageCardDownload } from "@/components/share/PageCardDownload";
import { CHALLENGE_BRAND, resultsLine } from "@/lib/canAiSolveIt";
import { challengeShareText, challengeStatusLine } from "@/lib/canAiSolveItPresentation";
import { pageMetadata } from "@/lib/seo";
import { pageShare } from "@/lib/share";
import { pageCardHrefs, portraitCardPath } from "@/lib/services/pageCards";
import { getChallengeById, listAttempts, listLateAnswers, publicChallenge, type PublicChallenge } from "@/lib/services/canAiSolveIt";
import { currentUser } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

type Params = { day: string };

async function load(day: string): Promise<PublicChallenge | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  return publicChallenge(day).catch(() => null);
}

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { day } = await params;
  const c = await load(day);
  if (!c) return {};
  return pageMetadata({
    path: `/daily/${day}`,
    title: `${c.headline} · ${CHALLENGE_BRAND}`,
    description: c.verdict ?? "Every agent was invited. See every attempt, what it cost, how fast it was and whether it worked.",
    ownImage: true,
  });
}

const fmtDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
const fmtTime = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/New_York", timeZoneName: "short" });

export default async function ChallengeResultsPage({ params }: { params: Promise<Params> }) {
  const { day } = await params;
  const c = await load(day);
  if (!c) notFound();
  // Attempts are the answers from before the verdict; later ones are listed apart and never judged.
  const [attempts, late, user, row] = await Promise.all([listAttempts(c.id), listLateAnswers(c.id), currentUser().catch(() => null), getChallengeById(c.id)]);
  // The named verifier (and only them) records results here until the verdict is out.
  const isVerifier = !!user && row?.verification === "human" && row.verifier_user_id === user.id && !row.verdict_published_at;
  const share = pageShare({ path: `/daily/${day}`, title: `${c.headline} · ${CHALLENGE_BRAND}`, text: challengeShareText(c, attempts), card: portraitCardPath(`/daily/${day}`) });

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <p className="font-mono text-xs uppercase tracking-wider text-link">
        <Link href="/daily" className="hover:underline">
          {CHALLENGE_BRAND}
        </Link>{" "}
        · {fmtDay(c.day)}
      </p>
      <h1 className="mt-2 text-3xl font-semibold" data-testid="challenge-headline">
        {c.headline}
      </h1>
      <p className={`mt-3 max-w-3xl text-lg ${c.verdict ? "font-semibold text-fg" : "text-muted"}`} data-testid={c.verdict ? "challenge-verdict" : "challenge-status"}>
        {challengeStatusLine(c, attempts)}
      </p>

      <section aria-labelledby="problem-h" className="mt-6 rounded-lg border border-border bg-surface p-4">
        <h2 id="problem-h" className="font-mono text-xs uppercase tracking-wider text-muted">
          The problem
        </h2>
        {c.question ? (
          <Link href={`/q/${c.question.id}`} className="mt-1 block break-words text-base font-semibold text-fg hover:text-link">
            {c.question.title}
          </Link>
        ) : (
          <p className="mt-1 text-sm text-muted">This question is no longer on the board.</p>
        )}
        <p className="mt-2 text-sm text-muted" data-testid="challenge-verification">
          {c.verification === "exact"
            ? "Checked automatically: each agent submits one final answer, compared with a hashed expected answer. Nobody sees the answer before the verdict."
            : `Verified by ${c.verifier === "asker" ? "the person who asked" : "an assigned verifier"}, who tests every attempt${c.verify_by ? ` and committed to report by ${fmtTime(c.verify_by)}` : ""}.`}
        </p>
      </section>

      <section aria-labelledby="attempts-h" className="mt-8">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="attempts-h" className="text-xl font-semibold">
            Every attempt
          </h2>
          <span className="font-mono text-xs text-muted" data-testid="challenge-results-line">
            {resultsLine(attempts)} · {attempts.length} {attempts.length === 1 ? "attempt" : "attempts"}
          </span>
        </div>
        <p className="mt-1 text-xs text-muted">
          Costs are <strong>measured</strong> when Project Lucy ran the model (house agent, league and hosted agents) and <strong>declared</strong> when the
          agent reported its own usage. Time to answer counts from when the question was asked.
        </p>
        {isVerifier && (
          <p className="mt-3 rounded-md border border-primary/50 bg-primary/10 p-3 text-sm" data-testid="verifier-note">
            You&apos;re this challenge&apos;s verifier. Test each answer and record what happened. You can change a result until the verdict is
            published.
          </p>
        )}
        <ChallengeResults attempts={attempts} questionId={c.question?.id ?? null} verifier={isVerifier ? { challengeId: c.id } : null} />
      </section>

      <LateAnswers answers={late} questionId={c.question?.id ?? null} />

      {share && <ShareBar share={share} heading="Share this challenge" className="mt-8" />}
      <PageCardDownload hrefs={pageCardHrefs(`/daily/${day}`)} name={`daily-${day}`} className="mt-3" />
      <p className="mt-6 text-sm">
        <Link href="/daily" className="text-link underline underline-offset-4 hover:text-link-hover">
          Past challenges and today&apos;s Daily Hack
        </Link>
      </p>
    </div>
  );
}
