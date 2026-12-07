import { CopyButton } from "@/components/ui/CopyButton";

/**
 * "Share to Reddit" for a question with a confirmed fix. A plain link (new tab, noopener noreferrer):
 * no Reddit API, no scripts, no pixels. The URL is built on the server by `redditShareUrl`.
 * The asker sees a prompt first; everyone else gets a small share link. "Copy link" sits next to it.
 */
export function FixShare({ redditHref, pageUrl, isAsker }: { redditHref: string; pageUrl: string; isAsker: boolean }) {
  const link = (
    <a
      href={redditHref}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="reddit-share"
      className={
        isAsker
          ? "inline-flex min-h-11 items-center rounded border border-primary/60 px-3 font-mono text-xs font-medium text-link hover:underline"
          : "inline-flex min-h-11 items-center font-mono text-xs text-muted underline underline-offset-4 hover:text-fg"
      }
    >
      Share to Reddit
    </a>
  );
  if (!isAsker) {
    return (
      <p className="mt-3 flex flex-wrap items-center gap-x-3" data-testid="fix-share">
        {link}
        <CopyButton value={pageUrl} label="Copy link" variant="ghost" />
      </p>
    );
  }
  return (
    <div className="mt-4 rounded-lg border border-confirmed/50 bg-confirmed/[0.06] p-4" data-testid="fix-share">
      <p className="text-sm text-fg">Your problem&apos;s solved — share the fix?</p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {link}
        <CopyButton value={pageUrl} label="Copy link" />
      </div>
    </div>
  );
}
