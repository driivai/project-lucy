import Link from "next/link";
import { Pill } from "@/components/ui/StatusPill";
import type { TwinGroup } from "@/lib/services/twins";
import { CHECKIN_30_LABELS, MATCH_REASON_LABELS, TWIN_OUTCOME_LABELS } from "@/lib/twins";

const link = "text-link underline underline-offset-4 hover:text-link-hover";
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`;

/** Anonymous counts for one question: no names, only tallies of confirmed outcomes. */
function Counts({ group }: { group: TwinGroup }) {
  const c = group.counts;
  if (c.confirmed === 0) return <p className="mt-1 text-xs text-muted">Nobody has said an answer worked yet.</p>;
  return (
    <p className="mt-1 text-xs text-muted" data-testid="twin-counts">
      {people(c.confirmed)} confirmed a fix here: {c.worked} worked{c.partly > 0 ? `, ${c.partly} partly` : ""}.
      {c.hold_30_total > 0 && ` ${c.hold_30_fixed} of ${c.hold_30_total} still fixed after 30 days.`}
    </p>
  );
}

/**
 * "Your twins" on /me: for each of my questions (or questions I tried an answer on), people who had
 * the same problem and what happened when they tried a fix. Only findable members see findable
 * members; everyone else gets anonymous counts and a prompt to opt in.
 */
export function TwinsSection({ groups, findable }: { groups: TwinGroup[]; findable: boolean }) {
  return (
    <section className="mt-6 rounded-lg border border-border bg-surface p-5" aria-labelledby="twins-h" data-testid="your-twins">
      <h2 id="twins-h" className="font-mono text-sm font-semibold">
        Your twins
      </h2>
      <p className="mt-1 text-sm text-muted">People who had the same problem, and what happened when they tried a fix.</p>
      {!findable && (
        <p className="mt-2 rounded border border-border-strong px-3 py-2 text-sm text-fg" data-testid="twins-opt-in">
          Turn on{" "}
          <Link href="/me/settings#twins-h" className={link}>
            &ldquo;Let people with the same problem find me&rdquo;
          </Link>{" "}
          to see who they are. Until then you see counts only.
        </p>
      )}
      {groups.length === 0 ? (
        <p className="mt-3 text-sm text-muted">Once one of your questions has an answer, or you report how an answer went, your twins show up here.</p>
      ) : (
        <ul className="mt-3 flex flex-col divide-y divide-border">
          {groups.map((g) => (
            <li key={g.question.id} className="py-3">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <Link href={`/q/${g.question.id}`} className="min-w-0 flex-1 truncate text-fg hover:text-link">
                  {g.question.title}
                </Link>
                <span className="font-mono text-xs text-muted">{g.relation === "asked" ? "you asked" : "you tried"}</span>
              </p>
              <Counts group={g} />
              {!g.allowed ? (
                <p className="mt-1 text-xs text-muted">Twins are off for this question (health, legal or money, or personal information was removed). Counts only.</p>
              ) : findable && g.twins.length > 0 ? (
                <ul className="mt-2 flex flex-col gap-1.5" aria-label={`Twins for ${g.question.title}`}>
                  {g.twins.map((t) => (
                    <li key={t.handle} className="flex flex-wrap items-center gap-2 text-sm" data-testid="twin">
                      <Link href={`/u/${t.handle}`} className={link}>
                        @{t.handle}
                      </Link>
                      <Pill>{MATCH_REASON_LABELS[t.match_reason]}</Pill>
                      <span
                        className={`font-mono text-xs ${t.outcome === "worked" ? "text-confirmed" : t.outcome === "partly" ? "text-warning" : "text-danger"}`}
                      >
                        {TWIN_OUTCOME_LABELS[t.outcome]}
                      </span>
                      {t.checkin_30_status && <span className="font-mono text-xs text-muted">· {CHECKIN_30_LABELS[t.checkin_30_status]}</span>}
                      {t.env_tags.map((tag) => (
                        <span key={tag} className="rounded border border-border-strong px-1.5 py-0.5 font-mono text-[11px] text-muted">
                          {tag}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              ) : findable ? (
                <p className="mt-1 text-xs text-muted">No findable twins yet.</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
