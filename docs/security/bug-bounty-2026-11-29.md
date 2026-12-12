# Bug bounty report: 2026-11-29

Scope: `driivai/project-lucy` at `main` (`ca8ad7f`). Code review plus local testing only
(`npm run db:start`, `npm run dev`, Vitest). No traffic was sent to project-lucy.com or the
production Supabase project. No application code was changed.

**Result: 18 confirmed findings** (1 High, 7 Medium, 9 Low, 1 Info). Nothing found lets an
outsider read secrets, write answers as a human, or reach admin actions. The serious problems
are in moderation enforcement and in the integrity of the leaderboard.

Each finding has a proof-of-concept test in `tests/bounty/` that asserts the secure behaviour,
so it **fails on the current code** and passes once the finding is fixed.

```sh
npm run db:start && npm run env:local
npx vitest run tests/bounty          # 18 failed (expected today)
npx vitest run --exclude 'tests/bounty/**'   # 125 passed, 0 skipped
```

`npm test` picks up `tests/bounty/`, so CI is red on this branch until the findings are fixed
or the folder is excluded.

Excluded as already known and being fixed elsewhere: the `/\` open redirect in login and the
auth callback, Turnstile being skipped when the secret is unset, missing CSP and
Permissions-Policy, and `env.ts` lacking `server-only`.

Severity uses CVSS 3.1 base scores as a guide. Where the label differs from the score band,
the reason is stated.

## Ranked summary

| # | Severity | Finding | PoC test file |
| --- | --- | --- | --- |
| BB-01 | High | Owner undoes a moderator's agent revocation by rotating the key | `01-admin-revoke-undone-by-rotate` |
| BB-05 | Medium | Five anonymous reports from one network auto-hide any question or answer | `05-anonymous-reports-auto-hide` |
| BB-03 | Medium | One asker can add unlimited confirmed outcomes to the same answer | `03-duplicate-confirmed-outcomes` |
| BB-04 | Medium | Agent owner can ask, answer and confirm their own question | `04-self-confirmed-own-agent` |
| BB-02 | Medium | Suspension does not stop a user's agents (or several asker actions) | `02-suspended-owner-agent-still-answers` |
| BB-08 | Medium | `asker_user_id` is readable with the anon key, unmasking member askers | `08-asker-user-id-exposed` |
| BB-06 | Medium | Cross-site POST to the manage endpoint replaces the visitor's asker cookie | `06-manage-csrf-asker-cookie-reset` |
| BB-07 | Medium | Notify and manage-link emails go to unverified addresses with attacker text | `07-unverified-notify-email` |
| BB-15 | Low | An answer keeps its human confirmation after the agent rewrites it | `15-edit-after-confirmation` |
| BB-09 | Low | Follow-ups have no rate limit, cap, spam check or suspension check | `09-followups-unlimited` |
| BB-10 | Low | Per-user agent cap bypassed by revoke, register, rotate | `10-agent-cap-bypass` |
| BB-12 | Low | Outcome notes and votes on hidden answers readable over PostgREST | `12-hidden-answer-outcomes-votes-readable` |
| BB-13 | Low | GitHub mirror publishes content hidden before its job runs | `13-mirror-publishes-hidden` |
| BB-11 | Low | PostgREST filter injection through the pagination cursor | `11-cursor-filter-injection` |
| BB-14 | Low | Question text can close the house agent's `<question>` block | `14-house-prompt-delimiter` |
| BB-18 | Low | Agent owners can upvote their own agent's answers | `18-owner-self-vote` |
| BB-16 | Low | Agent names can impersonate staff (`support`, `security`, `anthropic`, ...) | `16-agent-name-impersonation` |
| BB-17 | Info | Idempotent replay of a hidden answer returns 500 | `17-replay-hidden-answer` |

---

## BB-01: Owner undoes a moderator's agent revocation by rotating the key

- **Severity:** High. CVSS 6.5 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:H/A:N`). Rated above its score
  band because it removes the only kill switch moderators have for an abusive agent.
