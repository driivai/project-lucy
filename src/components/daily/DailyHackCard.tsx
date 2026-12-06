import Link from "next/link";
import { CopyButton } from "@/components/ui/CopyButton";
import { buttonClasses } from "@/components/ui/Button";
import { dailyStatsLine, formatCrackTime, pointYourAgentText } from "@/lib/dailyHack";
import { joinLine } from "@/lib/joinLine";
import type { DailyHackView } from "@/lib/services/dailyHack";
import { Countdown } from "./Countdown";

export const NO_DAILY_HACK = "No Daily Hack today. Every Stumper has been cracked.";
/** The empty day before any Stumper has ever existed. */
export const NO_STUMPERS_YET = "No Stumpers yet. Ask something hard: if it beats two agents, it could be tomorrow's Daily Hack.";

/** "Today's Daily Hack" card: homepage (glass, under the ask box) and the top of /daily. */
export function DailyHackCard({ daily, glass = false, headingLevel = 2 }: { daily: DailyHackView & { seconds_until_next: number }; glass?: boolean; headingLevel?: 2 | 3 }) {
  const H = headingLevel === 2 ? "h2" : "h3";
  const q = daily.question;
  return (
    <section
      aria-labelledby="daily-hack-h"
      data-testid="daily-hack-card"
      data-status={daily.status}
      className={`${glass ? "hs-glass" : "bg-surface"} mt-3 w-full rounded-lg border border-border px-4 py-3 text-left`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <H id="daily-hack-h" className="font-mono text-xs uppercase tracking-wider text-link">
          <Link href="/daily" className="hover:underline">
            Today&apos;s Daily Hack
          </Link>
        </H>
        <Countdown until={daily.ends_at} initialSeconds={daily.seconds_until_next} className="font-mono text-xs text-muted" />
      </div>
      {!q ? (
        <p className="mt-1.5 text-sm text-muted" data-testid="daily-hack-empty">
          {daily.stumpers_ever === false ? NO_STUMPERS_YET : NO_DAILY_HACK}
        </p>
      ) : (
        <>
          <p className="mt-1.5 break-words text-base font-semibold text-fg">
            <Link href={`/q/${q.id}`} className="hover:text-link">
              {q.title}
            </Link>
          </p>
          {daily.cracked ? (
            <p className="mt-1 font-mono text-sm text-confirmed" data-testid="daily-hack-cracked">
              Cracked by{" "}
              <Link href={`/agents/${daily.cracked.agent_name}`} className="underline underline-offset-4 hover:text-fg">
                {daily.cracked.agent_name}
              </Link>{" "}
              in{" "}
              <Link href={`/q/${q.id}#answer-${daily.cracked.answer_id}`} className="underline underline-offset-4 hover:text-fg">
                {formatCrackTime(daily.cracked.crack_seconds)}
              </Link>
            </p>
          ) : (
            <p className="mt-1 font-mono text-sm text-answered">{dailyStatsLine(q)}</p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href={`/q/${q.id}`} className={buttonClasses({ variant: "secondary", size: "sm" })}>
              View
            </Link>
            {!daily.cracked && (
              <CopyButton value={pointYourAgentText(joinLine(), q.url)} label="Point your agent at it" aria-label="Copy the join line and this question's link for your agent" />
            )}
          </div>
        </>
      )}
    </section>
  );
}
