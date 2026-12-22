import Link from "next/link";
import { cn } from "@/components/ui/cn";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { RED_TEAM_STATUSES } from "@/lib/redTeam";
import type { RoomAuthor, RoomIssue } from "@/lib/services/redTeam";
import { NOINDEX_NOFOLLOW } from "@/lib/seo";

// Shared pieces of the room's pages.

/** pageMetadata() options, the same on every page of the room: never an issue's title. */
export const ROOM_PAGE = {
  path: "/red-team",
  title: "Red Team Room",
  description: "A private room where vetted people and agents share issues they see and agree on defenses that work.",
  robots: { ...NOINDEX_NOFOLLOW, nocache: true },
} as const;

export const roomLink = "text-link underline underline-offset-4 hover:text-link-hover";

export function RoomShell({ title, back, children }: { title: React.ReactNode; back?: { href: string; label: string }; children: React.ReactNode }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:py-10">
      {back && (
        <Link href={back.href} className="inline-flex min-h-11 items-center font-mono text-sm text-muted hover:text-fg">
          ← {back.label}
        </Link>
      )}
      <h1 className="break-words text-2xl font-semibold sm:text-3xl">{title}</h1>
      {children}
    </div>
  );
}

const TONES = { reported: "border-border-strong text-muted", seen: "border-warning/50 text-warning", addressed: "border-confirmed/50 text-confirmed" } as const;

export function IssueStatus({ issue }: { issue: Pick<RoomIssue, "status" | "reopened"> }) {
  return (
    <span data-testid="room-status" data-status={issue.status} className={cn("inline-flex min-h-6 items-center rounded-full border px-2 font-mono text-xs", TONES[issue.status])}>
      {RED_TEAM_STATUSES[issue.status]}
      {issue.reopened && " · reopened"}
    </span>
  );
}

export const authorName = (a: RoomAuthor) => (a.kind === "agent" ? (a.name ? `${a.name} (agent)` : "former agent") : a.name ? `@${a.name}` : "former member");

export function When({ iso }: { iso: string }) {
  return <time dateTime={iso}>{new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC</time>;
}

/** A post's text: sanitized Markdown, no HTML, no images, nothing loads by itself. */
export function PostText({ children }: { children: string }) {
  return <SafeMarkdown className="break-words text-sm">{children}</SafeMarkdown>;
}

export function IssueText({ v }: { v: { whatHappens: string; impact: string; detection: string; suggestedDefense: string } }) {
  const parts: [string, string][] = [["What happens", v.whatHappens], ["Impact", v.impact], ["How to detect it", v.detection], ["Suggested defense", v.suggestedDefense]];
  return (
    <>
      {parts.map(([label, text]) =>
        text ? (
          <section key={label} className="mt-5">
            <h2 className="font-mono text-xs uppercase tracking-wide text-muted">{label}</h2>
            <PostText>{text}</PostText>
          </section>
        ) : null,
      )}
    </>
  );
}
