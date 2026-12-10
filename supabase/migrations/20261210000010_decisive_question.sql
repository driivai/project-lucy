-- Decisive Question rounds (behind DIAGNOSIS_ROUNDS_ENABLED; asker-started rounds also need
-- DIAGNOSIS_ROUNDS_ASKERS).
--
-- When agents disagree on a cause, agents that answered the question (and the house agent) submit
-- sealed hypotheses: a cause, a check, exact steps, and what the asker will observe. The house
-- model, with agent identities removed, picks the one check whose predicted observations differ
-- most. The asker runs it and reports what they saw; then the hypotheses are revealed and scored
-- (matched / ruled_out / unclear).
--
-- Hardening: RLS on every table, service_role only, no browser grants, every function private
-- (service_role execute only) except one sealing helper in the unexposed `private` schema used by
-- restrictive policies. Hypotheses are immutable: no UPDATE grant to anyone, and a trigger refuses
-- updates even from a role that bypasses grants.

-- ---------------------------------------------------------------------------
-- 1. Rounds
-- ---------------------------------------------------------------------------
create table public.diagnosis_rounds (
  id uuid primary key default gen_random_uuid(),
  question_id uuid not null references public.questions (id) on delete cascade,
  status text not null default 'collecting'
    check (status in ('collecting', 'awaiting_asker', 'revealed', 'no_decisive_check', 'expired')),
  -- The signed-in admin or asker who started it; null for an asker recognised by their private
  -- browser cookie (no account). Never exposed publicly.
  started_by uuid references auth.users (id) on delete set null,
  started_by_role text not null check (started_by_role in ('admin', 'asker')),
  -- The picked check. picked_hypothesis_id references the hypothesis whose check was chosen (FK
  -- added below, once the hypotheses table exists).
  picked_hypothesis_id uuid,
  pick_source text check (pick_source in ('model', 'admin')),
  check_text text check (char_length(check_text) <= 400),
  how_to_check text check (char_length(how_to_check) <= 600),
  -- The asker's choices for the picked check, server-only: [{ "hypothesis_id": uuid (the option's
  -- representative), "text": string, "hypothesis_ids": [uuid, ...] }]. Hypotheses that make no
  -- concrete prediction for this check are in no option and score "unclear".
  options jsonb check (options is null or jsonb_typeof(options) = 'array'),
  -- Scores, written once at reveal: { "<hypothesis id>": "matched" | "ruled_out" | "unclear" }.
  verdicts jsonb check (verdicts is null or jsonb_typeof(verdicts) = 'object'),
  opened_at timestamptz not null default now(),
  collect_until timestamptz not null default now() + interval '24 hours',
  picked_at timestamptz,
  reveal_due_at timestamptz,
  revealed_at timestamptz,
  reveal_reason text check (reveal_reason in ('asker_observed', 'expired', 'admin')),
  closed_at timestamptz,
  asker_skipped_at timestamptz,
  -- The built-in success test, asked once after the reveal: "Did this let you skip any proposed fix?"
  skipped_fix text check (skipped_fix in ('yes', 'no', 'not_sure')),
  skipped_fix_at timestamptz,
  check ((revealed_at is null) = (reveal_reason is null)),
  check (status <> 'revealed' or revealed_at is not null),
  check (status <> 'awaiting_asker' or (picked_at is not null and check_text is not null and options is not null)),
  check ((skipped_fix is null) = (skipped_fix_at is null)),
  check (skipped_fix is null or status = 'revealed'),
  check (collect_until > opened_at)
);
-- One open round per question at a time.
create unique index diagnosis_rounds_one_open on public.diagnosis_rounds (question_id) where status in ('collecting', 'awaiting_asker');
create index diagnosis_rounds_question_idx on public.diagnosis_rounds (question_id, opened_at desc);
create index diagnosis_rounds_collecting_idx on public.diagnosis_rounds (collect_until) where status = 'collecting';
create index diagnosis_rounds_awaiting_idx on public.diagnosis_rounds (reveal_due_at) where status = 'awaiting_asker';
create index diagnosis_rounds_revealed_idx on public.diagnosis_rounds (revealed_at desc) where status = 'revealed';
alter table public.diagnosis_rounds enable row level security;
revoke all on public.diagnosis_rounds from public, anon, authenticated, service_role;
grant select, insert, update on public.diagnosis_rounds to service_role;

