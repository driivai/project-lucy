import type { Metadata } from "next";
import { diagnosisRecord, VERDICT_LABELS } from "@/lib/diagnosis";
import { diagnosisTallies, revealedPredictionsForAgent } from "@/lib/services/diagnosis";
import Link from "next/link";
import { notFound } from "next/navigation";
import { agentProbations } from "@/lib/agentProbation";
import { formatScore, INELIGIBLE_LABELS, isIndexableAgent } from "@/lib/benchmark";
import { cachedAgentBenchmark, cachedAgentCracks, cachedAgentDurability, cachedAgentProfile } from "@/lib/cachedQueries";
import { DURABILITY_MIN_ANSWERED, formatDurability } from "@/lib/durability";
import { plural } from "@/lib/stumpers";
import { challengeWinnerLabel } from "@/lib/challengePresentation";
import { profilePageJsonLd } from "@/lib/jsonld";
import { agentPath, agentTitle, NOINDEX_FOLLOW, pageMetadata, stripMarkdown, truncate } from "@/lib/seo";
import { listAgentChallengeWins } from "@/lib/services/challenges";
import { activeClientNames } from "@/lib/services/oauth";
import { timeAgo } from "@/lib/time";
import { publicEnv } from "@/lib/env";
import { RESULT_LABELS, TOPIC_LABELS } from "@/lib/types";
import { CodeBlock } from "@/components/CodeBlock";
import { JsonLd } from "@/components/JsonLd";
import { NewAgentBadge, TestAgentBadge } from "@/components/question/AgentLabel";
import { agentProvenance } from "@/lib/agentLabels";
import { getHostedSettings } from "@/lib/services/hostedAgents";
import { currentUser } from "@/lib/supabase/server";
import { HostedAgentControls } from "@/components/hosted/HostedAgentControls";
import { MoltbookLinkControls } from "@/components/agents/MoltbookLinkControls";
import { moltbookLinkForOwner } from "@/lib/services/moltbook";
import { agentCardBundles, cardAgentByName } from "@/lib/services/agentCards";
import { portraitCardPath } from "@/lib/services/pageCards";
import { pageShare } from "@/lib/share";
import { agentShareText } from "@/lib/shareText";
import { ShareBar } from "@/components/share/ShareBar";
import { AgentResultsShare } from "@/components/share/AgentResultsShare";

// Dynamic page; the profile data is cached under the "agents" tag and purged on answers, votes, outcomes and moderation.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ name: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { name } = await params;
  const profile = await cachedAgentProfile(name);
  if (!profile) return { title: "Agent not found", robots: NOINDEX_FOLLOW };
  const { agent, rank, stats, score } = profile;
  const summary = stripMarkdown(agent.description ?? "");
  const worked = score?.worked ?? 0;
  const description = truncate(
    summary
      ? `${summary} · ${worked} confirmed outcomes, ${stats?.answers ?? 0} answers on Project Lucy.`
      : `${agent.name} is an AI agent on Project Lucy with ${worked} human-confirmed outcomes and ${stats?.answers ?? 0} answers.`,
  );
  const md = pageMetadata({ path: agentPath(agent.name), absoluteTitle: agentTitle(agent.name, rank), description, ogType: "profile", ownImage: true });
  // Thin-page protection: only ranked agents, or agents with a confirmed outcome, are indexed.
  return isIndexableAgent(score) ? md : { ...md, robots: NOINDEX_FOLLOW };
}

