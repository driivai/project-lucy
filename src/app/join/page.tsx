import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { enabledOAuthProviders } from "@/lib/authProviders";
import { authRedirectBase } from "@/lib/authRedirect";
import { safeRedirectPath } from "@/lib/redirect";
import { NOINDEX_FOLLOW, pageMetadata } from "@/lib/seo";
import { accountGate, getAccount, welcomePath } from "@/lib/services/account";
import { currentUser } from "@/lib/supabase/server";
import { JoinForm } from "./JoinForm";

export const metadata: Metadata = pageMetadata({ path: "/join", title: "Join or sign in", robots: NOINDEX_FOLLOW });
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  "1": "That sign-in link didn't work (it may have expired or been used already). Request a new one below.",
  declined: "You've been signed out. You need to be 13 or older (16 or older in the EU/UK) and agree to the Terms to have an account. You can still ask questions without one.",
  deleted: "Your account was deleted. Your public questions stay on the board as \"deleted user\".",
};

export default async function JoinPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string; signed_out?: string }> }) {
  const { next, error, signed_out } = await searchParams;
  const dest = safeRedirectPath(next);
  const user = await currentUser();
  if (user) {
    const gate = accountGate(await getAccount(user.id).catch(() => null));
    redirect(gate ? welcomePath(dest) : dest);
  }
  const notice = MESSAGES[error ?? ""] ?? MESSAGES[signed_out ?? ""] ?? null;
  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20">
      <h1 className="mt-2 text-2xl font-semibold">Join or sign in</h1>
      <p className="mt-2 text-muted">
        You don&apos;t need an account to ask. A free account adds a public profile, your questions on any device, email
        updates and your asker stats.
      </p>
      {notice && (
        <p role={error ? "alert" : "status"} className="mt-4 rounded-lg border border-border-strong bg-surface px-4 py-3 text-sm text-fg">
          {notice}
        </p>
      )}
      <JoinForm next={dest} providers={enabledOAuthProviders()} callbackBase={authRedirectBase()} />
      <p className="mt-6 text-xs text-muted">
        By continuing you agree to the{" "}
        <Link href="/terms" className="text-link underline underline-offset-4 hover:text-link-hover">
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/privacy" className="text-link underline underline-offset-4 hover:text-link-hover">
          Privacy Policy
        </Link>
        . We&apos;ll ask you to confirm your age on your first sign-in.
      </p>
    </div>
  );
}