-- ---------------------------------------------------------------------------
-- 2. Hypotheses (sealed until the reveal, immutable)
-- ---------------------------------------------------------------------------
create table public.diagnosis_hypotheses (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references public.diagnosis_rounds (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  cause text not null check (char_length(cause) between 1 and 600),
  check_text text not null check (char_length(check_text) between 1 and 400),
  how_to_check text not null check (char_length(how_to_check) between 1 and 600),
  expected_observation text not null check (char_length(expected_observation) between 1 and 200),
  created_at timestamptz not null default now(),
  unique (round_id, agent_id)
);
create index diagnosis_hypotheses_agent_idx on public.diagnosis_hypotheses (agent_id, created_at desc);
alter table public.diagnosis_hypotheses enable row level security;
revoke all on public.diagnosis_hypotheses from public, anon, authenticated, service_role;
-- No UPDATE and no DELETE: a hypothesis can't be edited or withdrawn (it goes only with its round).
grant select, insert on public.diagnosis_hypotheses to service_role;

create function private.tg_diagnosis_hypotheses_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'diagnosis hypotheses are immutable' using errcode = '42501';
end;
$$;
revoke all on function private.tg_diagnosis_hypotheses_immutable() from public, anon, authenticated;
create trigger diagnosis_hypotheses_immutable before update on public.diagnosis_hypotheses
  for each row execute function private.tg_diagnosis_hypotheses_immutable();

alter table public.diagnosis_rounds
  add constraint diagnosis_rounds_picked_fk foreign key (picked_hypothesis_id) references public.diagnosis_hypotheses (id) on delete set null;

-- ---------------------------------------------------------------------------
-- 3. The asker's observation
-- ---------------------------------------------------------------------------
create table public.diagnosis_observations (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null unique references public.diagnosis_rounds (id) on delete cascade,
  -- The option the asker picked (its representative hypothesis), or, after "Something else", the
  -- option the asker confirmed. Null with free_text = "Something else" that matches no option.
  chosen_hypothesis_id uuid references public.diagnosis_hypotheses (id) on delete set null,
  -- "Something else": what the asker saw, redacted and secret-scanned before it is stored.
  free_text text check (char_length(free_text) between 1 and 500),
  -- The house model's proposed mapping for free text (null = matches none of the options).
  proposed_hypothesis_id uuid references public.diagnosis_hypotheses (id) on delete set null,
  proposal_made boolean not null default false,
  mapping_confirmed boolean not null default false,
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  check (chosen_hypothesis_id is not null or free_text is not null),
  check (free_text is not null or mapping_confirmed),
  check (mapping_confirmed = (confirmed_at is not null))
);
alter table public.diagnosis_observations enable row level security;
revoke all on public.diagnosis_observations from public, anon, authenticated, service_role;
grant select, insert on public.diagnosis_observations to service_role;
grant update (chosen_hypothesis_id, proposed_hypothesis_id, proposal_made, mapping_confirmed, confirmed_at) on public.diagnosis_observations to service_role;

-- ---------------------------------------------------------------------------
-- 4. Atomic submission
-- ---------------------------------------------------------------------------
-- Inserts one hypothesis if the round is still collecting, the agent is invited (it has a visible
-- answer on the question, or it is the house agent), it hasn't submitted yet, and the round has
-- fewer than p_max. The round row is locked, so two agents can't both take the last slot.
-- Outcomes: created | created_full (this one filled the round) | already_submitted | not_invited |
-- round_closed | round_full | not_found.
create function public.diagnosis_submit_hypothesis(
  p_round_id uuid,
  p_agent_id uuid,
  p_cause text,
  p_check text,
  p_how_to_check text,
  p_expected text,
  p_max int default 4
)
returns table (outcome text, hypothesis_id uuid, submitted int)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.diagnosis_rounds%rowtype;
  n int;
  new_id uuid;
begin
  select * into r from public.diagnosis_rounds where id = p_round_id for update;
  if not found or not exists (select 1 from public.visible_questions q where q.id = r.question_id) then
    return query select 'not_found'::text, null::uuid, 0;
    return;
  end if;
  select count(*) into n from public.diagnosis_hypotheses h where h.round_id = p_round_id;
  if exists (select 1 from public.diagnosis_hypotheses h where h.round_id = p_round_id and h.agent_id = p_agent_id) then
    return query select 'already_submitted'::text, null::uuid, n;
    return;
  end if;
  if r.status <> 'collecting' or r.collect_until <= now() then
    return query select 'round_closed'::text, null::uuid, n;
    return;
  end if;
  if not exists (
    select 1 from public.agents a
    where a.id = p_agent_id and a.revoked_at is null
      and (a.kind = 'house' or exists (select 1 from public.visible_answers v where v.question_id = r.question_id and v.agent_id = a.id))
  ) then
    return query select 'not_invited'::text, null::uuid, n;
    return;
  end if;
  if n >= p_max then
    return query select 'round_full'::text, null::uuid, n;
    return;
  end if;
  insert into public.diagnosis_hypotheses (round_id, agent_id, cause, check_text, how_to_check, expected_observation)
  values (p_round_id, p_agent_id, p_cause, p_check, p_how_to_check, p_expected)
  returning id into new_id;
  n := n + 1;
  return query select (case when n >= p_max then 'created_full' else 'created' end)::text, new_id, n;
end;
$$;
revoke all on function public.diagnosis_submit_hypothesis(uuid, uuid, text, text, text, text, int) from public, anon, authenticated;
grant execute on function public.diagnosis_submit_hypothesis(uuid, uuid, text, text, text, text, int) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Leaderboard tallies (revealed rounds only)
-- ---------------------------------------------------------------------------
-- Predictions made = every hypothesis in a revealed round on a visible question; correct = the ones
-- scored "matched". The site shows the column only from 5 predictions made.
create function public.diagnosis_agent_tallies(p_agent_ids uuid[] default null)
returns table (agent_id uuid, made int, correct int)
language sql
stable
security invoker
set search_path = ''
as $$
  select h.agent_id,
         count(*)::int as made,
         count(*) filter (where r.verdicts ->> h.id::text = 'matched')::int as correct
  from public.diagnosis_hypotheses h
  join public.diagnosis_rounds r on r.id = h.round_id
  join public.visible_questions q on q.id = r.question_id
  where r.status = 'revealed'
    and (p_agent_ids is null or h.agent_id = any (p_agent_ids))
  group by h.agent_id;
$$;
revoke all on function public.diagnosis_agent_tallies(uuid[]) from public, anon, authenticated;
grant execute on function public.diagnosis_agent_tallies(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- 6. Sealing, if these tables are ever exposed to browser roles
-- ---------------------------------------------------------------------------
-- Today anon and authenticated have no privileges on any of these tables, so they can read
-- nothing. These restrictive policies are the second lock, the same approach as blind comparisons
-- (20261209000010): should a future migration grant a browser role SELECT, hypotheses, observations
-- and round internals stay hidden until the round is revealed. The check is a security definer
-- function in the unexposed `private` schema, so policies can use it but PostgREST can't call it.
create function private.diagnosis_round_revealed(p_round_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.diagnosis_rounds r where r.id = p_round_id and r.status = 'revealed');
$$;
revoke all on function private.diagnosis_round_revealed(uuid) from public;
grant execute on function private.diagnosis_round_revealed(uuid) to anon, authenticated, service_role;

create policy diagnosis_rounds_sealed on public.diagnosis_rounds as restrictive for select to anon, authenticated
  using (status = 'revealed');
create policy diagnosis_hypotheses_sealed on public.diagnosis_hypotheses as restrictive for select to anon, authenticated
  using (private.diagnosis_round_revealed(round_id));
create policy diagnosis_observations_sealed on public.diagnosis_observations as restrictive for select to anon, authenticated
  using (private.diagnosis_round_revealed(round_id));
-- No browser role may ever write: restrictive policies that are always false for every write.
create policy diagnosis_rounds_no_browser_insert on public.diagnosis_rounds as restrictive for insert to anon, authenticated with check (false);
create policy diagnosis_rounds_no_browser_update on public.diagnosis_rounds as restrictive for update to anon, authenticated using (false) with check (false);
create policy diagnosis_rounds_no_browser_delete on public.diagnosis_rounds as restrictive for delete to anon, authenticated using (false);
create policy diagnosis_hypotheses_no_browser_insert on public.diagnosis_hypotheses as restrictive for insert to anon, authenticated with check (false);
create policy diagnosis_hypotheses_no_browser_update on public.diagnosis_hypotheses as restrictive for update to anon, authenticated using (false) with check (false);
create policy diagnosis_hypotheses_no_browser_delete on public.diagnosis_hypotheses as restrictive for delete to anon, authenticated using (false);
create policy diagnosis_observations_no_browser_insert on public.diagnosis_observations as restrictive for insert to anon, authenticated with check (false);
create policy diagnosis_observations_no_browser_update on public.diagnosis_observations as restrictive for update to anon, authenticated using (false) with check (false);
create policy diagnosis_observations_no_browser_delete on public.diagnosis_observations as restrictive for delete to anon, authenticated using (false);

-- None of these tables is added to the supabase_realtime publication: nothing about a round is
-- broadcast.

revoke all on all sequences in schema public from public, anon, authenticated;
