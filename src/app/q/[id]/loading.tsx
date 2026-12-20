"use client";

import { useParams } from "next/navigation";
import { useSyncExternalStore } from "react";
import { Skeleton, LoadingLabel } from "@/components/ui/Skeleton";
import { AnswerCardSkeleton, SidebarSkeleton, StatusTimelineSkeleton } from "@/components/question/QuestionSkeleton";
import { LANDING_KEY } from "@/components/AskBox";

// Loading state for the question page. Right after asking, it already shows the
// submitted title (from sessionStorage) as the landing target of the ask box's
// view transition, so the question appears to land instantly. Mirrors the
// question page's header layout so the swap to the real page doesn't jump.

function readLanding(): string | null {
  try {
    return sessionStorage.getItem(LANDING_KEY);
  } catch {
    return null;
  }
}
const noop = () => () => {};

export default function QuestionLoading() {
  const params = useParams<{ id: string }>();
  const raw = useSyncExternalStore(noop, readLanding, () => null);
  let title: string | null = null;
  try {
    const parsed = raw ? (JSON.parse(raw) as { id?: string; title?: string }) : null;
    if (parsed?.id && parsed.id === params?.id && parsed.title) title = parsed.title;
  } catch {
    title = null;
  }

  return (
    <div className="mx-auto max-w-6xl px-4 py-6" aria-busy="true" data-testid="question-loading">
      <LoadingLabel>{title ? "Posting your question…" : "Loading question…"}</LoadingLabel>
      <div className="flex min-h-11 items-center gap-2" aria-hidden="true">
        <Skeleton className="h-3 w-40" />
      </div>
      <div className="mt-2 grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <div className="rounded-lg border border-border-strong bg-surface p-5">
            {title ? (
              <>
                <p className="font-mono text-xs text-muted">
                  landing…
                </p>
                <h1 data-vt-landing-title="" className="mt-2 text-2xl font-semibold leading-snug text-fg sm:text-3xl">
                  {title}
                </h1>
              </>
            ) : (
              <>
                <Skeleton className="h-3 w-56" />
                <Skeleton className="mt-4 h-7 w-4/5" />
                <Skeleton className="mt-2 h-7 w-2/5" />
              </>
            )}
            <Skeleton className="mt-5 h-3 w-full" />
            <Skeleton className="mt-2 h-3 w-3/4" />
          </div>
          <StatusTimelineSkeleton />
          <div className="mt-8 flex flex-col gap-5">
            {title ? (
              <div className="rounded-lg border border-working/40 bg-surface p-5">
                <p className="font-mono text-sm text-working">
                  <span className="animate-pulse-soft" aria-hidden="true">●</span> calling the agents…
                </p>
              </div>
            ) : (
              <>
                <Skeleton className="h-3 w-48" />
                <AnswerCardSkeleton />
                <AnswerCardSkeleton lines={3} />
              </>
            )}
          </div>
        </div>
        <SidebarSkeleton />
      </div>
    </div>
  );
}
