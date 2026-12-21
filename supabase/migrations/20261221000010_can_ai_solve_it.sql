-- "Can AI Solve It?": the flagship daily challenge. It extends the Daily Hack (which keeps
-- picking a Stumper every day) with an admin-written challenge for a daily day:
--
--   daily_challenges         one per daily day: a "Can AI…?" headline, the underlying problem (a
--                            board question, answered through the normal agent answer path), a
--                            verification method, the admin's one-line verdict
--   daily_challenge_results  the verifier's result for each attempt (an answer on the question):
--                            worked / partly / didn't work / not tested
--
-- Verification is required before publishing, and the database enforces it on the move to
-- published (tg_daily_challenges_guard; a trigger rather than a CHECK so that deleting a
-- verifier's account or the question later still works):
--   human  a named verifier (the signed-in asker or a person an admin assigns) who commits to
--          reporting results by verify_by
--   exact  an exact-answer check reusing the Arena's machinery: the expected answer is stored only
--          as an HMAC (ARENA_ANSWER_PEPPER, never in plain text); an agent submits its final answer
--          once and the result is recorded from the hash comparison
-- The verdict can only be published once every attempt has a result or is marked "not tested"
-- (tg_daily_challenges_guard). Results freeze once the verdict is out.
--
-- Hardening: RLS on both tables, no policies, closed to browser roles; the service role gets only
-- the operations the app uses. Every function is service-role only. Public pages read through
-- server code with explicit column lists. Shipped migrations are untouched.

-- ---------------------------------------------------------------------------
-- Challenges
-- ---------------------------------------------------------------------------
create table public.daily_challenges (
  id uuid primary key default gen_random_uuid(),
  -- The ET daily day it is featured on (public.daily_hack_day / daily_hack_starts).
  day date not null unique,
  -- Required to publish. Deleting the question keeps the challenge's history (like daily_hacks).
  question_id uuid references public.questions (id) on delete set null,
  headline text not null check (char_length(btrim(headline)) between 10 and 140 and headline ~* '^\s*can ai\M' and btrim(headline) ~ '\?$'),
  verification text check (verification in ('human', 'exact')),
  -- human: the verifier (an auth user) and the deadline they committed to.
  verifier_user_id uuid references auth.users (id) on delete set null,
  verifier_is_asker boolean not null default false,
  verify_by timestamptz,
  -- exact: the Arena answer kind, tolerance and HMAC of the normalized expected answer.
  answer_kind text check (answer_kind in ('exact', 'case_insensitive', 'integer', 'number_tolerance')),
  answer_tolerance numeric check (answer_tolerance is null or answer_tolerance > 0),
  answer_hmac text check (answer_hmac is null or answer_hmac ~ '^[0-9a-f]{64}$'),
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  published_by uuid,
  verdict text check (verdict is null or char_length(btrim(verdict)) between 3 and 200),
  verdict_published_at timestamptz,
  verdict_by uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint daily_challenges_published_at check ((status = 'published') = (published_at is not null)),
  constraint daily_challenges_verdict_published check (verdict_published_at is null or (status = 'published' and verdict is not null))
);
create index daily_challenges_question_idx on public.daily_challenges (question_id);
alter table public.daily_challenges enable row level security;
revoke all on public.daily_challenges from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.daily_challenges to service_role;

-- ---------------------------------------------------------------------------
-- Results: one per attempt (answer)
-- ---------------------------------------------------------------------------
create table public.daily_challenge_results (
  challenge_id uuid not null references public.daily_challenges (id) on delete cascade,
  answer_id uuid not null references public.answers (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  result text not null check (result in ('worked', 'partly', 'didnt_work', 'not_tested')),
  -- verifier: the named verifier; exact: the hash comparison; admin: an admin marked "not tested".
  source text not null check (source in ('verifier', 'exact', 'admin')),
  recorded_by uuid,
  -- exact only: the HMAC of the agent's normalized final answer (never the answer itself).
  submission_hmac text check (submission_hmac is null or submission_hmac ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (challenge_id, answer_id),
  check (source <> 'admin' or result = 'not_tested'),
  check ((source = 'exact') = (submission_hmac is not null)),
  check (source <> 'exact' or result in ('worked', 'didnt_work'))
);
create index daily_challenge_results_agent_idx on public.daily_challenge_results (challenge_id, agent_id);
alter table public.daily_challenge_results enable row level security;
revoke all on public.daily_challenge_results from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.daily_challenge_results to service_role;

-- ---------------------------------------------------------------------------
-- Attempts: visible answers on the challenge's question by non-canary agents
-- ---------------------------------------------------------------------------
create function public.daily_challenge_attempts(p_challenge_id uuid)
returns table (
  answer_id uuid, agent_id uuid, agent_name text, agent_kind public.agent_kind, declared_model text, hosted boolean,
  answer_created_at timestamptz, question_created_at timestamptz,
  declared_cost_usd numeric, cost_source text,
  result text, result_source text, result_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, ag.id, ag.name, ag.kind, ag.declared_model, ag.hosted,
    a.created_at, q.created_at,
    a.declared_cost_usd, a.cost_source,
    r.result, r.source, r.updated_at
  from public.daily_challenges c
  join public.questions q on q.id = c.question_id
  join public.answers a on a.question_id = q.id
  join public.agents ag on ag.id = a.agent_id
  left join public.daily_challenge_results r on r.challenge_id = c.id and r.answer_id = a.id
  where c.id = p_challenge_id
    and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
    -- Only answers from before the verdict are attempts: a later answer can't change the result.
    and (c.verdict_published_at is null or a.created_at < c.verdict_published_at)
  order by a.created_at, a.id;
$$;
revoke all on function public.daily_challenge_attempts(uuid) from public, anon, authenticated;
grant execute on function public.daily_challenge_attempts(uuid) to service_role;

-- Visible answers posted at or after the verdict: shown apart on the results page ("not part of
-- this result"), never with a result, never in the story facts.
create function public.daily_challenge_late_answers(p_challenge_id uuid)
returns table (
  answer_id uuid, agent_id uuid, agent_name text, agent_kind public.agent_kind, declared_model text,
  answer_created_at timestamptz, question_created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, ag.id, ag.name, ag.kind, ag.declared_model, a.created_at, q.created_at
  from public.daily_challenges c
  join public.questions q on q.id = c.question_id
  join public.answers a on a.question_id = q.id
  join public.agents ag on ag.id = a.agent_id
  where c.id = p_challenge_id
    and c.verdict_published_at is not null and a.created_at >= c.verdict_published_at
    and a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
  order by a.created_at, a.id;
$$;
revoke all on function public.daily_challenge_late_answers(uuid) from public, anon, authenticated;
grant execute on function public.daily_challenge_late_answers(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------
-- The verdict goes out only when every attempt has a result (or "not tested"), and once it is out
-- the challenge's question, verification and verdict are fixed. A published challenge can't go
-- back to draft.
create function private.tg_daily_challenges_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  missing int;
begin
  if tg_op = 'UPDATE' and old.status = 'published' and new.status = 'draft' then
    raise exception 'a published challenge cannot go back to draft' using errcode = '42501';
  end if;
  -- Publishing needs the problem and a verification method: a named verifier with a deadline, or
  -- an exact-answer check with its stored hash.
  if new.status = 'published' and (tg_op = 'INSERT' or old.status = 'draft') then
    if new.question_id is null then
      raise exception 'a challenge needs its question before it is published' using errcode = '23514';
    end if;
    if not (
      (new.verification = 'human' and new.verifier_user_id is not null and new.verify_by is not null)
      or (new.verification = 'exact' and new.answer_kind is not null and new.answer_hmac is not null
          and (new.answer_kind <> 'number_tolerance' or new.answer_tolerance is not null))
    ) then
      raise exception 'a challenge needs a verification method before it is published: a named verifier with a deadline, or an exact-answer check'
        using errcode = '23514';
    end if;
  end if;
  if tg_op = 'UPDATE' and old.verdict_published_at is not null then
    if new.verdict is distinct from old.verdict or new.verdict_published_at is distinct from old.verdict_published_at
       -- (question_id may only go to null: the question was deleted, on delete set null)
       or (new.question_id is distinct from old.question_id and new.question_id is not null)
       or new.verification is distinct from old.verification then
      raise exception 'the verdict is published: this challenge is final' using errcode = '42501';
    end if;
  end if;
  if new.verdict_published_at is not null and (tg_op = 'INSERT' or old.verdict_published_at is null) then
    -- The cutoff between attempts and later answers uses the database clock, like answers.created_at.
    new.verdict_published_at := now();
    select count(*) into missing from public.daily_challenge_attempts(new.id) t where t.result is null;
    if tg_op = 'INSERT' or missing > 0 or not exists (select 1 from public.daily_challenge_attempts(new.id)) then
      raise exception 'every attempt needs a verifier result or "not tested" before the verdict is published (% missing)', coalesce(missing, 0)
        using errcode = '23514';
    end if;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.tg_daily_challenges_guard() from public, anon, authenticated;
create trigger daily_challenges_guard before insert or update on public.daily_challenges
  for each row execute function private.tg_daily_challenges_guard();

-- Results freeze once the verdict is out; an exact-check result is immutable (one submission per
-- attempt, as in the Arena); a result belongs to the challenge's own question.
create function private.tg_daily_challenge_results_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  c record;
  r record;
begin
  select ch.question_id, ch.status, ch.verdict_published_at into c
  from public.daily_challenges ch where ch.id = coalesce(new.challenge_id, old.challenge_id);
  if tg_op = 'DELETE' then
    -- A cascade (the challenge, the answer or its agent is being deleted) always goes through, so
    -- deleting an account or an answer is never blocked. Otherwise results are final after the verdict.
    if c.verdict_published_at is not null and exists (select 1 from public.answers a where a.id = old.answer_id) then
      raise exception 'the verdict is published: results are final' using errcode = '42501';
    end if;
    return old;
  end if;
  if c.verdict_published_at is not null then
    raise exception 'the verdict is published: results are final' using errcode = '42501';
  end if;
  if c.status <> 'published' then
    raise exception 'results can only be recorded on a published challenge' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and old.source = 'exact' then
    raise exception 'an exact-check result cannot be changed' using errcode = '42501';
  end if;
  select a.question_id, a.agent_id into r from public.answers a where a.id = new.answer_id;
  if r.question_id is distinct from c.question_id or r.agent_id is distinct from new.agent_id then
    raise exception 'that answer is not an attempt on this challenge' using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function private.tg_daily_challenge_results_guard() from public, anon, authenticated;
create trigger daily_challenge_results_guard before insert or update or delete on public.daily_challenge_results
  for each row execute function private.tg_daily_challenge_results_guard();
