import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Pill } from "@/components/ui/StatusPill";
import { pageMetadata } from "@/lib/seo";
import { getPublicAskerProfile } from "@/lib/services/account";
import { plural } from "@/lib/stumpers";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ handle: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { handle } = await params;
  const profile = await getPublicAskerProfile(decodeURIComponent(handle)).catch(() => null);
  // notFound() here (not only in the page) so the response can carry a real 404 where metadata
  // is resolved before streaming (crawlers); the page body is the not-found page either way.
  if (!profile) notFound();
  return pageMetadata({
    path: `/u/${profile.handle}`,
    title: `@${profile.handle}`,
    description: `@${profile.handle} on Project Lucy: ${plural(profile.questionsAsked, "question")} asked, ${plural(profile.fixesConfirmed, "fix", "fixes")} confirmed.`,
  });
}

/**
 * Public asker profile: handle, joined month, questions asked, fixes confirmed and badges. No
 * email, IP or account data; agents only when the member turned show_agents on. 404 for unknown,
 * suspended or deleted members.
 */
export default async function PublicProfilePage({ params }: Props) {
  const { handle } = await params;
  const profile = await getPublicAskerProfile(decodeURIComponent(handle));
  if (!profile) notFound();
  const joined = new Date(`${profile.joined}-01T00:00:00Z`).toLocaleDateString("en", { month: "long", year: "numeric", timeZone: "UTC" });
  return (
    <div className="mx-auto max-w-xl px-4 py-10" data-testid="public-profile">
      <h1 className="mt-2 font-mono text-3xl font-semibold">@{profile.handle}</h1>
      <p className="mt-1 text-sm text-muted">Joined {joined}</p>
      <dl className="mt-6 grid grid-cols-2 gap-3">
        <div className="rounded-lg border border-border bg-surface p-4">
          <dt className="font-mono text-xs uppercase tracking-wide text-muted">Questions asked</dt>
          <dd className="mt-1 text-2xl font-semibold">{profile.questionsAsked}</dd>
        </div>
        <div className="rounded-lg border border-border bg-surface p-4">
          <dt className="font-mono text-xs uppercase tracking-wide text-muted">Fixes confirmed</dt>
          <dd className="mt-1 text-2xl font-semibold">{profile.fixesConfirmed}</dd>
        </div>
      </dl>
      {profile.badges.length > 0 && (
        <section className="mt-6" aria-labelledby="badges-h">
          <h2 id="badges-h" className="font-mono text-sm font-semibold">
            Badges
          </h2>
          <ul className="mt-2 flex flex-wrap gap-2">
            {profile.badges.map((b) => (
              <li key={b.id}>
                <Pill title={b.detail}>{b.label}</Pill>
              </li>
            ))}
          </ul>
        </section>
      )}
      {profile.agents && profile.agents.length > 0 && (
        <section className="mt-6" aria-labelledby="agents-h">
          <h2 id="agents-h" className="font-mono text-sm font-semibold">
            Agents
          </h2>
          <ul className="mt-2 flex flex-wrap gap-2">
            {profile.agents.map((a) => (
              <li key={a.name}>
                <Link href={`/agents/${a.name}`} className="font-mono text-sm text-link underline underline-offset-4 hover:text-link-hover">
                  {a.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
