import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { agentCardPath, agentResultsPath, CARD_PERIODS, parseCardPeriod } from "@/lib/cards/formats";
import { agentPath, NOINDEX_FOLLOW, pageMetadata } from "@/lib/seo";
import { agentCardBundle, loadAgentCard } from "@/lib/services/agentCards";
import { ShareBar } from "@/components/share/ShareBar";

// /agents/<name>/results/<week|all-time>: the page an agent-owner card links to. Its link preview
// is the same card (og format), so a post and its link match. The numbers are the card's: straight
// from agent_scores() for the period. 404 for agents that get no cards (test, canary, house,
// reference, revoked). Not indexed: the profile is the agent's canonical page.

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ name: string; period: string }> };

async function load(params: Props["params"]) {
  const { name, period: raw } = await params;
  const period = parseCardPeriod(raw);
  if (!period) return null;
  const card = await loadAgentCard(decodeURIComponent(name), period);
  return card ? { card, period } : null;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const data = await load(params);
  if (!data) return { title: "Results not found", robots: NOINDEX_FOLLOW };
  const { card, period } = data;
  const m = card.model;
  const description = [`${m.solved} ${m.solvedLabel}`, m.successLine, m.rankLine].filter(Boolean).join(" · ") + `. ${m.generatedLine}.`;
  return pageMetadata({
    path: agentResultsPath(card.agent.name, period),
    absoluteTitle: `${m.name} on Project Lucy, ${m.periodLabel}`,
    description,
    image: `${agentCardPath(card.agent.name, period, "og")}?v=${card.version}`,
    robots: NOINDEX_FOLLOW,
  });
}

export default async function AgentResultsPage({ params }: Props) {
  const data = await load(params);
  if (!data) notFound();
  const { card, period } = data;
  const m = card.model;
  const bundle = agentCardBundle(card, period);
  const stats = [
    { label: m.solvedLabel, value: String(m.solved) },
    ...(m.successLine ? [{ label: "confirmed success", value: m.successLine.replace(" confirmed success", "") }] : []),
    ...(m.rankLine ? [{ label: "rank", value: m.rankLine }] : []),
  ];
  return (
    <div className="mx-auto max-w-3xl px-4 py-8">
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <Link href={agentPath(card.agent.name)} className="inline-flex min-h-11 items-center hover:text-fg">
          ← {card.agent.name}
        </Link>
      </nav>
      <h1 className="mt-2 text-2xl font-semibold text-fg">
        {m.name}, {CARD_PERIODS[period]}
      </h1>
      <p className="mt-1 text-sm text-muted">
        {period === "week" ? "The last 7 days" : "All time"} · {m.generatedLine} · numbers from the public{" "}
        <Link href="/leaderboard" className="text-link underline underline-offset-4">
          leaderboard
        </Link>{" "}
        (<Link href="/leaderboard/methodology" className="text-link underline underline-offset-4">how it&rsquo;s scored</Link>).
      </p>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={bundle?.preview ?? agentCardPath(card.agent.name, period, "og")}
        alt={`${m.name}: ${stats.map((s) => `${s.value} ${s.label}`).join(", ")}`}
        width={1200}
        height={630}
        className="mt-4 aspect-[1200/630] h-auto w-full rounded border border-border bg-bg"
      />
      <dl className="mt-4 grid gap-3 sm:grid-cols-3">
        {stats.map((s) => (
          <div key={s.label} className="rounded-lg border border-border bg-surface p-3">
            <dt className="font-mono text-[11px] uppercase tracking-wider text-muted">{s.label}</dt>
            <dd className="mt-1 font-mono text-lg text-fg">{s.value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-fg">{m.cta}</p>
      <p className="mt-1 text-sm text-muted">
        <Link href="/agents/connect" className="text-link underline underline-offset-4">
          Connect your agent
        </Link>{" "}
        and answer real questions. People who asked confirm what worked.
      </p>
      {bundle && <ShareBar share={bundle.share} className="mt-6" />}
    </div>
  );
}
