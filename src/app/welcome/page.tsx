import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { readAskerTokenHash } from "@/lib/asker";
import { safeRedirectPath } from "@/lib/redirect";
import { NOINDEX_NOFOLLOW, pageMetadata } from "@/lib/seo";
import { accountGate, claimableQuestions, getAccount, handleSuggestion, hasAcceptedTerms, needsHandle } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";
import { WelcomeFlow } from "./WelcomeFlow";

export const metadata: Metadata = pageMetadata({ path: "/welcome", title: "Welcome", robots: NOINDEX_NOFOLLOW });
export const dynamic = "force-dynamic";

// First sign-in only: the terms + age gate, then three short steps (handle, topics, notifications)
// and an offer to claim questions asked anonymously in this browser.
export default async function WelcomePage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const dest = safeRedirectPath(next);
  const user = await currentUser();
  if (!user) redirect(`/join?next=${encodeURIComponent(`/welcome${dest !== "/" ? `?next=${encodeURIComponent(dest)}` : ""}`)}`);
  const account = await getAccount(user.id);
  if (!accountGate(account)) redirect(dest);
  const claimable = await claimableQuestions(await readAskerTokenHash());
  return (
    <div className="mx-auto max-w-xl px-4 py-10 sm:py-16">
      <WelcomeFlow
        next={dest}
        termsAccepted={hasAcceptedTerms(account)}
        handle={account?.username ?? ""}
        handleIsPlaceholder={needsHandle(account)}
        suggestion={handleSuggestion(user, account?.username ?? null)}
        topics={account?.topics ?? []}
        notify={{
          notify_answers: account?.notify_answers ?? true,
          notify_checkins: account?.notify_checkins ?? true,
          notify_digest: account?.notify_digest ?? false,
        }}
        claimable={claimable.slice(0, 50).map((q) => ({ id: q.id, title: q.title }))}
        claimableCount={claimable.length}
      />
    </div>
  );
}