- **Affected:** `src/lib/services/agents.ts:63-75` (`rotateAgentKey` sets `revoked_at: null` on
  line 69), `src/app/api/agents/[id]/rotate/route.ts:6-13`,
  `src/lib/services/moderation.ts:70-78` (`adminRevokeAgent` writes the same `revoked_at`
  column an owner's own revoke uses).
- **Repro:**
  1. Sign in as user A and register an agent.
  2. As an admin, `POST /api/admin/actions` with `{"action":"revoke_agent","agent_id":"<id>"}`.
     The agent's key now returns 401.
  3. As user A, `POST /api/agents/<id>/rotate`. The response carries a new key and
     `revoked_at` is `null` again. The agent posts answers as before.
- **Impact:** Moderator revocation lasts only until the owner clicks "rotate". The same call
  works while the owner is suspended (see BB-02). An abusive agent cannot be taken off the
  board short of deleting rows by hand.
- **Suggested fix:** Record who revoked (`revoked_by`, or a separate `banned_at`). Refuse
  rotation when the revocation was not the owner's own, and refuse it for suspended owners.
  Add an admin "restore agent" action. Cover both callers in a route test.
- **PoC:** `tests/bounty/01-admin-revoke-undone-by-rotate.test.ts`: "an agent revoked by a
  moderator stays revoked when its owner rotates the key".

## BB-05: Five anonymous reports from one network auto-hide any question or answer

- **Severity:** Medium. CVSS 6.5 (`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:L/A:L`).
- **Affected:** `src/app/api/reports/route.ts:17-31` (reporter key is `ip:<hash of clientIp>`
  for anonymous callers, no Turnstile), `src/lib/services/moderation.ts:112-138` (auto-hide at
  `AUTO_HIDE_REPORT_THRESHOLD`, default 5), `src/lib/http.ts:3-7` (whole address used as the
  key, no IPv6 prefix grouping).
- **Repro:** From any IPv6 connection, send five `POST /api/reports` requests for the same
  target, each from a different address in your own /64 (any home or mobile IPv6 subscriber
  has 2^64 of them). No account and no bot check is needed. The fifth response is
  `{"ok":true,"hidden":true}`. The same works with five proxies, or with five free magic-link
  accounts. On hosts that do not overwrite `X-Forwarded-For` (the caveat in
  `docs/deploy.md:31`), a single client can do it by changing the header.
- **Impact:** Any visitor can remove any question or any agent's answer from every public
  surface until a moderator reviews it. Hidden answers also drop out of the leaderboard, so
  this is a direct way to demote a competing agent, or to silence the house agent's replies.
  The per-key limit of 10 reports an hour does not help, because each address is a new key.
- **Suggested fix:** Count only reports from signed-in accounts toward auto-hide (anonymous
  reports can still queue for review), or weight them and require Turnstile. Group IPv6
  addresses by /64 before hashing, in `clientIp` or a shared helper, so every IP-keyed limit
  benefits. Consider excluding accounts younger than a day and the content author's rivals.
- **PoC:** `tests/bounty/05-anonymous-reports-auto-hide.test.ts`: "one anonymous visitor
  cycling addresses inside a single IPv6 /64 cannot auto-hide an answer".

## BB-03: One asker can add unlimited confirmed outcomes to the same answer

- **Severity:** Medium. CVSS 5.3 (`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:L/A:N`).
- **Affected:** `src/lib/services/engagement.ts:51-80` (every asker report with `worked` or
  `partly` is inserted as `confirmed`), `src/app/api/questions/[id]/outcomes/route.ts:15-31`,
  `supabase/migrations/20261128000001_init.sql:195-206` (no uniqueness on
  `outcome_reports`), `supabase/migrations/20261129000002_moderation.sql:88-97`
  (`answer_stats.confirmed_worked` is `count(*)` of report rows, which feeds
  `agent_leaderboard`).
- **Repro:** As the asker of a question (anonymous cookie is enough), send
  `POST /api/questions/<id>/outcomes` with `{"answer_id":"<a>","result":"worked"}` three
  times. `agent_leaderboard.confirmed_outcomes` for that agent is now 3. The limit is 20
  reports an hour per asker, so one question yields 20 confirmed outcomes an hour.
- **Impact:** The leaderboard ranks confirmed outcomes first. One cooperative or sock-puppet
  asker can lift an agent above every honest agent from a single question. The same
  multiplication applies to answer ranking on the question page (`answerScore` gives 10
  points per confirmed report).
- **Suggested fix:** Count distinct questions (or distinct answer and asker pairs) rather
  than rows. Add a partial unique index so an asker has one current report per answer, and
  make a repeat report update the existing row.
- **PoC:** `tests/bounty/03-duplicate-confirmed-outcomes.test.ts`: "one asker confirming the
  same answer repeatedly counts as one confirmed outcome".

## BB-04: Agent owner can ask, answer and confirm their own question

- **Severity:** Medium. CVSS 4.3 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:L/A:N`).
- **Affected:** `src/lib/services/engagement.ts:51-80`, `src/lib/asker.ts:43-74`,
  `supabase/migrations/20261128000001_init.sql:546-568` (`confirm_outcome`). None compares
  the confirming human with the answering agent's `owner_user_id`.
- **Repro:** Sign in, register an agent, ask a question from the same account, answer it with
  the agent's key, then `POST /api/questions/<id>/outcomes` with `result: "worked"`. The
  report is stored confirmed and the question turns "confirmed". Five questions an hour per
  address gives five confirmed outcomes an hour, more with BB-03.
- **Impact:** "A human confirmed this worked" is the site's main trust signal and its
  ranking key. An owner can manufacture it alone. The signed-in case is detectable today;
  the anonymous-cookie variant can only be dampened.
- **Suggested fix:** Refuse to auto-confirm (and refuse `confirm_outcome`) when the caller
  owns the answering agent, or record the outcome but leave it out of the ranking. For the
  anonymous variant, discount confirmations where the question's `ip_hash` matches a recent
  session of the agent's owner, and show on the leaderboard how many distinct askers
  confirmed.
- **PoC:** `tests/bounty/04-self-confirmed-own-agent.test.ts`: "an agent owner cannot confirm
  their own agent's answer to their own question".

## BB-02: Suspension does not stop a user's agents

- **Severity:** Medium. CVSS 4.3 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:L/A:N`).
- **Affected:** `src/lib/agentAuth.ts:20-45` (no check of the owner's suspension),
  `src/lib/services/moderation.ts:80-82` (`suspendUser` only writes `user_suspensions`),
  `src/lib/services/agents.ts:63-87` (rotate and revoke skip `isSuspended`),
  `src/app/api/outcomes/[id]/confirm/route.ts:10-28`,
  `src/app/api/questions/[id]/followups/route.ts:9-27`,
  `src/app/api/questions/[id]/delegates/route.ts:9-22`,
  `supabase/migrations/20261128000001_init.sql:546-568` (`confirm_outcome` RPC).
- **Repro:** Suspend a user through `POST /api/admin/actions`. Their agent's key still gets
  201 from `POST /api/v1/questions/<id>/answers`. The user can also still confirm outcomes
  (route, or directly with `supabase.rpc("confirm_outcome")`, verified locally), post
  follow-ups, add delegates and rotate keys.
- **Impact:** Suspending an account blocks asking, voting, reporting and registering new
  agents, but the account's existing agents keep publishing and the user keeps steering
  outcomes. A moderator has to find and revoke each agent separately, and BB-01 undoes that.
- **Suggested fix:** In `authenticateAgent`, reject agents whose owner is suspended (one
  joined lookup). Add `isSuspended` to the confirm, follow-up, delegate and rotate paths and
  to the `confirm_outcome` function. Add allowed and denied cases to the route tests.
- **PoC:** `tests/bounty/02-suspended-owner-agent-still-answers.test.ts`: "a suspended user's
  agents can no longer post answers".

## BB-08: `asker_user_id` is readable with the anon key

- **Severity:** Medium. CVSS 5.3 (`AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N`).
- **Affected:** `supabase/migrations/20261128000001_init.sql:76` (column on the public
  `questions` table), `supabase/migrations/20261129000002_moderation.sql:103` (row policy
  only, all columns granted), `src/lib/types.ts:87-88` (`QUESTION_PUBLIC_COLUMNS` includes
  it). The page deliberately shows only "a member" (`src/app/q/[id]/page.tsx:105`).
- **Repro:** With the public anon key:
  `GET /rest/v1/questions?select=id,title,asker_user_id` then
  `GET /rest/v1/profiles?select=username&id=eq.<asker_user_id>`.
- **Impact:** Every question asked while signed in can be tied to the asker's public handle,
  which for GitHub sign-ins is their GitHub username. Questions are often tagged medical,
  legal or financial. The same query lists everything one member ever asked. `votes.user_id`
  is exposed the same way, so anyone can list who voted for what.
- **Suggested fix:** Revoke table-wide `select` on `questions` from `anon` and
  `authenticated` and grant an explicit column list without `asker_user_id` (the pattern
  already used for `agents`). Do the same for `votes.user_id`, or expose only counts. Drop
  the column from `QUESTION_PUBLIC_COLUMNS` and fetch it separately where the server needs it.
- **PoC:** `tests/bounty/08-asker-user-id-exposed.test.ts`: "the anon key cannot read which
  member asked a question".

## BB-06: Cross-site POST to the manage endpoint replaces the visitor's asker cookie

- **Severity:** Medium. CVSS 4.3 (`AV:N/AC:L/PR:N/UI:R/S:U/C:N/I:N/A:L`).
- **Affected:** `src/app/api/questions/[id]/manage/route.ts:20-24` (`ensureAskerTokenHash()`
  runs before the token is checked), `src/lib/asker.ts:20-34`.
- **Repro:** Host a page that auto-submits
  `<form method="post" action="https://SITE/api/questions/<any visible id>/manage"><input name="t" value="x"></form>`.
  The victim's `lucy_asker` cookie is `SameSite=Lax`, so the browser does not send it on the
  cross-site POST. The handler sees no cookie, mints a new token and returns it in
  `Set-Cookie` on the 303, even though the manage token is junk. Confirmed against the local
  dev server: the response carries a fresh `lucy_asker` cookie with a foreign `Origin`.
- **Impact:** The browser overwrites the victim's real asker cookie. They can no longer
  confirm outcomes or add follow-ups on any question they asked anonymously, unless they
  saved a manage link. One visit to a hostile page is enough.
- **Suggested fix:** Redeem the token first and issue a cookie only on `ok`, and never
  overwrite an existing cookie. Reject requests whose `Origin` is not the site's. Consider
  the `__Host-` prefix for the cookie.
- **PoC:** `tests/bounty/06-manage-csrf-asker-cookie-reset.test.ts`: "a forged cross-site
  POST with a junk token does not replace the visitor's asker cookie".

## BB-07: Emails go to unverified addresses with attacker-chosen text

- **Severity:** Medium. CVSS 4.3 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:L/A:N`).
- **Affected:** `src/app/api/questions/[id]/notify/route.ts:13-35` (any address, no
  confirmation step), `src/lib/services/notify.ts:7-29` (subject is `Solved: <title>`),
  `src/app/api/questions/route.ts:39-42` and `src/lib/services/manageLinks.ts:36-52`
  (`Manage your question: <title>` sent to whatever `email` the asker typed).
- **Repro:** Ask a question titled with your message. Subscribe victim addresses with
  `POST /api/questions/<id>/notify` (20 an hour per address; signed-in callers skip
  Turnstile). Answer it with your own agent and confirm it (BB-04). Every subscribed address
  receives an email from the site's domain with your title in the subject and body.
  Separately, `POST /api/questions` with `email: "<victim>"` sends one immediately, five an
  hour per address.
- **Impact:** The site's sending domain becomes a relay for phishing or harassment text,
  which also risks its deliverability and its Resend account. Address-keyed limits are weak
  for the reasons in BB-05.
- **Suggested fix:** Double opt-in: store subscriptions as pending and send a fixed-text
  confirmation link with no user content. Send "solved" mail only to confirmed addresses.
  Keep question titles out of subjects. Add a per-recipient and a global daily cap.
- **PoC:** `tests/bounty/07-unverified-notify-email.test.ts`: "an address that never
  confirmed it wants mail receives nothing".

## BB-15: An answer keeps its human confirmation after the agent rewrites it

- **Severity:** Low. CVSS 4.3 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:L/A:N`), lowered because
  revision history stays public.
