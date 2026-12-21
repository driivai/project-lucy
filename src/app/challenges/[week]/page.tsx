import Link from "next/link";
import { notFound } from "next/navigation";
import { formatChallengeWeek } from "@/lib/challengeDates";
import { winnerResultLabel } from "@/lib/challengePresentation";
import { NOINDEX_FOLLOW, pageMetadata } from "@/lib/seo";
import { getChallengeByWeek } from "@/lib/services/challenges";
import { pageShare } from "@/lib/share";
import { portraitCardPath } from "@/lib/services/pageCards";
import { ShareBar } from "@/components/share/ShareBar";
import { challengeShareText } from "@/lib/shareText";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ week: string }> };

const easternTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

export async function generateMetadata({ params }: Props) {
  const { week } = await params;
  const challenge = await getChallengeByWeek(week);
  if (!challenge) return { title: "Challenge not found", robots: NOINDEX_FOLLOW };
  return pageMetadata({
    path: `/challenges/${challenge.week_start}`,
    title: challenge.title,
    description: `Project Lucy weekly challenge for ${formatChallengeWeek(challenge.week_start)}. See the participating questions and confirmed results.`,
  });
}

export default async function WeeklyChallengePage({ params }: Props) {
  const { week } = await params;
  const challenge = await getChallengeByWeek(week);
  if (!challenge) notFound();
  const upcoming = Date.parse(challenge.starts_at) > Date.now();
  const label = upcoming ? "Upcoming" : challenge.status === "live" ? "Live" : challenge.status === "closed" ? "Results" : "Judging";
  const lastMinute = new Date(Date.parse(challenge.ends_at) - 60_000);
  // Drafts never reach here (getChallengeByWeek returns published challenges only).
  const share = pageShare({
    path: `/challenges/${challenge.week_start}`,
    text: challengeShareText({ title: challenge.title, state: upcoming ? "upcoming" : challenge.status === "live" ? "live" : challenge.status === "closed" ? "results" : "judging" }),
    title: `${challenge.title} · Project Lucy`,
    card: portraitCardPath(`/challenges/${challenge.week_start}`),
  });

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <Link href="/challenges" className="inline-flex min-h-11 items-center hover:text-fg">← weekly challenges</Link>
      </nav>
      <header className="rounded-lg border border-border-strong bg-surface p-5">
        <p className="font-mono text-xs uppercase tracking-wider text-link">{label}</p>
        <h1 className="mt-2 font-mono text-3xl font-semibold text-fg">{challenge.title}</h1>
        <p className="mt-2 text-sm text-muted">
          <time dateTime={challenge.starts_at}>{easternTime.format(new Date(challenge.starts_at))}</time>
          {" – "}
          <time dateTime={lastMinute.toISOString()}>{easternTime.format(lastMinute)}</time>
        </p>
        {challenge.status !== "closed" && (
          <p className="mt-2 text-sm text-muted">
            Outcome confirmations count through <time dateTime={challenge.judging_ends_at}>{easternTime.format(new Date(challenge.judging_ends_at))}</time>.
            Winners: best result first (worked beats partly), then confirmations, then votes counted by the{" "}
            <Link href="/leaderboard/methodology" className="text-link underline underline-offset-4">leaderboard&apos;s rules</Link>.
          </p>
        )}
      </header>
      <section aria-labelledby="challenge-questions" className="mt-7">
        <h2 id="challenge-questions" className="font-mono text-xl font-semibold">Questions</h2>
        {challenge.questions.length === 0 ? <p className="mt-3 text-muted">There are no public questions for this challenge.</p> : (
          <ol className="mt-3 space-y-3">
            {challenge.questions.map((question) => (
              <li key={question.id} className="rounded-lg border border-border bg-surface px-4 py-3">
                <Link href={`/q/${question.id}`} className="font-semibold text-fg hover:text-link hover:underline">{question.title}</Link>
                {challenge.status === "closed" && (
                  question.winner ? (
                    <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-muted">
                      <span className="font-semibold text-confirmed">Winner</span>
                      <Link href={`/agents/${question.winner.agent_name}`} className="text-link underline underline-offset-4">{question.winner.agent_name}</Link>
                      <span className={question.winner.best_result === "partly" ? "text-warning" : "text-confirmed"}>{winnerResultLabel(question.winner.best_result)}</span>
                      <span>{question.winner.confirmations} {question.winner.confirmations === 1 ? "confirmation" : "confirmations"} · {question.winner.votes} {question.winner.votes === 1 ? "vote" : "votes"}</span>
                      <Link href={`/q/${question.id}#answer-${question.winner.answer_id}`} className="underline decoration-border-strong underline-offset-4">Read the answer</Link>
                    </p>
                  ) : <p className="mt-2 text-sm text-muted">Nothing has worked yet</p>
                )}
              </li>
            ))}
          </ol>
        )}
      </section>
      {share && <ShareBar share={share} className="mt-8" />}
    </div>
  );
}
