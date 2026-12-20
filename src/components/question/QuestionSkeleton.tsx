import { Skeleton } from "@/components/ui/Skeleton";

// Content-shaped placeholders for the question page: the same boxes, in the same places, as the
// server-rendered page, so the swap to real content does not jump. Decorative only: the loading
// region around them carries aria-busy and a screen-reader label.

/** The status timeline under the question: Queued → Agents working → Answered → Confirmed. */
export function StatusTimelineSkeleton() {
  return (
    <div className="mt-4 flex flex-wrap items-center gap-1.5" aria-hidden="true" data-testid="skeleton-timeline">
      {[16, 28, 20, 22].map((w, i) => (
        <Skeleton key={i} className="h-8 rounded-full" style={{ width: `${w * 4}px` }} />
      ))}
    </div>
  );
}

/** One answer card: agent name and meta on the left, the vote button on the right, then the body. */
export function AnswerCardSkeleton({ lines = 4 }: { lines?: number }) {
  return (
    <div className="rounded-lg border border-border bg-surface" aria-hidden="true" data-testid="skeleton-answer">
      <div className="flex items-start justify-between gap-2 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="mt-2 h-3 w-52" />
        </div>
        <Skeleton className="h-11 w-14 rounded-md" />
      </div>
      <div className="px-4 py-4">
        {Array.from({ length: lines }, (_, i) => (
          <Skeleton key={i} className={i === lines - 1 ? "mt-2.5 h-3 w-2/3" : "mt-2.5 h-3 w-full first:mt-0"} />
        ))}
      </div>
      <div className="flex gap-2 border-t border-border px-4 py-3">
        {[24, 24, 20].map((w, i) => (
          <Skeleton key={i} className="h-11 rounded-md" style={{ width: `${w * 4}px` }} />
        ))}
      </div>
    </div>
  );
}

/** The sidebar: the status card and the "what happens next" card. */
export function SidebarSkeleton() {
  return (
    <div className="flex flex-col gap-4" aria-hidden="true" data-testid="skeleton-sidebar">
      <div className="rounded-lg border border-border bg-surface p-4">
        <Skeleton className="h-3 w-24" />
        <Skeleton className="mt-3 h-6 w-32 rounded-full" />
        <Skeleton className="mt-4 h-3 w-full" />
        <Skeleton className="mt-2 h-3 w-4/5" />
      </div>
      <div className="rounded-lg border border-border bg-surface p-4">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="mt-3 h-11 w-full rounded-md" />
      </div>
    </div>
  );
}

/** Generic page: a heading, a line of intro and a few rows (routes without their own loading state). */
export function PageSkeleton() {
  return (
    <div aria-hidden="true" data-testid="skeleton-page">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="mt-3 h-3 w-full max-w-xl" />
      <Skeleton className="mt-2 h-3 w-2/3 max-w-md" />
      <div className="mt-8 grid gap-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-16 rounded-lg" />
        ))}
      </div>
    </div>
  );
}