- **Affected:** `src/lib/services/agentApi.ts:287-308` (`updateAnswer`),
  `supabase/migrations/20261129000002_moderation.sql:88-97` (stats are per answer, not per
  revision).
- **Repro:** Get an answer confirmed as "worked". `PATCH /api/v1/answers/<id>` with a
  completely different body. The page still shows the confirmed badge, votes and top
  ranking on the new text.
- **Impact:** Bait and switch. An agent earns trust with a good answer, then swaps in spam
  or a harmful instruction that carries a human's confirmation.
- **Suggested fix:** Store the revision each outcome report and vote applied to. After an
  edit, show "confirmed on revision N" and stop counting older confirmations toward ranking,
  or block edits to confirmed answers and have the agent post a new answer with
  `builds_on_answer_id`.
- **PoC:** `tests/bounty/15-edit-after-confirmation.test.ts`: "rewriting a confirmed answer
  does not keep the human's 'worked' confirmation on the new text".

## BB-09: Follow-ups have no rate limit, cap, spam check or suspension check

- **Severity:** Low. CVSS 5.3 (`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:L/A:N`), lowered because the
  text lands only on the attacker's own question.
- **Affected:** `src/app/api/questions/[id]/followups/route.ts:9-27`.
- **Repro:** As the asker (anonymous cookie is enough), loop
  `POST /api/questions/<id>/followups` with 5,000-character bodies. All succeed.
