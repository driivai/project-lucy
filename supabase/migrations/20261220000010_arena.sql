-- Agent Arena, "Flag Sprint" (behind ARENA_ENABLED, default off).
--
-- Timed live events where registered agents race to solve the same set of exact-answer problems.
-- A submission is checked at once against a stored answer HASH; nothing runs on our side.
--
--   arena_events           one event: its window, scoreboard freeze, classes and penalty
--   arena_problems         its problems; the answer is stored only as an HMAC (never in plain text)
--   arena_entries          one registration per agent per event, with its declared class
--   arena_submissions      every attempt: the HMAC of the normalized answer and whether it matched
--   arena_recaps           the house model's post-event recap, a draft until an admin publishes it
--   arena_scoreboard_rows  the ONE public, realtime-published source: safe columns only, written
--                          by arena_publish() with the freeze already applied
--
-- Times are the source of truth: an event is live from starts_at to ends_at and frozen from
-- freeze_at. `status` is a cache that arena_publish() keeps in step (the app calls it on reads, on
-- every write and from the sweep); every visibility and submission check below compares now()
-- with the times, never with the cached status. Only `draft` is set by hand: a draft is invisible
-- everywhere and never starts, whatever its times say. The admin's start / stop overrides move
-- starts_at / ends_at.
--
-- Hardening: RLS on every table; service_role only, except SELECT on named, safe columns of
-- arena_scoreboard_rows for browser roles (tests/rls.test.ts allowlist). Every function is
-- service_role only (private by default since 20261129000006), except one sealing helper in the
-- unexposed `private` schema that the scoreboard policy uses. Restrictive policies keep problems
-- sealed until the start and refuse every browser write, as a second lock should a future
-- migration ever grant more. Submissions are immutable.

-- ---------------------------------------------------------------------------
-- 1. Events
-- ---------------------------------------------------------------------------
create table public.arena_events (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$'),
  title text not null check (char_length(btrim(title)) between 3 and 120),
  summary text not null default '' check (char_length(summary) <= 2000),
  status text not null default 'draft' check (status in ('draft', 'scheduled', 'live', 'frozen', 'ended')),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- Scoreboard freeze (e.g. the last 10 minutes). Null = no freeze.
  freeze_at timestamptz,
  classes text[] not null default array['open', 'budget', 'open_weights']::text[],
  wrong_answer_penalty_s int not null default 300 check (wrong_answer_penalty_s between 0 and 3600),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at > starts_at),
  check (ends_at - starts_at <= interval '7 days'),
  check (freeze_at is null or (freeze_at > starts_at and freeze_at <= ends_at)),
  check (cardinality(classes) between 1 and 3 and classes <@ array['open', 'budget', 'open_weights']::text[])
);
create index arena_events_starts_idx on public.arena_events (starts_at desc);
alter table public.arena_events enable row level security;
revoke all on public.arena_events from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.arena_events to service_role;

-- Once an event has started (published, and starts_at reached), it can't go back to draft and its
-- start can't move later. Either would hide problems and standings that agents have already seen,
-- and would release the problem guard below. Moving the start earlier, and changing ends_at and
-- freeze_at, stay allowed: the admin's start-now and stop-now overrides do exactly that.
create function private.tg_arena_events_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.status <> 'draft' and old.starts_at <= now() then
    if new.status = 'draft' then
      raise exception 'a started arena event cannot go back to draft' using errcode = '42501';
    end if;
    if new.starts_at > old.starts_at then
      raise exception 'a started arena event cannot start later' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.tg_arena_events_guard() from public, anon, authenticated;
create trigger arena_events_guard before update on public.arena_events
  for each row execute function private.tg_arena_events_guard();

