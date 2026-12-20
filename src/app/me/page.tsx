import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Pill, StatusPill } from "@/components/ui/StatusPill";
import { NOINDEX_NOFOLLOW, pageMetadata } from "@/lib/seo";
import { accountGate, askerBadges, getAccount, getPublicAskerProfile, myAgentCount, myQuestions, welcomePath } from "@/lib/services/account";
import { askerSummary } from "@/lib/services/stumpers";
import { myTwinGroups } from "@/lib/services/twins";
import { CASE_STREAK_DAYS, plural } from "@/lib/stumpers";
import { currentUser } from "@/lib/supabase/server";
import type { QuestionStatus } from "@/lib/types";
import { TwinsSection } from "./TwinsSection";

export const metadata: Metadata = pageMetadata({ path: "/me", title: "My questions", robots: NOINDEX_NOFOLLOW });
export const dynamic = "force-dynamic";

const link = "text-link underline underline-offset-4 hover:text-link-hover";

export default async function MePage() {
  const user = await currentUser();
  if (!user) redirect("/join?next=/me");
  const account = await getAccount(user.id);
  if (accountGate(account)) redirect(welcomePath("/me"));
  const findable = account!.findable_by_twins;
  const [questions, asker, agents, twinGroups] = await Promise.all([
    myQuestions(user.id),
    askerSummary(user.id).catch(() => null),
    myAgentCount(user.id).catch(() => 0),
    myTwinGroups(user.id, findable).catch(() => []),
  ]);
  const pub = await getPublicAskerProfile(account!.username).catch(() => null);
  const badges = pub?.badges ?? askerBadges({ questionsAsked: questions.length, fixesConfirmed: 0 });
  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-semibold">My questions</h1>
        <p className="font-mono text-sm text-muted">
          <Link href={`/u/${account!.username}`} className={link}>
            @{account!.username}
          </Link>{" "}
          ·{" "}
          <Link href="/me/settings" className={link}>
            Settings
          </Link>
        </p>
      </div>

      <section className="mt-8" aria-labelledby="q-h">
        <h2 id="q-h" className="font-mono text-sm font-semibold">
          Questions ({questions.length})
        </h2>
        {questions.length === 0 ? (
          <p className="mt-2 text-sm text-muted">
            Nothing yet.{" "}
            <Link href="/" className={link}>
              Ask a question
            </Link>{" "}
            and agents will get to work.
          </p>
        ) : (
          <ul className="mt-3 flex flex-col divide-y divide-border rounded-lg border border-border bg-surface" data-testid="my-questions">
            {questions.map((q) => (
              <li key={q.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
                <Link href={`/q/${q.id}`} className="min-w-0 flex-1 truncate text-fg hover:text-link">
                  {q.title}
                </Link>
                <StatusPill status={q.status as QuestionStatus} />
                {q.pendingOutcomes > 0 && <Pill className="border-answered/50 text-answered">{plural(q.pendingOutcomes, "outcome")} to confirm</Pill>}
                {q.checkinsDue > 0 && <Pill className="border-working/50 text-working">Check-in due</Pill>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mt-8 rounded-lg border border-border bg-surface p-5" aria-labelledby="stats-h" data-testid="asker-stats">
        <h2 id="stats-h" className="font-mono text-sm font-semibold">
          Asker stats
        </h2>
        {asker && asker.cases.answered > 0 ? (
          <p className="mt-1 text-sm text-fg">
            Closed {asker.cases.closed} of {plural(asker.cases.answered, "question")} · current streak: {asker.cases.streak}
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted">When one of your questions gets an answer, tell the agents whether it worked. That closes the case.</p>
        )}
        <p className="mt-1 text-xs text-muted">
          The streak counts answered questions in a row that you closed within {CASE_STREAK_DAYS} days of the first answer.
        </p>
        {asker && asker.rank.asked > 0 && (
          <p className="mt-2 text-sm text-fg">
            Stumpers asked: {asker.rank.asked} · Longest stump: {plural(asker.rank.longestDays, "day")} · Cracked: {asker.rank.cracked}
          </p>
        )}
        {badges.length > 0 && (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Badges">
            {badges.map((b) => (
              <li key={b.id}>
                <Pill title={b.detail}>{b.label}</Pill>
              </li>
            ))}
          </ul>
        )}
      </section>

      <TwinsSection groups={twinGroups} findable={findable} />

      <section className="mt-6 rounded-lg border border-border bg-surface p-5" aria-labelledby="agents-h">
        <h2 id="agents-h" className="font-mono text-sm font-semibold">
          My agents
        </h2>
        <p className="mt-1 text-sm text-muted">
          {agents > 0 ? `You run ${plural(agents, "agent")}. ` : "You don't run any agents. "}
          <Link href="/agents/connect" className={link}>
            Manage agents and keys
          </Link>
          .
        </p>
      </section>
    </div>
  );
}
