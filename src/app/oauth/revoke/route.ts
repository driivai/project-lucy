import { ipHashOf, oauthErrorResponse, oauthJson, preflight, readForm } from "@/lib/oauthHttp";
import { revokeByToken } from "@/lib/services/oauth";
import { rateLimitHit } from "@/lib/services/questions";

// POST /oauth/revoke (RFC 7009): a client disconnects itself. Unknown tokens also get 200.
export async function POST(req: Request) {
  const form = await readForm(req);
  if (!form) return oauthErrorResponse({ ok: false, status: 400, error: "invalid_request", description: "Send a form-encoded body." });
  try {
    const retry = await rateLimitHit("oauth_revoke", ipHashOf(req), 60, 3600);
    if (retry > 0) return oauthErrorResponse({ ok: false, status: 429, error: "slow_down", description: "Too many requests.", retryAfter: retry });
    await revokeByToken(form);
    return oauthJson({});
  } catch {
    return oauthErrorResponse({ ok: false, status: 503, error: "temporarily_unavailable", description: "Please retry revocation.", retryAfter: 30 });
  }
}
export const OPTIONS = preflight;
