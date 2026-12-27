import { NextResponse } from "next/server";
import { safeRedirectPath } from "@/lib/redirect";
import { accountGate, dropProfaneSignupHandle, getAccount, moveEmailSubscriptions, welcomePath } from "@/lib/services/account";
import { recordGithubAccountAge } from "@/lib/services/profileMetadata";
import { serverClient } from "@/lib/supabase/server";

// Completes magic-link / OAuth sign-in (PKCE code exchange). First sign-in (terms not accepted
// or onboarding not finished) goes to /welcome, keeping the safe same-origin `next`.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const next = safeRedirectPath(url.searchParams.get("next"), url.origin);
  if (code) {
    const supabase = await serverClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      // Only right after a GitHub sign-in does the session carry a GitHub token.
      if (data.session?.provider_token && data.user.app_metadata?.provider === "github") {
        await recordGithubAccountAge(data.user.id, data.session.provider_token);
      }
      // Confirmed email subscriptions to this (verified) address follow the account.
      if (data.user.email_confirmed_at) await moveEmailSubscriptions(data.user.id, data.user.email).catch(() => 0);
      const gate = accountGate(await getAccount(data.user.id).then(dropProfaneSignupHandle).catch(() => null));
      return NextResponse.redirect(new URL(gate ? welcomePath(next) : next, url.origin));
    }
  }
  return NextResponse.redirect(new URL(`/join?error=1&next=${encodeURIComponent(next)}`, url.origin));
}