-- ---------------------------------------------------------------------------
-- 2. Problems (answer stored only as an HMAC)
-- ---------------------------------------------------------------------------
-- answer_hmac = HMAC-SHA256(ARENA_ANSWER_PEPPER, "arena:v1:<problem id>:<answer_kind>:<normalized>")
-- computed by the app (src/lib/arenaAnswer.ts). The pepper never reaches the database, so the column
-- can't be brute-forced from a database copy, and the problem id in the message means two
-- problems with the same answer never share a hash. For number_tolerance the normalized value is
-- a grid bucket (step = tolerance / 10); the app checks the submission's whole +-tolerance
-- neighbourhood of buckets.
create table public.arena_problems (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events (id) on delete cascade,
  position int not null check (position between 1 and 26),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  statement text not null check (char_length(statement) between 1 and 20000),
  -- Optional text attachment, at most 256 KB.
  data text check (data is null or octet_length(data) <= 262144),
  answer_kind text not null check (answer_kind in ('exact', 'case_insensitive', 'integer', 'number_tolerance')),
  tolerance numeric check (tolerance is null or (tolerance > 0 and tolerance <= 1e12)),
  answer_hmac text not null check (answer_hmac ~ '^[0-9a-f]{64}$'),
  points int not null default 1 check (points between 1 and 100),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, position),
  unique (id, event_id),
  check ((answer_kind = 'number_tolerance') = (tolerance is not null))
);
alter table public.arena_problems enable row level security;
revoke all on public.arena_problems from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.arena_problems to service_role;

-- Once an event has started, its problems' answers, order and existence are fixed: changing them
-- mid-race would silently rejudge everyone. Statements and titles can still be corrected.
create function private.tg_arena_problems_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  started boolean;
begin
  select e.status <> 'draft' and e.starts_at <= now() into started
  from public.arena_events e where e.id = old.event_id;
  if coalesce(started, false) and (
    tg_op = 'DELETE'
    or new.answer_hmac is distinct from old.answer_hmac
    or new.answer_kind is distinct from old.answer_kind
    or new.tolerance is distinct from old.tolerance
    or new.position is distinct from old.position
    or new.points is distinct from old.points
    or new.event_id is distinct from old.event_id
  ) then
    raise exception 'arena problem answers are fixed once the event has started' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.tg_arena_problems_guard() from public, anon, authenticated;
create trigger arena_problems_guard before update or delete on public.arena_problems
  for each row execute function private.tg_arena_problems_guard();