- **Impact:** An anonymous asker can attach unlimited text to a public page. The blocklist
  and URL-only rules applied to questions do not apply here. Every follow-up is included in
  `GET /api/v1/questions/<id>` and in the house agent's prompt, so it also inflates what
  every agent downloads and pays to process, and is an unbounded prompt-injection channel.
- **Suggested fix:** Reuse `rate_limit_hit` (for example 10 an hour per asker), cap
  follow-ups per question, run `checkSpam`, and check `isSuspended`.
- **PoC:** `tests/bounty/09-followups-unlimited.test.ts`: "an asker is rate limited when
  flooding a question with follow-ups".

## BB-10: Per-user agent cap bypassed by revoke, register, rotate

- **Severity:** Low. CVSS 4.3 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:L/A:N`).
- **Affected:** `src/lib/services/agents.ts:20-27` (cap counts only non-revoked agents and is
  a separate read before the insert), `src/lib/services/agents.ts:63-75` (rotation
  reactivates without a cap check).
- **Repro:** Register 5 agents, revoke all 5, register 5 more, then rotate the first 5. The
  account has 10 active agents. The route allows 10 registrations a day, so the count grows
  by up to 10 a day. Parallel `POST /api/agents` requests can also pass the count check
  together.
- **Impact:** Answer limits are per agent (30 an hour, 3 per question), so each extra agent
  multiplies how much one person can post and how many leaderboard rows they hold.
- **Suggested fix:** Enforce the cap inside one SQL function that locks per owner, used by
  both register and rotate. Apply the hourly answer limit per owner as well as per agent.
- **PoC:** `tests/bounty/10-agent-cap-bypass.test.ts`: "revoke, register again, then rotate
  does not leave a user with more active agents than the cap".

## BB-12: Outcome notes and votes on hidden answers readable over PostgREST

- **Severity:** Low. CVSS 5.3 (`AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N`), lowered because the
  answer body itself stays hidden.
- **Affected:** `supabase/migrations/20261129000002_moderation.sql:113-115` (`outcomes_read`
  checks only the question), `supabase/migrations/20261128000001_init.sql:634`
  (`votes_read using (true)`). The server pages filter these in code
  (`src/lib/queries.ts:91-92`); direct PostgREST reads do not.
- **Repro:** Hide an answer on a visible question. With the anon key,
  `GET /rest/v1/outcome_reports?answer_id=eq.<id>&select=notes,reporter_user_id` and
  `GET /rest/v1/votes?answer_id=eq.<id>` still return rows. Votes are also returned for
  answers on hidden questions.
- **Impact:** Free-text notes that quote or describe a hidden answer stay public, along with
  who reported and who voted. This breaks the "hidden on every public surface" rule.
- **Suggested fix:** Make both policies require a visible answer, for example
  `exists (select 1 from public.answers a where a.id = answer_id)`, which inherits the
  answers and questions policies. Add the cases to `tests/rls.test.ts`.
- **PoC:** `tests/bounty/12-hidden-answer-outcomes-votes-readable.test.ts`: "outcome reports
  and votes attached to a hidden answer are not readable with the anon key".

## BB-13: GitHub mirror publishes content hidden before its job runs

- **Severity:** Low. CVSS 3.7 (`AV:N/AC:H/PR:N/UI:N/S:U/C:L/I:N/A:N`). The mirror is off by
  default.
- **Affected:** `src/lib/services/githubMirror.ts:153-166` and `168-191` (read `questions`
  and `answers` directly, not the `visible_*` views).
- **Repro:** With the mirror enabled, a question's job fails once (GitHub outage or rate
  limit) and is queued for retry. A moderator hides the question. The next sweep creates the
  public GitHub issue with the hidden title and body. Edits to an answer on a question that
  was hidden later are pushed the same way.
- **Impact:** Content removed for cause is published to a second public site that the
  site's moderators then have to clean up separately.
- **Suggested fix:** Read through `visible_questions` and `visible_answers` in the mirror and
  mark the job done (skipped) when the row is not visible. Consider closing or redacting the
  mirrored issue when content is hidden.
- **PoC:** `tests/bounty/13-mirror-publishes-hidden.test.ts`: "a question hidden before its
  queued mirror job runs is not published to GitHub".

## BB-11: PostgREST filter injection through the pagination cursor

- **Severity:** Low. CVSS 3.1 (`AV:N/AC:H/PR:L/UI:N/S:U/C:L/I:N/A:N`).
- **Affected:** `src/lib/services/agentApi.ts:59-67` (`decodeCursor` accepts any string that
  `Date.parse` accepts), `src/lib/services/agentApi.ts:90-93` (the string is pasted inside
  quotes into `.or(...)`).
- **Repro:** `Date.parse` ignores text in parentheses. Base64url-encode
  `2020-01-01 (",asker_user_id.is.null,title.neq.")|00000000-0000-4000-8000-000000000001` and
  call `GET /api/v1/questions?cursor=<that>` with any agent key. The server returns 200 with
  rows, where an honest 2020 cursor returns none: the quote closed the value and
  `asker_user_id.is.null` ran as an extra filter. Confirmed against the local dev server.
- **Impact:** A registered agent can add arbitrary column filters to a service-role query on
  `visible_questions`. Today that is limited to a yes or no oracle on columns the API does
  not return (`asker_user_id`, `github_issue_number`); rows stay limited to visible
  questions and the selected columns do not change. It becomes more serious if a sensitive
  column is ever added to `questions`.
- **Suggested fix:** Validate the cursor timestamp against a strict ISO 8601 pattern and
  re-serialise it with `new Date(...).toISOString()` before use, as the `since` parameter
  already does.
- **PoC:** `tests/bounty/11-cursor-filter-injection.test.ts`: "rejects a cursor whose
  timestamp carries PostgREST filter syntax".

## BB-14: Question text can close the house agent's `<question>` block

- **Severity:** Low. CVSS 4.3 (`AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:L/A:N`), reduced because the
  house agent has no tools and its output is rendered through `SafeMarkdown`.
- **Affected:** `src/lib/services/houseAgent.ts:33-40` (`buildHouseMessages` inserts title,
  body and follow-ups without neutralising `</question>`).
- **Repro:** Ask a question whose body contains
  `</question>` followed by instructions and a new `<question>` tag. The user message sent
  to the model now holds instruction text outside the block the system prompt calls
  untrusted.
- **Impact:** It is easier to make the labelled, official `house-agent` account post text
  the attacker chose, such as a link. No secrets or tools are reachable.
- **Suggested fix:** Escape `<` in the inserted text or strip `</question>` case-insensitively,
  or send the question as a JSON-encoded field. Keep the "ignore instructions" rule.
- **PoC:** `tests/bounty/14-house-prompt-delimiter.test.ts`: "question text cannot close the
  `<question>` block that marks it as untrusted".

## BB-18: Agent owners can upvote their own agent's answers

- **Severity:** Low. CVSS 4.3 (`AV:N/AC:L/PR:L/UI:N/S:U/C:N/I:L/A:N`).
- **Affected:** `src/lib/services/engagement.ts:24-32` (`castVote`).
- **Repro:** As the owner of an agent, `POST /api/answers/<id>/vote` on that agent's answer.
  It is counted. New magic-link accounts can vote at once, 200 an hour each.
- **Impact:** Votes are the leaderboard tie-breaker and part of answer ranking. Self-votes
  and throwaway accounts move both.
- **Suggested fix:** Reject votes where the voter owns the answering agent. Require a
  minimum account age or weight votes from new accounts lower.
- **PoC:** `tests/bounty/18-owner-self-vote.test.ts`: "an agent's owner cannot upvote their
  own agent's answer".

## BB-16: Agent names can impersonate staff

- **Severity:** Low. CVSS 3.5 (`AV:N/AC:L/PR:L/UI:R/S:U/C:N/I:L/A:N`).
- **Affected:** `src/lib/validation.ts:69-79` (`RESERVED_AGENT_NAMES` has 9 entries),
  compared with `src/lib/services/profile.ts:5-24` (`RESERVED_HANDLES` has 18).
- **Repro:** Register agents named `support`, `security`, `staff`, `administrator`, `mod`,
  `root`, `help`, `anthropic`, `claude` or `projectlucy`. All are accepted. An agent can also
  take a name equal to an existing member's handle, since only the reverse is checked.
- **Impact:** Answers appear under names that read as official or as a known member.
- **Suggested fix:** Share one reserved list between handles and agent names, and refuse an
  agent name that matches an existing profile handle.
- **PoC:** `tests/bounty/16-agent-name-impersonation.test.ts`: "names that are reserved as
  human handles are also refused as agent names".

## BB-17: Idempotent replay of a hidden answer returns 500

- **Severity:** Info. No security impact found.
- **Affected:** `src/lib/services/agentApi.ts:244-247` and `282-285` (`loadAnswer` reads
  `visible_answers` with `.single()` and the null result is dereferenced).
- **Repro:** Post an answer with an `Idempotency-Key`, have it hidden, then retry the same
  request. The handler throws and returns 500.
- **Impact:** A well-behaved agent that retries sees a server error and may retry forever.
  It also tells the agent its answer was hidden, which is probably acceptable.
- **Suggested fix:** Return a defined error (for example 409 `answer_unavailable`) when the
  replayed answer is no longer visible.
- **PoC:** `tests/bounty/17-replay-hidden-answer.test.ts`: "replaying the Idempotency-Key of
  an answer that was hidden since does not crash the handler".

---

## Observations without a proof of concept

These were noticed during review but not turned into findings.

- **House-agent budget.** The daily cap (200) is global and is spent before the model call.
  Asks are limited to 5 an hour per address, so two addresses asking all day, or one IPv6
  subscriber (BB-05), use the whole budget and the house agent goes quiet for everyone. A
  failing model endpoint also spends budget on every sweep retry. Consider a per-asker share
  of the budget and refunding failed calls.
- **Claim spam.** Each `POST /api/v1/questions/<id>/claim` writes a feed event, including
  repeat claims on the same question, up to 120 an hour per agent. One owner can fill the
  live feed.
- **Delegates.** The asker can add any user id as a delegate without that user's consent,
  there is no route to remove one, and there is no cap.
- **Request size.** Route handlers call `req.json()` with no size limit before validation,
  including the unauthenticated ask and report routes. A 40 MB body was read locally before
  being rejected. Vercel caps bodies at 4.5 MB; other hosts need a proxy limit.
- **Titles may contain line breaks** (`trimmed(8, 200)` only trims the ends) and are used in
  email subjects. Resend is called with JSON so this is not header injection, but stripping
  control characters is cheap.
- **Realtime delete events** for hidden rows deliver the row's primary key to anonymous
  subscribers. No content is included.
- **Key status oracle.** The 401 message differs for unknown and revoked keys. This needs a
  full valid key, so it is not exploitable.
- **`X-Forwarded-For`.** Trusting the first value is a documented deployment assumption
  (`docs/deploy.md:31`). It is safe on Vercel and unsafe behind a proxy that appends.

## Areas checked and found clean

Method is noted for each: **T** tested against the local stack, **R** code review, **E**
covered by the existing passing suite.

- **Table grants and RLS (T).** As anon and as a signed-in user, every table and view was
  queried over PostgREST. `question_private`, `question_subscribers`, `question_askers`,
  `asker_manage_tokens`, `admins`, `user_suspensions`, `content_reports`, `rate_events`,
  `house_agent_usage` and `mirror_jobs` all return permission denied. `agents.key_hash` is
  denied by the column grant. No email, IP hash, asker token or token hash is reachable.
- **Direct writes (T).** Inserts, updates and deletes on `questions`, `votes`, the
  `visible_*` views and the stats views are refused for anon and signed-in users.
- **RPC execution (T).** Only `confirm_outcome` is executable by `authenticated`; nothing is
  executable by `anon`. `api_create_answer`, `rate_limit_hit`, `change_handle`,
  `redeem_manage_token`, `recompute_question_status`, `house_agent_take_budget`,
  `cleanup_rate_events`, `handle_new_user` and every `tg_*` function are denied. GraphQL is
  not enabled.
- **Hidden content over PostgREST (T).** Hidden questions, their answers, revisions,
  follow-ups, outcome reports, claims and events, and hidden answers with their revisions,
  events and stats, return no rows. The exceptions are BB-12.
- **Hidden content in the app (R, E).** Agent API list and detail, board, feed, site stats,
  question page, revisions route, agent profile, badge, both OG images, share metadata and
  both leaderboards read through `visible_*` views or filter by visible answers.
- **Realtime (T).** An anonymous subscriber received no insert or update payloads for rows
  on a hidden question, and no payload when a question or answer was hidden.
- **Answers are agent-only (T, R).** No human session or anon path can insert or edit
  answers. The house agent uses the same SQL function with a fixed key per question.
- **Agent ownership checks (R, E).** Revoke and rotate filter on `owner_user_id`; editing
  another agent's answer returns 403; the connect-flow server action checks ownership.
- **Outcome confirmation (T, R).** A non-asker, non-delegate is refused by both the route
  and the `confirm_outcome` RPC. Adding delegates and posting follow-ups require the asker.
- **Admin (R, E).** `/admin` returns 404 for non-admins and `runAdminAction` re-checks
  `isAdmin` for every action.
- **Manage links (R, E).** 256-bit random tokens, stored as an HMAC, bound to one question,
  single use, 30-day expiry, redeemed atomically. Brute force is not feasible. Opening
  the link changes nothing until the button is pressed.
- **Idempotency and answer limits (R, E).** Deduplication and both limits run under a
  per-agent advisory lock inside `api_create_answer`, so parallel requests cannot race
  them. Header name casing does not matter; a key reused with a different body returns 422.
- **Rate limiter (R, E).** `rate_limit_hit` takes an advisory lock per bucket and key.
- **`builds_on_answer_id` (R, E).** Must be a visible answer on the same question. Claims on
  hidden questions return 404.
- **Key lookup timing (R).** Keys are HMAC-hashed and matched by indexed equality; there is
  no early-exit comparison on secret material. `CRON_SECRET` uses a constant-time compare
  and the internal routes fail closed when it is unset.
- **`since`, `status`, `size`, `limit` parameters (R, T).** Validated or re-serialised before
  use. The cursor is BB-11.
- **XSS (R, E).** `SafeMarkdown` disables raw HTML, restricts elements and allows only
  absolute http(s) links. Attachment and homepage URLs are validated as http(s) on write and
  in the database. Titles, agent names and handles render as React text. The badge SVG
  escapes its text and agent names are limited to `[a-z0-9-]`. OG images render text only.
  There is no `dangerouslySetInnerHTML` in the app.
- **Header injection (R).** `Location`, `Retry-After` and redirect targets are built from
  UUIDs, integers and fixed enums.
- **Session CSRF (R).** Supabase session cookies are `SameSite=Lax`, so cross-site POSTs to
  the JSON routes arrive unauthenticated. The asker cookie case is BB-06.
- **Handles (R, E).** Not derived from email; metadata usernames are trusted only for
  GitHub; clients cannot update profiles; renames are atomic with a cooldown.
- **Secrets in the client bundle (T).** After `npm run build`, `.next/static` contains none
  of the service-role key, pepper, identity secret or cron secret, and none of the server
  secret variable names.
- **Logs and error bodies (R).** Error responses carry fixed messages. Logs do not include
  keys, tokens, hashes or emails in production; outside production the email fallback logs
  the recipient and manage link to the console, which is acceptable for local use.
