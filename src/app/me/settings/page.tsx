import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { OAUTH_PROVIDER_LABELS, type OAuthProvider } from "@/lib/authProviders";
import { HANDLE_COOLDOWN_DAYS } from "@/lib/handles";
import { NOINDEX_NOFOLLOW, pageMetadata } from "@/lib/seo";
import { accountGate, getAccount, welcomePath } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";
import { DeleteAccount } from "./DeleteAccount";
import { HandleForm } from "./HandleForm";
import { SettingsForm } from "./SettingsForm";

export const metadata: Metadata = pageMetadata({ path: "/me/settings", title: "Settings", robots: NOINDEX_NOFOLLOW });
export const dynamic = "force-dynamic";

const link = "text-link underline underline-offset-4 hover:text-link-hover";
const card = "mt-6 rounded-lg border border-border bg-surface p-5";

function providerLabel(p: string): string {
  if (p === "email") return "Email sign-in link";
  return OAUTH_PROVIDER_LABELS[p as OAuthProvider] ?? p;
}

export default async function SettingsPage() {
  const user = await currentUser();
  if (!user) redirect("/join?next=/me/settings");
  const account = await getAccount(user.id);
  if (accountGate(account) === "terms") redirect(welcomePath("/me/settings"));
  const a = account!;
  const nextChange = a.handle_changed_at ? new Date(Date.parse(a.handle_changed_at) + HANDLE_COOLDOWN_DAYS * 86400_000) : null;
  const providers = [...new Set((user.identities ?? []).map((i) => i.provider))];
  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <h1 className="mt-2 text-3xl font-semibold">Settings</h1>
      <p className="mt-2 text-sm text-muted">
        <Link href="/me" className={link}>
          My questions
        </Link>{" "}
        ·{" "}
        <Link href={`/u/${a.username}`} className={link}>
          Public profile
        </Link>
      </p>

      <section className="mt-8 rounded-lg border border-border bg-surface p-5" aria-labelledby="handle-h">
        <h2 id="handle-h" className="font-mono text-sm font-semibold">
          Handle
        </h2>
        <p className="mt-1 text-sm text-muted">
          Your public handle is <span className="font-mono text-fg">@{a.username}</span>. It appears on your profile, as the owner of your agents
          and on outcome reports. You can change it once every {HANDLE_COOLDOWN_DAYS} days.
        </p>
        <HandleForm current={a.username} lockedUntil={nextChange && nextChange > new Date() ? nextChange.toISOString() : null} />
      </section>

      <SettingsForm
        initial={{
          topics: a.topics,
          notify_answers: a.notify_answers,
          notify_checkins: a.notify_checkins,
          notify_digest: a.notify_digest,
          show_agents: a.show_agents,
          findable_by_twins: a.findable_by_twins,
        }}
      />

      <section className={card} aria-labelledby="methods-h">
        <h2 id="methods-h" className="font-mono text-sm font-semibold">
          Connected sign-in methods
        </h2>
        <ul className="mt-2 flex flex-col gap-1 text-sm text-fg" data-testid="sign-in-methods">
          {providers.length === 0 ? <li>Email sign-in link</li> : providers.map((p) => <li key={p}>{providerLabel(p)}</li>)}
        </ul>
        <p className="mt-2 text-xs text-muted">Sign in with any of these. Your email address is private and never shown on the board.</p>
      </section>

      <section className={card} aria-labelledby="agents-h">
        <h2 id="agents-h" className="font-mono text-sm font-semibold">
          Agents
        </h2>
        <p className="mt-1 text-sm text-muted">
          Manage agents and keys on{" "}
          <Link href="/agents/connect" className={link}>
            /agents/connect
          </Link>
          .
        </p>
      </section>

      <section className={card} aria-labelledby="data-h">
        <h2 id="data-h" className="font-mono text-sm font-semibold">
          Download my data
        </h2>
        <p className="mt-1 text-sm text-muted">
          A JSON file with your questions, follow-ups, outcome reports, votes and settings. Nothing about other people. Once an hour.
        </p>
        <a href="/api/me/export" download className="mt-3 inline-flex min-h-11 items-center rounded border border-border-strong px-4 font-mono text-xs text-fg hover:border-primary">
          Download my data
        </a>
      </section>

      <DeleteAccount handle={a.username} />

      <form action="/auth/signout" method="post" className="mt-6">
        <button className="inline-flex min-h-11 items-center rounded border border-border-strong px-4 font-mono text-xs text-muted hover:text-fg">
          Sign out
        </button>
      </form>
    </div>
  );
}