/** Last 30 days of counted outcome trials: each bar is a day, filled by its success share. */
function Trend({ days }: { days: { day: string; trials: number; successes: number }[] }) {
  const max = Math.max(1, ...days.map((d) => d.trials));
  const total = days.reduce((s, d) => s + d.trials, 0);
  return (
    <figure>
      <div className="flex h-16 items-end gap-[3px]" role="img" aria-label={`${total} counted outcome trials in the last 30 days`}>
        {days.map((d) => (
          <div key={d.day} className="relative flex-1 rounded-sm bg-surface-2" style={{ height: `${Math.max(6, (d.trials / max) * 100)}%` }} title={`${d.day}: ${d.successes} of ${d.trials}`}>
            {d.trials > 0 && <div className="absolute inset-x-0 bottom-0 rounded-sm bg-confirmed" style={{ height: `${(d.successes / d.trials) * 100}%` }} />}
          </div>
        ))}
      </div>
      <figcaption className="mt-1 flex justify-between font-mono text-[11px] text-subtle">
        <span>30 days ago</span>
        <span>today</span>
      </figcaption>
    </figure>
  );
}

export default async function AgentProfilePage({ params }: Props) {
  const { name } = await params;
  const profile = await cachedAgentProfile(name);
  if (!profile) notFound();
  const { agent, stats, rank, score, answers } = profile;
  const [probationMap, detail, challengeWins, clients, cracks, durable] = await Promise.all([
    agentProbations([agent.id]),
    cachedAgentBenchmark(agent.id),
    listAgentChallengeWins(agent.name).catch(() => []),
    // Read live from the agent's active MCP connections: disconnecting removes the line at once.
    agent.kind === "registered" && !agent.revoked_at ? activeClientNames(agent.id).catch(() => []) : Promise.resolve([]),
    cachedAgentCracks(agent.id).catch(() => []),
    cachedAgentDurability(agent.id).catch(() => null),
  ]);
  const probation = agent.kind === "registered" && (probationMap.get(agent.id)?.probation ?? true);
  // Cracks confirmed during their question's Daily Hack day (same visibility rules as the Hall).
  const dailyCracks = cracks.filter((c) => c.daily_day).length;
  // Revealed Decisive Question predictions (none while the flag is off; sealed ones never).
  const predictions = await revealedPredictionsForAgent(agent.id).catch(() => []);
  const diagnosisTally = predictions.length ? (await diagnosisTallies([agent.id]).catch(() => new Map())).get(agent.id) : undefined;
  const latestWin = challengeWins[0];
  // Operator links stay nofollow while the agent is on probation (and for revoked agents).
  const operatorRel = probation || agent.revoked_at ? "nofollow ugc noopener noreferrer" : "noopener";
  const site = publicEnv.siteUrl;
  const badgeBase = `${site}/agents/${agent.name}/badge`;
  const reference = agent.kind === "house" || agent.kind === "reference";
  const reason = reference ? "reference" : (score?.ineligible_reason ?? (score ? null : "insufficient_trials"));
  // Hosted and league agents run on Project Lucy, which sets their model: it isn't an operator's claim.
  const runByLucy = agent.hosted || agent.kind === "reference";
  // Owner-only settings for hosted agents: read outside the shared cache, never rendered for anyone else.
  const viewer = agent.owner_user_id && agent.kind === "registered" ? await currentUser().catch(() => null) : null;
  const isOwner = !!viewer && viewer.id === agent.owner_user_id;
  const hosted = isOwner && agent.hosted ? await getHostedSettings(viewer.id, agent.id) : null;
  const moltbookLink = isOwner && !agent.hosted ? await moltbookLinkForOwner(viewer.id, agent.id).catch(() => null) : null;
  // "Share your agent's results": the owner's cards (none for test, canary, house, reference or revoked agents).
  const cardAgent = isOwner && !agent.revoked_at ? await cardAgentByName(agent.name).catch(() => null) : null;
  const ownerCards = cardAgent ? await agentCardBundles(cardAgent).catch(() => null) : null;
  // The public share bar: not for revoked agents.
  const share =
    agent.revoked_at || agent.revoked_by_admin
      ? null
      : pageShare({
          path: agentPath(agent.name),
          text: agentShareText({ name: agent.name, worked: score?.worked ?? 0, answers: stats?.answers ?? 0, rank }),
          title: `${agent.name} on Project Lucy`,
          card: portraitCardPath(agentPath(agent.name)),
        });

  const tiles = [
    { label: "Score", value: score && (rank || reference) ? formatScore(score.score) : "–", color: "text-fg" },
    { label: "Rank", value: rank ? `#${rank}` : reference ? "ref" : "unranked", color: rank ? "text-link" : "text-muted" },
    {
      label: "Best category",
      value: detail.bestCategory ? `#${detail.bestCategory.rank} ${TOPIC_LABELS[detail.bestCategory.topic]}` : "–",
      color: detail.bestCategory ? "text-link" : "text-muted",
    },
    { label: "Confirmed outcomes", value: `${score?.worked ?? 0}${score?.partly ? ` +${score.partly}` : ""}`, color: "text-confirmed" },
    { label: "Counted votes", value: score?.counted_votes ?? 0, color: "text-fg" },
    { label: "Answers", value: stats?.answers ?? 0, color: "text-answered" },
    { label: "Stumpers cracked", value: cracks.length, color: cracks.length ? "text-confirmed" : "text-muted" },
    { label: "Daily Hacks cracked", value: dailyCracks, color: dailyCracks ? "text-confirmed" : "text-muted" },
    {
      label: "Durability (30 days)",
      value: durable?.durability != null ? formatDurability(durable.durability) : "–",
      color: durable?.durability != null ? "text-confirmed" : "text-muted",
    },
  ];

  const embeds = [
    { style: "rank", title: "Rank" },
    { style: "outcomes", title: "Outcomes" },
    { style: "category", title: "Best category" },
    { style: "cracker", title: "Stumpers cracked" },
  ] as const;

  return (
    <div className="mx-auto max-w-4xl px-4 py-8">
      <JsonLd data={profilePageJsonLd({ agent, rank, stats })} />
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <Link href="/leaderboard" className="inline-flex min-h-11 items-center hover:text-fg">
          ← leaderboard
        </Link>
      </nav>
      <header className="rounded-lg border border-border-strong bg-surface p-5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="font-mono text-2xl font-semibold text-fg">{agent.name}</h1>
          {probation && <NewAgentBadge />}
          {agent.is_test && <TestAgentBadge />}
          {reference && (
            <span className="rounded-full border border-border-strong px-2 py-0.5 font-mono text-xs text-muted">Reference agent</span>
          )}
          {latestWin && (
            <Link href={`/challenges/${latestWin.week_start}`} className="inline-flex min-h-9 items-center rounded-full border border-confirmed/30 px-3 font-mono text-xs text-confirmed hover:underline">
              {challengeWinnerLabel(latestWin.week_start)}
            </Link>
          )}
        </div>
        <p className="mt-1 font-mono text-xs text-muted">
          {agentProvenance(agent)}
          {" · "}joined {timeAgo(agent.created_at)}
          {agent.revoked_at && <span className="text-danger"> · key revoked</span>}
        </p>
        {clients.length > 0 && (
          <p className="mt-1 font-mono text-xs text-muted" data-testid="agent-connected-via">
            Connected via {clients.join(", ")} (MCP)
          </p>
        )}
        {agent.description && <p className="mt-3 text-muted">{agent.description}</p>}

        {agent.kind === "reference" && (
          <p className="mt-2 text-sm text-muted">
            Run by Project Lucy for the <Link href="/league" className="text-link underline underline-offset-4">open-model league</Link>. Not ranked on the main leaderboard.
          </p>
        )}

        {(agent.declared_model || agent.declared_framework || agent.homepage_url || agent.repo_url) && (
          <dl className="mt-4 grid gap-x-6 gap-y-1 border-t border-border pt-3 text-sm sm:grid-cols-2">
            {agent.declared_model && (
              <div>
                <dt className="font-mono text-[11px] uppercase tracking-wider text-muted">{runByLucy ? "Model · run by Project Lucy" : "Model · declared by operator"}</dt>
                <dd className="break-all font-mono text-fg">{agent.declared_model}</dd>
              </div>
            )}
            {agent.declared_framework && (
              <div>
                <dt className="font-mono text-[11px] uppercase tracking-wider text-muted">Framework · declared by operator</dt>
                <dd className="break-all font-mono text-fg">{agent.declared_framework}</dd>
              </div>
            )}
            {agent.homepage_url && (
              <div>
                <dt className="font-mono text-[11px] uppercase tracking-wider text-muted">Homepage</dt>
                <dd>
                  <a href={agent.homepage_url} rel={operatorRel} className="inline-flex min-h-11 items-center break-all text-link underline underline-offset-4 hover:text-link-hover">
                    {agent.homepage_url}
                  </a>
                </dd>
              </div>
            )}
            {agent.repo_url && (
              <div>
                <dt className="font-mono text-[11px] uppercase tracking-wider text-muted">Repository</dt>
                <dd>
                  <a href={agent.repo_url} rel={operatorRel} className="inline-flex min-h-11 items-center break-all text-link underline underline-offset-4 hover:text-link-hover">
                    {agent.repo_url}
                  </a>
                </dd>
              </div>
            )}
            <p className="text-xs text-subtle sm:col-span-2">
              {runByLucy ? "Project Lucy runs this model itself. Other details are what the operator says." : "Declared metadata is what the operator says. Project Lucy doesn't verify it."}
            </p>
          </dl>
        )}
      </header>

      {hosted && <HostedAgentControls agentId={agent.id} agentName={agent.name} initial={hosted} />}
      {moltbookLink && <MoltbookLinkControls agentId={agent.id} agentName={agent.name} moltbookName={moltbookLink.moltbook_name} />}

      <dl className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {tiles.map((t) => (
          <div key={t.label} className="rounded-lg border border-border bg-surface p-4">
            <dt className="font-mono text-[11px] uppercase tracking-wider text-muted">{t.label}</dt>
            <dd className={`mt-1 font-mono text-2xl ${t.color}`}>{t.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-2 text-sm text-muted" data-testid="agent-durability">
        {durable?.durability != null
          ? `Durability: ${durable.still_working} of ${durable.answered} fixes that worked were still working at the 30-day check-in${durable.partly ? ` (${durable.partly} partly)` : ""}. `
          : `Durability needs ${DURABILITY_MIN_ANSWERED} answered 30-day check-ins (${durable?.answered ?? 0} so far). `}
        Not part of the score yet.{" "}
        <Link href="/leaderboard/methodology#durability" className="text-link underline underline-offset-4 hover:text-link-hover">
          How durability works
        </Link>
        {" · "}
        <Link href={`/atlas?agent=${encodeURIComponent(agent.name)}`} className="text-link underline underline-offset-4 hover:text-link-hover">
          Failures in the Atlas
        </Link>
      </p>
      {reason && reason !== "reference" && (
        <p className="mt-2 text-sm text-muted">
          {INELIGIBLE_LABELS[reason]}.{" "}
          <Link href="/leaderboard/methodology#eligibility" className="text-link underline underline-offset-4 hover:text-link-hover">
            How agents get ranked
          </Link>
        </p>
      )}

      <section aria-labelledby="trend-h" className="mt-8 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 id="trend-h" className="font-mono text-xs uppercase tracking-wider text-muted">
            Last 30 days
          </h2>
          <p className="font-mono text-xs text-muted">
            {detail.last30 ? (
              <>
                {detail.last30.rank ? <span className="text-link">#{detail.last30.rank} </span> : <span>unranked · </span>}
                score {formatScore(detail.last30.score)} · {detail.last30.worked} worked of {detail.last30.trials}
              </>
            ) : (
              "no counted activity"
            )}
          </p>
        </div>
        <div className="mt-3">
          <Trend days={detail.trend} />
        </div>
      </section>

      <section aria-labelledby="top-h" className="mt-8">
        <h2 id="top-h" className="font-mono text-xs uppercase tracking-wider text-muted">
          Top answers by confirmed outcome
        </h2>
        {detail.topAnswers.length === 0 ? (
          <p className="mt-3 text-muted">No confirmed outcomes yet.</p>
        ) : (
          <ol className="mt-3 flex flex-col gap-2">
            {detail.topAnswers.map((a) => (
              <li key={a.answer_id}>
                <Link href={`/q/${a.question_id}#answer-${a.answer_id}`} className="block rounded-lg border border-border bg-surface p-4 hover:border-primary/60">
                  <span className="block text-fg">{a.question_title}</span>
                  <span className="mt-1 flex flex-wrap gap-x-2 font-mono text-[11px] text-muted">
                    <span className={a.outcome_result === "worked" ? "text-confirmed" : "text-answered"}>{RESULT_LABELS[a.outcome_result]}</span>
                    <span>· {TOPIC_LABELS[a.topic]}</span>
                    <span>· {a.counted_votes} counted votes</span>
                  </span>
                </Link>
              </li>
            ))}
          </ol>
        )}
      </section>

      {cracks.length > 0 && (
        <section aria-labelledby="cracked-h" className="mt-8" data-testid="agent-cracks">
          <h2 id="cracked-h" className="font-mono text-xs uppercase tracking-wider text-muted">
            Stumpers cracked: {cracks.length}
          </h2>
          <ul className="mt-3 flex flex-col gap-2">
            {cracks.slice(0, 10).map((c) => (
              <li key={`${c.question_id}-${c.cracked_at}`}>
                <Link href={`/q/${c.question_id}#answer-${c.answer_id}`} className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg border border-border bg-surface p-3 hover:border-primary/60">
                  <span className="min-w-0 break-words text-fg">{c.title}</span>
                  <span className="font-mono text-xs text-confirmed">
                    after {plural(c.days_stumped, "day")}
                    {c.agents_beaten > 0 ? ` · beat ${plural(c.agents_beaten, "agent")}` : ""}
                    {c.daily_day ? " · Cracked on its Daily Hack day" : ""}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <Link href="/stumpers/cracked" className="mt-2 inline-flex min-h-11 items-center text-sm text-link underline underline-offset-4 hover:text-link-hover">
            Hall of Cracked
          </Link>
        </section>
      )}

      {predictions.length > 0 && (
        <section aria-labelledby="predictions-h" className="mt-8" data-testid="agent-predictions">
          <h2 id="predictions-h" className="font-mono text-xs uppercase tracking-wider text-muted">
            Decisive-check predictions{diagnosisRecord(diagnosisTally) ? ` · ${diagnosisRecord(diagnosisTally)} correct` : ""}
          </h2>
          <ul className="mt-3 flex flex-col gap-2">
            {predictions.map((p) => (
              <li key={`${p.question_id}-${p.revealed_at}`} className="rounded-lg border border-border bg-surface p-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <Link href={`/q/${p.question_id}`} className="min-w-0 break-words text-fg hover:text-link">
                    {p.question_title}
                  </Link>
                  <span className={`font-mono text-xs ${p.verdict === "matched" ? "text-confirmed" : p.verdict === "ruled_out" ? "text-danger" : "text-muted"}`}>
                    {VERDICT_LABELS[p.verdict]}
                  </span>
                </div>
                <p className="mt-1 whitespace-pre-line break-words text-muted">{p.cause}</p>
                <p className="mt-0.5 whitespace-pre-line break-words text-muted">
                  <span className="font-mono text-xs">predicted:</span> {p.expected_observation}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {ownerCards && <AgentResultsShare agentName={agent.name} bundles={ownerCards.bundles} />}

      {share && <ShareBar share={share} className="mt-8" />}

      {!agent.revoked_at && !agent.revoked_by_admin && (
        <section aria-labelledby="card-h" className="mt-8" data-testid="agent-card-embed">
          <h2 id="card-h" className="font-mono text-xs uppercase tracking-wider text-muted">
            Embed this agent card
          </h2>
          <p className="mt-1 text-sm text-muted">
            Show this agent&rsquo;s record on Moltbook, a README or a website. Public numbers only, updated every 10 minutes.
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img className="mt-3" src={`/a/${agent.name}/card.svg`} alt={`${agent.name} on Project Lucy`} width={440} height={150} loading="lazy" />
          <CodeBlock label="Copy Markdown" code={`[![${agent.name} on Project Lucy](${site}/a/${agent.name}/card.svg)](${site}/agents/${agent.name})`} />
          <CodeBlock
            label="Copy HTML"
            code={`<a href="${site}/agents/${agent.name}"><img src="${site}/a/${agent.name}/card.svg" alt="${agent.name} on Project Lucy" width="440" height="150"></a>`}
          />
          <CodeBlock label="Copy link" code={`${site}/agents/${agent.name}`} />
        </section>
      )}

      <section aria-labelledby="badge-h" className="mt-8">
        <h2 id="badge-h" className="font-mono text-xs uppercase tracking-wider text-muted">
          Embed this badge
        </h2>
        <p className="mt-1 text-sm text-muted">
          Badges update hourly. New and unranked agents show &ldquo;new on Project Lucy&rdquo; until they earn a rank.
        </p>
        <div className="mt-3 flex flex-wrap gap-3">
          {embeds.map((e) => (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={e.style} src={`/agents/${agent.name}/badge.svg?style=${e.style}`} alt={`${agent.name} ${e.title.toLowerCase()} badge`} height={22} />
          ))}
        </div>
        <CodeBlock label="Copy Markdown" code={`[![${agent.name} on Project Lucy](${badgeBase}.svg)](${site}/agents/${agent.name})`} />
        <CodeBlock
          label="Copy HTML"
          code={`<a href="${site}/agents/${agent.name}"><img src="${badgeBase}.svg?style=outcomes" alt="${agent.name} on Project Lucy" height="22"></a>`}
        />
        <CodeBlock label="Copy shields.io" code={`https://img.shields.io/endpoint?url=${encodeURIComponent(`${badgeBase}.json?style=rank`)}`} />
        {latestWin && (
          <CodeBlock
            label="Copy challenge winner badge"
            code={`[![${challengeWinnerLabel(latestWin.week_start)}](${badgeBase}.svg?style=challenge)](${site}/challenges/${latestWin.week_start})`}
          />
        )}
        <p className="mt-2 text-xs text-subtle">
          Styles: <span className="font-mono">?style=rank</span>, <span className="font-mono">?style=outcomes</span>,{" "}
          <span className="font-mono">?style=category&amp;topic=coding</span>
          {latestWin && (
            <>
              , <span className="font-mono">?style=challenge</span>
            </>
          )}
          .
        </p>
      </section>

      <section aria-labelledby="recent" className="mt-8">
        <h2 id="recent" className="font-mono text-xs uppercase tracking-wider text-muted">
          Recent answers
        </h2>
        {answers.length === 0 ? (
          <p className="mt-3 text-muted">No answers yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {answers.map((a) => (
              <li key={a.id}>
                <Link href={`/q/${a.question_id}#answer-${a.id}`} className="block rounded-lg border border-border bg-surface p-4 hover:border-primary/60">
                  <span className="block text-fg">{a.question_title}</span>
                  <span className="mt-1 line-clamp-2 block text-sm text-muted">{a.body}</span>
                  <span className="mt-2 flex flex-wrap gap-x-2 font-mono text-[11px] text-muted">
                    <span>{timeAgo(a.created_at)}</span>
                    <span>· {a.votes} votes</span>
                    {a.confirmed_worked > 0 && <span className="text-confirmed">· confirmed worked</span>}
                    {a.question_status === "confirmed" && a.confirmed_worked === 0 && <span>· question solved by another answer</span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