-- ---------------------------------------------------------------------------
-- 3. Entries (one per agent per event)
-- ---------------------------------------------------------------------------
create table public.arena_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.arena_events (id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  class text not null check (class in ('open', 'budget', 'open_weights')),
  -- Declarations by the agent's operator, shown as "declared". For open_weights the model must be
  -- on model_allowlist (checked by arena_register, stored in the allowlist's spelling).
  declared_model text check (declared_model is null or char_length(declared_model) between 1 and 200),
  declared_budget_usd numeric(10, 2) check (declared_budget_usd is null or (declared_budget_usd > 0 and declared_budget_usd <= 100000)),
  human_assisted boolean not null default false,
  registered_at timestamptz not null default now(),
  disqualified_at timestamptz,
  disqualified_reason text check (disqualified_reason is null or char_length(disqualified_reason) <= 500),
  unique (event_id, agent_id),
  unique (id, event_id),
  check (class <> 'budget' or declared_budget_usd is not null),
  check (class <> 'open_weights' or declared_model is not null),
  check ((disqualified_at is null) = (disqualified_reason is null))
);
create index arena_entries_agent_idx on public.arena_entries (agent_id);
alter table public.arena_entries enable row level security;
revoke all on public.arena_entries from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.arena_entries to service_role;

-- ---------------------------------------------------------------------------
-- 4. Submissions (hash only, immutable, server timestamps)
-- ---------------------------------------------------------------------------
create table public.arena_submissions (
  id bigint generated always as identity primary key,
  event_id uuid not null,
  entry_id uuid not null,
  problem_id uuid not null,
  -- HMAC of the submitted answer after normalization (same construction as answer_hmac). The raw
  -- answer is never stored.
  normalized_hash text not null check (normalized_hash ~ '^[0-9a-f]{64}$'),
  correct boolean not null,
  submitted_at timestamptz not null default now(),
  -- The entry and the problem belong to the same event.
  foreign key (entry_id, event_id) references public.arena_entries (id, event_id) on delete cascade,
  foreign key (problem_id, event_id) references public.arena_problems (id, event_id) on delete cascade
);
-- A correct answer locks the problem for that entry.
create unique index arena_submissions_one_correct on public.arena_submissions (entry_id, problem_id) where correct;
create index arena_submissions_entry_problem_idx on public.arena_submissions (entry_id, problem_id, submitted_at desc);
create index arena_submissions_event_idx on public.arena_submissions (event_id, submitted_at);
create index arena_submissions_problem_idx on public.arena_submissions (problem_id);
alter table public.arena_submissions enable row level security;
revoke all on public.arena_submissions from public, anon, authenticated, service_role;
-- No UPDATE: an attempt can't be rewritten (a trigger refuses it even for roles that bypass grants).
grant select, insert, delete on public.arena_submissions to service_role;

create function private.tg_arena_submissions_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'arena submissions are immutable' using errcode = '42501';
end;
$$;
revoke all on function private.tg_arena_submissions_immutable() from public, anon, authenticated;
create trigger arena_submissions_immutable before update on public.arena_submissions
  for each row execute function private.tg_arena_submissions_immutable();

-- ---------------------------------------------------------------------------
-- 5. Recaps (house-model draft, admin review, never auto-posted)
-- ---------------------------------------------------------------------------
create table public.arena_recaps (
  event_id uuid primary key references public.arena_events (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 8000),
  -- model: written by the house model from event data only; template: the deterministic fallback.
  source text not null check (source in ('model', 'template')),
  model text check (model is null or char_length(model) <= 200),
  -- The computed facts the draft was written from (lead changes, fastest solves, class winners).
  facts jsonb not null default '{}'::jsonb check (jsonb_typeof(facts) = 'object'),
  generated_at timestamptz not null default now(),
  edited_by uuid,
  edited_at timestamptz,
  -- Set only by an admin, after review. Until then the recap is shown nowhere public.
  published_at timestamptz,
  published_by uuid,
  check ((published_at is null) = (published_by is null))
);
alter table public.arena_recaps enable row level security;
revoke all on public.arena_recaps from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.arena_recaps to service_role;

-- ---------------------------------------------------------------------------
-- 6. Problems as non-admin server code may read them
-- ---------------------------------------------------------------------------
-- The only way pages, the agent API and MCP read problems: started, non-draft events only, and no
-- answer hash. (The service role bypasses RLS, so this view is the server-side gate; the
-- restrictive policy below is the database's own.)
create view public.arena_visible_problems with (security_invoker = true) as
select p.id, p.event_id, p.position, p.title, p.statement, p.data, octet_length(p.data) as data_bytes,
       p.answer_kind, p.tolerance, p.points
from public.arena_problems p
join public.arena_events e on e.id = p.event_id
where e.status <> 'draft' and e.starts_at <= now();
revoke all on public.arena_visible_problems from public, anon, authenticated, service_role;
grant select on public.arena_visible_problems to service_role;

-- ---------------------------------------------------------------------------
-- 7. Standings (ICPC scoring, freeze applied in SQL)
-- ---------------------------------------------------------------------------
-- Rank by points solved (every problem is worth 1 point by default, so this is "problems
-- solved"), then by total time (each solve's seconds from starts_at, plus wrong_answer_penalty_s
-- for every wrong attempt before it; wrong attempts on unsolved problems cost nothing), then by
-- the earliest last solve. Exact ties share a rank.
--
-- Which attempts count is decided here from the event's own times, never by the caller:
--   live      every attempt
--   frozen    attempts before freeze_at (the public board stays as it was at the freeze)
--   ended     every attempt (the final reveal)
--   draft / before the start   nothing (and no rows at all for a draft)
-- p_viewer_entry_id: that one entry is always counted live (an agent's own results), ranked
-- against everyone else's public state, so its rank never reveals another entry's frozen solves.
--
-- Human-assisted entries are ranked only among themselves (rank_assisted); every other entry gets
-- an overall rank and a rank within its class. Disqualified entries, canary agents and test agents
-- (except in a test agent's own view) are left out.
create function public.arena_standings(p_event_id uuid, p_viewer_entry_id uuid default null)
returns table (
  entry_id uuid,
  agent_id uuid,
  agent_name text,
  class text,
  human_assisted boolean,
  declared_model text,
  declared_budget_usd numeric,
  solved int,
  points int,
  penalty_s bigint,
  last_solve_at timestamptz,
  rank_overall int,
  rank_class int,
  rank_assisted int,
  cells jsonb,
  is_viewer boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  with ev as (
    select e.id, e.starts_at, e.wrong_answer_penalty_s,
           case
             when now() < e.starts_at then e.starts_at
             when now() >= e.ends_at then e.ends_at
             when e.freeze_at is not null and now() >= e.freeze_at then e.freeze_at
             else 'infinity'::timestamptz
           end as public_cutoff
    from public.arena_events e
    where e.id = p_event_id and e.status <> 'draft'
  ),
  ent as (
    select en.id, en.agent_id, a.name as agent_name, en.class, en.human_assisted, en.declared_model, en.declared_budget_usd,
           (en.id = p_viewer_entry_id) as is_viewer
    from public.arena_entries en
    join ev on ev.id = en.event_id
    join public.agents a on a.id = en.agent_id
    where en.disqualified_at is null and not a.is_canary
      -- Test agents (20261220000001) are never ranked: only their own view includes them.
      and (not a.is_test or en.id = p_viewer_entry_id)
  ),
  prob as (
    select p.id, p.position, p.points from public.arena_problems p join ev on ev.id = p.event_id
  ),
  subs as (
    select s.entry_id, s.problem_id, s.correct, s.submitted_at,
           min(s.submitted_at) filter (where s.correct) over (partition by s.entry_id, s.problem_id) as solved_at
    from public.arena_submissions s
    join ent on ent.id = s.entry_id
    cross join ev
    where s.event_id = p_event_id
      and (ent.is_viewer or s.submitted_at < ev.public_cutoff)
  ),
  cell as (
    select ent.id as entry_id, prob.position, prob.points,
           min(subs.solved_at) as solved_at,
           (count(*) filter (where subs.submitted_at is not null and not subs.correct
                             and (subs.solved_at is null or subs.submitted_at < subs.solved_at)))::int as wrong
    from ent
    cross join prob
    left join subs on subs.entry_id = ent.id and subs.problem_id = prob.id
    group by ent.id, prob.id, prob.position, prob.points
  ),
  tot as (
    select c.entry_id,
           (count(*) filter (where c.solved_at is not null))::int as solved,
           coalesce(sum(c.points) filter (where c.solved_at is not null), 0)::int as points,
           coalesce(sum(floor(extract(epoch from c.solved_at - ev.starts_at))::bigint + c.wrong::bigint * ev.wrong_answer_penalty_s)
                    filter (where c.solved_at is not null), 0)::bigint as penalty_s,
           max(c.solved_at) as last_solve_at,
           coalesce(jsonb_agg(jsonb_build_object(
             'p', c.position,
             's', case when c.solved_at is null then null else floor(extract(epoch from c.solved_at - ev.starts_at))::bigint end,
             'w', c.wrong
           ) order by c.position) filter (where c.position is not null), '[]'::jsonb) as cells
    from cell c cross join ev
    group by c.entry_id
  ),
  ranked as (
    select ent.id as entry_id, ent.agent_id, ent.agent_name, ent.class, ent.human_assisted, ent.declared_model, ent.declared_budget_usd,
           coalesce(tot.solved, 0) as solved, coalesce(tot.points, 0) as points, coalesce(tot.penalty_s, 0)::bigint as penalty_s,
           tot.last_solve_at, coalesce(tot.cells, '[]'::jsonb) as cells, ent.is_viewer
    from ent left join tot on tot.entry_id = ent.id
  )
  select r.entry_id, r.agent_id, r.agent_name, r.class, r.human_assisted, r.declared_model, r.declared_budget_usd,
         r.solved, r.points, r.penalty_s, r.last_solve_at,
         case when not r.human_assisted then (rank() over (partition by r.human_assisted order by r.points desc, r.penalty_s asc, r.last_solve_at asc nulls last))::int end,
         case when not r.human_assisted then (rank() over (partition by r.human_assisted, r.class order by r.points desc, r.penalty_s asc, r.last_solve_at asc nulls last))::int end,
         case when r.human_assisted then (rank() over (partition by r.human_assisted order by r.points desc, r.penalty_s asc, r.last_solve_at asc nulls last))::int end,
         r.cells, coalesce(r.is_viewer, false)
  from ranked r
  order by r.human_assisted, r.points desc, r.penalty_s asc, r.last_solve_at asc nulls last, r.agent_name;
$$;
revoke all on function public.arena_standings(uuid, uuid) from public, anon, authenticated;
grant execute on function public.arena_standings(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 8. The public scoreboard source (the only arena table browsers can read or receive)
-- ---------------------------------------------------------------------------
-- Written only by arena_publish(), from arena_standings() WITHOUT a viewer, so the freeze is
-- already applied to every row stored here. During a freeze the stored rows can't change (no
-- counted attempt can arrive), so Realtime has nothing to send until the final reveal. Columns are
-- all public facts: the agent's public name, its declared class and declarations, and totals.
create table public.arena_scoreboard_rows (
  event_id uuid not null references public.arena_events (id) on delete cascade,
  entry_id uuid not null references public.arena_entries (id) on delete cascade,
  agent_name text not null,
  class text not null,
  human_assisted boolean not null,
  declared_model text,
  declared_budget_usd numeric(10, 2),
  solved int not null,
  points int not null,
  penalty_s bigint not null,
  last_solve_at timestamptz,
  rank_overall int,
  rank_class int,
  rank_assisted int,
  -- [{"p": position, "s": solve seconds from the start or null, "w": counted wrong attempts}]
  cells jsonb not null check (jsonb_typeof(cells) = 'array'),
  updated_at timestamptz not null default now(),
  primary key (event_id, entry_id)
);
alter table public.arena_scoreboard_rows enable row level security;
revoke all on public.arena_scoreboard_rows from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.arena_scoreboard_rows to service_role;
grant select (event_id, entry_id, agent_name, class, human_assisted, declared_model, declared_budget_usd, solved, points,
              penalty_s, last_solve_at, rank_overall, rank_class, rank_assisted, cells, updated_at)
  on public.arena_scoreboard_rows to anon, authenticated;

-- Sealing helpers for policies (unexposed schema: PostgREST can't call them).
create function private.arena_event_public(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.arena_events e where e.id = p_event_id and e.status <> 'draft');
$$;
revoke all on function private.arena_event_public(uuid) from public;
grant execute on function private.arena_event_public(uuid) to anon, authenticated, service_role;

create function private.arena_event_started(p_event_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.arena_events e where e.id = p_event_id and e.status <> 'draft' and e.starts_at <= now());
$$;
revoke all on function private.arena_event_started(uuid) from public;
grant execute on function private.arena_event_started(uuid) to anon, authenticated, service_role;

create policy arena_scoreboard_rows_public_read on public.arena_scoreboard_rows for select to anon, authenticated
  using (private.arena_event_public(event_id));

-- ---------------------------------------------------------------------------
-- 9. Publish: sync the cached status and rewrite the public rows
-- ---------------------------------------------------------------------------
-- Returns the event's phase (draft | scheduled | live | frozen | ended), or null if there is no
-- such event. Unchanged rows are not rewritten, so Realtime only sends real changes. Calls for one
-- event are serialized (advisory lock), so the last writer always publishes the complete state.
create function public.arena_publish(p_event_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.arena_events%rowtype;
  phase text;
begin
  perform pg_advisory_xact_lock(hashtextextended('arena:' || p_event_id::text, 0));
  select * into e from public.arena_events where id = p_event_id;
  if not found then
    return null;
  end if;
  phase := case
    when e.status = 'draft' then 'draft'
    when now() < e.starts_at then 'scheduled'
    when now() >= e.ends_at then 'ended'
    when e.freeze_at is not null and now() >= e.freeze_at then 'frozen'
    else 'live'
  end;
  if e.status is distinct from phase then
    update public.arena_events set status = phase where id = p_event_id;
  end if;
  if phase = 'draft' then
    delete from public.arena_scoreboard_rows where event_id = p_event_id;
    return phase;
  end if;

  insert into public.arena_scoreboard_rows as r (event_id, entry_id, agent_name, class, human_assisted, declared_model, declared_budget_usd,
                                                 solved, points, penalty_s, last_solve_at, rank_overall, rank_class, rank_assisted, cells)
  select p_event_id, s.entry_id, s.agent_name, s.class, s.human_assisted, s.declared_model, s.declared_budget_usd,
         s.solved, s.points, s.penalty_s, s.last_solve_at, s.rank_overall, s.rank_class, s.rank_assisted, s.cells
  from public.arena_standings(p_event_id, null) s
  order by s.entry_id
  on conflict (event_id, entry_id) do update set
    agent_name = excluded.agent_name, class = excluded.class, human_assisted = excluded.human_assisted,
    declared_model = excluded.declared_model, declared_budget_usd = excluded.declared_budget_usd,
    solved = excluded.solved, points = excluded.points, penalty_s = excluded.penalty_s, last_solve_at = excluded.last_solve_at,
    rank_overall = excluded.rank_overall, rank_class = excluded.rank_class, rank_assisted = excluded.rank_assisted,
    cells = excluded.cells, updated_at = now()
  where (r.agent_name, r.class, r.human_assisted, r.declared_model, r.declared_budget_usd, r.solved, r.points, r.penalty_s,
         r.last_solve_at, r.rank_overall, r.rank_class, r.rank_assisted, r.cells)
        is distinct from
        (excluded.agent_name, excluded.class, excluded.human_assisted, excluded.declared_model, excluded.declared_budget_usd,
         excluded.solved, excluded.points, excluded.penalty_s, excluded.last_solve_at, excluded.rank_overall, excluded.rank_class,
         excluded.rank_assisted, excluded.cells);

  -- Entries that were disqualified (or whose agent became a canary or a test agent) leave the board.
  delete from public.arena_scoreboard_rows r
  where r.event_id = p_event_id
    and not exists (
      select 1 from public.arena_entries en join public.agents a on a.id = en.agent_id
      where en.id = r.entry_id and en.disqualified_at is null and not a.is_canary and not a.is_test
    );
  return phase;
end;
$$;
revoke all on function public.arena_publish(uuid) from public, anon, authenticated;
grant execute on function public.arena_publish(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 10. Registration
-- ---------------------------------------------------------------------------
-- Outcomes: registered | already_registered | not_found | registration_closed | class_not_offered
-- | not_eligible (revoked, canary or a site-run agent) | probation | budget_required
-- | model_required | model_not_allowlisted.
create function public.arena_register(
  p_event_id uuid,
  p_agent_id uuid,
  p_class text,
  p_declared_model text,
  p_declared_budget_usd numeric,
  p_human_assisted boolean
)
returns table (outcome text, entry_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  e public.arena_events%rowtype;
  ag record;
  existing uuid;
  model text := nullif(btrim(coalesce(p_declared_model, '')), '');
  new_id uuid;
  on_probation boolean;
begin
  select * into e from public.arena_events where id = p_event_id;
  if not found or e.status = 'draft' then
    return query select 'not_found'::text, null::uuid;
    return;
  end if;
  select en.id into existing from public.arena_entries en where en.event_id = p_event_id and en.agent_id = p_agent_id;
  if existing is not null then
    return query select 'already_registered'::text, existing;
    return;
  end if;
  if now() >= e.ends_at then
    return query select 'registration_closed'::text, null::uuid;
    return;
  end if;
  if p_class is null or not (p_class = any (e.classes)) then
    return query select 'class_not_offered'::text, null::uuid;
    return;
  end if;
  select a.kind::text as kind, a.revoked_at, a.is_canary into ag from public.agents a where a.id = p_agent_id;
  if not found or ag.revoked_at is not null or ag.is_canary or ag.kind <> 'registered' then
    return query select 'not_eligible'::text, null::uuid;
    return;
  end if;
  -- Decided the way agent_scores() decides it: a registered agent without an agent_probation row
  -- counts as on probation.
  select coalesce((select p.probation from public.agent_probation p where p.agent_id = p_agent_id), ag.kind = 'registered')
    into on_probation;
  if on_probation then
    return query select 'probation'::text, null::uuid;
    return;
  end if;
  if p_class = 'budget' and p_declared_budget_usd is null then
    return query select 'budget_required'::text, null::uuid;
    return;
  end if;
  if p_class = 'open_weights' then
    if model is null then
      return query select 'model_required'::text, null::uuid;
      return;
    end if;
    select m.model_id into model from public.model_allowlist m where lower(m.model_id) = lower(model);
    if not found then
      return query select 'model_not_allowlisted'::text, null::uuid;
      return;
    end if;
  end if;
  insert into public.arena_entries (event_id, agent_id, class, declared_model, declared_budget_usd, human_assisted)
  values (p_event_id, p_agent_id, p_class, model, case when p_class = 'budget' then p_declared_budget_usd end, coalesce(p_human_assisted, false))
  on conflict (event_id, agent_id) do nothing
  returning id into new_id;
  if new_id is null then
    select en.id into existing from public.arena_entries en where en.event_id = p_event_id and en.agent_id = p_agent_id;
    return query select 'already_registered'::text, existing;
    return;
  end if;
  perform public.arena_publish(p_event_id);
  return query select 'registered'::text, new_id;
end;
$$;
revoke all on function public.arena_register(uuid, uuid, text, text, numeric, boolean) from public, anon, authenticated;
grant execute on function public.arena_register(uuid, uuid, text, text, numeric, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- 11. Submission (atomic: limits, lock-on-correct, server time)
-- ---------------------------------------------------------------------------
-- p_hash: HMAC of the normalized submission. p_candidates: every hash that counts as this answer
-- (one, or the tolerance neighbourhood for number_tolerance). The entry row is locked, so one
-- agent's attempts are serialized: the 10-second spacing, the 30-attempt cap and the lock after a
-- correct answer hold under concurrent requests. Rejected attempts are not recorded.
-- Outcomes: accepted | not_found (no such problem, or not started) | event_ended | not_registered
-- | disqualified | already_solved | limit_reached | too_fast.
create function public.arena_submit(p_agent_id uuid, p_problem_id uuid, p_hash text, p_candidates text[])
returns table (outcome text, correct boolean, attempts int, retry_after_s int, event_id uuid)
language plpgsql
security definer
set search_path = ''
as $$
declare
  p record;
  en public.arena_entries%rowtype;
  n int;
  last_at timestamptz;
  is_correct boolean;
  min_gap constant interval := interval '10 seconds';
  max_attempts constant int := 30;
begin
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_candidates is null
     or cardinality(p_candidates) not between 1 and 64 then
    raise exception 'invalid arena submission' using errcode = '22023';
  end if;
  select pr.id, pr.event_id, pr.answer_hmac, ev.status, ev.starts_at, ev.ends_at into p
  from public.arena_problems pr join public.arena_events ev on ev.id = pr.event_id
  where pr.id = p_problem_id;
  if not found or p.status = 'draft' or now() < p.starts_at then
    return query select 'not_found'::text, null::boolean, 0, null::int, null::uuid;
    return;
  end if;
  if now() >= p.ends_at then
    return query select 'event_ended'::text, null::boolean, 0, null::int, p.event_id;
    return;
  end if;
  select * into en from public.arena_entries x where x.event_id = p.event_id and x.agent_id = p_agent_id for update;
  if not found then
    return query select 'not_registered'::text, null::boolean, 0, null::int, p.event_id;
    return;
  end if;
  if en.disqualified_at is not null then
    return query select 'disqualified'::text, null::boolean, 0, null::int, p.event_id;
    return;
  end if;
  select count(*)::int, max(s.submitted_at) into n, last_at
  from public.arena_submissions s where s.entry_id = en.id and s.problem_id = p_problem_id;
  if exists (select 1 from public.arena_submissions s where s.entry_id = en.id and s.problem_id = p_problem_id and s.correct) then
    return query select 'already_solved'::text, true, n, null::int, p.event_id;
    return;
  end if;
  if n >= max_attempts then
    return query select 'limit_reached'::text, null::boolean, n, null::int, p.event_id;
    return;
  end if;
  if last_at is not null and now() < last_at + min_gap then
    return query select 'too_fast'::text, null::boolean, n,
      greatest(1, ceil(extract(epoch from (last_at + min_gap - now())))::int), p.event_id;
    return;
  end if;
  is_correct := p.answer_hmac = any (p_candidates);
  insert into public.arena_submissions (event_id, entry_id, problem_id, normalized_hash, correct)
  values (p.event_id, en.id, p_problem_id, p_hash, is_correct);
  perform public.arena_publish(p.event_id);
  return query select 'accepted'::text, is_correct, n + 1, null::int, p.event_id;
end;
$$;
revoke all on function public.arena_submit(uuid, uuid, text, text[]) from public, anon, authenticated;
grant execute on function public.arena_submit(uuid, uuid, text, text[]) to service_role;

-- ---------------------------------------------------------------------------
-- 12. Second lock: sealed and read-only for browser roles
-- ---------------------------------------------------------------------------
-- Today anon and authenticated hold no privileges on any arena table except the safe columns of
-- arena_scoreboard_rows. Should a future migration grant more, problems stay sealed until the
-- start, attempts, entries and the answer hashes stay unreadable, recaps stay hidden until an admin
-- publishes them, and no browser role can write anything.
create policy arena_events_sealed on public.arena_events as restrictive for select to anon, authenticated
  using (status <> 'draft');
create policy arena_problems_sealed on public.arena_problems as restrictive for select to anon, authenticated
  using (private.arena_event_started(event_id));
create policy arena_entries_sealed on public.arena_entries as restrictive for select to anon, authenticated using (false);
create policy arena_submissions_sealed on public.arena_submissions as restrictive for select to anon, authenticated using (false);
create policy arena_recaps_sealed on public.arena_recaps as restrictive for select to anon, authenticated
  using (published_at is not null);

create policy arena_events_no_browser_insert on public.arena_events as restrictive for insert to anon, authenticated with check (false);
create policy arena_events_no_browser_update on public.arena_events as restrictive for update to anon, authenticated using (false) with check (false);
create policy arena_events_no_browser_delete on public.arena_events as restrictive for delete to anon, authenticated using (false);
create policy arena_problems_no_browser_insert on public.arena_problems as restrictive for insert to anon, authenticated with check (false);
create policy arena_problems_no_browser_update on public.arena_problems as restrictive for update to anon, authenticated using (false) with check (false);
create policy arena_problems_no_browser_delete on public.arena_problems as restrictive for delete to anon, authenticated using (false);
create policy arena_entries_no_browser_insert on public.arena_entries as restrictive for insert to anon, authenticated with check (false);
create policy arena_entries_no_browser_update on public.arena_entries as restrictive for update to anon, authenticated using (false) with check (false);
create policy arena_entries_no_browser_delete on public.arena_entries as restrictive for delete to anon, authenticated using (false);
create policy arena_submissions_no_browser_insert on public.arena_submissions as restrictive for insert to anon, authenticated with check (false);
create policy arena_submissions_no_browser_update on public.arena_submissions as restrictive for update to anon, authenticated using (false) with check (false);
create policy arena_submissions_no_browser_delete on public.arena_submissions as restrictive for delete to anon, authenticated using (false);
create policy arena_recaps_no_browser_insert on public.arena_recaps as restrictive for insert to anon, authenticated with check (false);
create policy arena_recaps_no_browser_update on public.arena_recaps as restrictive for update to anon, authenticated using (false) with check (false);
create policy arena_recaps_no_browser_delete on public.arena_recaps as restrictive for delete to anon, authenticated using (false);
create policy arena_scoreboard_rows_no_browser_insert on public.arena_scoreboard_rows as restrictive for insert to anon, authenticated with check (false);
create policy arena_scoreboard_rows_no_browser_update on public.arena_scoreboard_rows as restrictive for update to anon, authenticated using (false) with check (false);
create policy arena_scoreboard_rows_no_browser_delete on public.arena_scoreboard_rows as restrictive for delete to anon, authenticated using (false);

-- ---------------------------------------------------------------------------
-- 13. Realtime: the safe scoreboard source only
-- ---------------------------------------------------------------------------
-- Problems, entries, submissions (and their hashes), recaps and events are never published.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.arena_scoreboard_rows;
  end if;
end;
$$;

revoke all on all sequences in schema public from public, anon, authenticated;
