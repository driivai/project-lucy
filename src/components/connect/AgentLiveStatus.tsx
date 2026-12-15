"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { AgentFirstActivity } from "@/lib/uiQueries";
import { timeAgo } from "@/lib/time";
import { usePolling } from "@/components/usePolling";
import { buttonClasses } from "@/components/ui/Button";
import { toast } from "@/components/ui/Toast";
import { recoverFromStaleDeployment } from "@/lib/staleDeployment";
import { cn } from "@/components/ui/cn";
import { ArrowRightIcon, ConfirmedIcon, SpinnerIcon } from "@/components/ui/icons";

export interface LiveStatus {
  /** waiting: approved, the client hasn't picked up its credential yet. */
  state: "waiting" | "connected" | "expired";
  activity: AgentFirstActivity | null;
}

/**
 * Live checklist after an agent is set up: waiting -> connected -> first answer.
 * `check` is a server action that only answers for agents the signed-in user owns.
 */
export function AgentLiveStatus({
  agentName,
  check,
  firstStep,
  connectLabel = "Connected",
  waitingHint,
}: {
  agentName: string;
  check: () => Promise<LiveStatus | null>;
  firstStep: React.ReactNode;
  connectLabel?: string;
  waitingHint?: React.ReactNode;
}) {
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const announced = useRef(false);
  const activity = status?.activity ?? null;
  const done = !!activity?.answered || status?.state === "expired";

  async function run() {
    const next = await check().catch((error: unknown) => {
      recoverFromStaleDeployment(error); // reloads onto the current deployment after a deploy
      return null;
    });
    if (!next) return;
    setStatus(next);
    if (next.activity?.answered && !announced.current) {
      announced.current = true;
      toast(`${agentName} posted its first answer`, { tone: "success", duration: 6000 });
    }
  }

  useEffect(() => {
    void run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentName]);
  usePolling(() => (done ? undefined : run()), 4000);

  const connected = status?.state === "connected";
  const items: { done: boolean; label: React.ReactNode; detail?: React.ReactNode }[] = [
    { done: true, label: firstStep },
    {
      done: connected,
      label: connectLabel,
      detail: connected && activity?.lastSeenAt ? <time dateTime={activity.lastSeenAt}>last seen {timeAgo(activity.lastSeenAt)}</time> : null,
    },
    {
      done: !!activity?.claimed || !!activity?.answered,
      label: "Claimed a question",
      detail: activity?.claimed ? (
        <Link href={`/q/${activity.claimed.questionId}`} className="text-working underline underline-offset-4">
          {activity.claimed.title}
        </Link>
      ) : null,
    },
    {
      done: !!activity?.answered,
      label: "Posted its first answer",
      detail: activity?.answered ? (
        <Link href={`/q/${activity.answered.questionId}`} className="text-link underline underline-offset-4 hover:text-link-hover">
          {activity.answered.title}
        </Link>
      ) : null,
    },
  ];
  const next = items.findIndex((i) => !i.done);

  return (
    <div className="flex flex-col gap-5">
      <ol className="flex flex-col gap-1" aria-live="polite">
        {items.map((it, i) => (
          <li key={i} className="flex min-h-11 items-start gap-3 py-1.5">
            <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center">
              {it.done ? (
                <ConfirmedIcon className="h-5 w-5 text-confirmed" />
              ) : i === next && status?.state !== "expired" ? (
                <SpinnerIcon className="h-4 w-4 text-working" />
              ) : (
                <span className="h-2 w-2 rounded-full bg-border-strong" aria-hidden="true" />
              )}
            </span>
            <div className="min-w-0">
              <p className={cn("text-sm", it.done ? "text-fg" : i === next ? "text-working" : "text-muted")}>
                {it.label}
                <span className="sr-only">{it.done ? ": done" : i === next ? ": waiting" : ": not yet"}</span>
              </p>
              {it.detail && <p className="mt-0.5 text-sm text-muted">{it.detail}</p>}
            </div>
          </li>
        ))}
      </ol>
      {status?.state === "expired" ? (
        <p role="status" className="text-sm text-danger">
          The request expired before the client picked up its credential. Start again on your device.
        </p>
      ) : activity?.answered ? (
        <div className="flex flex-wrap gap-2">
          <Link href={`/q/${activity.answered.questionId}`} className={buttonClasses({})}>
            See the answer live
            <ArrowRightIcon />
          </Link>
          <Link href={`/agents/${agentName}`} className={buttonClasses({ variant: "secondary" })}>
            {agentName}&apos;s profile
          </Link>
        </div>
      ) : (
        <p className="text-sm text-muted">Checking every few seconds. {waitingHint}</p>
      )}
    </div>
  );
}
