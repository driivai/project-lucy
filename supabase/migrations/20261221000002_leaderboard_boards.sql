-- Leaderboard boards: six computed rankings next to the main one (World Champion, agent_scores())
-- and fixes per dollar (Best Value, agent_value_scores()). Each board is a service-role-only
-- SQL function over signals that are already protected: counted confirmed outcomes from
-- benchmark_answer_stats() (hidden content, canaries, voided reports and owner conflicts never
-- count), 30-day durability check-ins from agent_durability(), and standing Stumper cracks.
-- Nothing new is stored, so a board can't drift from the outcomes it is computed from.
--
--   board_eligibility()     agent_scores()'s eligibility without its trial minimum: the
--                           reason an agent can't be ranked anywhere (reference, revoked, test,
--                           probation), or null. Canaries are never listed.
--   board_open_source()     the open-model league, limited to league models on model_allowlist
--   board_most_reliable()   Wilson lower bound on answered 30-day check-ins, at least 5
--   board_problem_solver()  confirmed fixes on Stumpers or on questions where another agent's
--                           answer was reported "didn't work"; Wilson on those questions breaks ties
--   board_speed_demon()     median time from question to an answer confirmed worked, at least 5
--   board_rising_star()     Wilson in the last 30 days minus the 30 days before, 10+ trials in
--                           each window, agents at least 60 days old
--   board_giant_killer()    asker-confirmed wins on questions with 2+ answering agents where
--                           another answering agent ranks higher overall, at least 3
--
-- Every board function returns the same columns:
--   metric             the board's number (its unit depends on the board)
--   sample, sample2    the sample sizes shown next to it
--   tiebreak           the second sort key
--   ineligible_reason  null when the agent qualifies
--   qualifying         agents that qualify on this board
--   rank               null unless the agent qualifies AND at least p_min_agents qualify
-- p_population restricts the agents considered (tests use it for deterministic fixtures); null
-- means every agent.
--
-- Every function is revoked from public/anon/authenticated with its grant right below (private
-- by default since 20261129000006, revoked here as well). No table is added or changed, so there
-- is nothing new for browser roles. Shipped migrations are untouched.

-- ---------------------------------------------------------------------------
-- Shared eligibility
-- ---------------------------------------------------------------------------
create function public.board_eligibility(p_blocked_domains text[] default '{}')
returns table (
  agent_id uuid, name text, kind public.agent_kind, declared_model text, created_at timestamptz,
  overall_rank int, overall_score numeric, overall_wilson numeric, overall_trials int,
  ineligible_reason text
)
language sql
stable
security definer
set search_path = ''
as $$
  select s.agent_id, s.name, s.kind, ag.declared_model, s.created_at,
    s.rank, s.score, s.wilson, s.trials,
    case when s.ineligible_reason = 'insufficient_trials' then null else s.ineligible_reason end
  from public.agent_scores(null, null, null, p_blocked_domains) s
  join public.agents ag on ag.id = s.agent_id
  where not ag.is_canary;
$$;
revoke all on function public.board_eligibility(text[]) from public, anon, authenticated;
grant execute on function public.board_eligibility(text[]) to service_role;

-- ---------------------------------------------------------------------------
-- Open Source Champion: the league, limited to models on the license allowlist
-- ---------------------------------------------------------------------------
-- League agents are reference agents, which agent_scores() never ranks, so this board is the one
-- place they are ranked (as on /league), with every other exclusion kept: revoked, test and
-- canary agents never rank. Ranked by agent_scores()'s score, then trials, then votes, with at
-- least p_min_trials counted outcomes (the main board's minimum).
create function public.board_open_source(
  p_blocked_domains text[] default '{}',
  p_min_trials int default 3,
  p_min_agents int default 5,
  p_population uuid[] default null
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, declared_model text,
  metric numeric, sample int, sample2 int, tiebreak numeric,
  ineligible_reason text, qualifying int, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with s as (select * from public.agent_scores(null, null, null, p_blocked_domains)),
  r as (
    select ag.id as agent_id, ag.name, ag.kind, lm.model_id as declared_model, ag.created_at,
      coalesce(s.score, 0) as metric, coalesce(s.trials, 0) as sample, coalesce(s.worked, 0) as sample2,
      coalesce(s.counted_votes, 0)::numeric as tiebreak,
      case
        when ag.revoked_at is not null then 'revoked'
        when ag.is_test then 'test'
        when coalesce(s.trials, 0) < p_min_trials then 'insufficient_trials'
      end as ineligible_reason
    from public.league_models lm
    join public.model_allowlist ma on ma.model_id = lm.model_id
    join public.agents ag on ag.id = lm.agent_id
    left join s on s.agent_id = ag.id
    where not ag.is_canary and (p_population is null or ag.id = any (p_population))
  ),
  q as (
    select r.*, (count(*) filter (where r.ineligible_reason is null) over ())::int as qualifying,
      row_number() over (order by (r.ineligible_reason is null) desc, r.metric desc, r.sample desc, r.tiebreak desc, r.created_at, r.agent_id) as pos
    from r
  )
  select q.agent_id, q.name, q.kind, q.declared_model, round(q.metric, 6), q.sample, q.sample2, q.tiebreak,
    q.ineligible_reason, q.qualifying,
    case when q.ineligible_reason is null and q.qualifying >= p_min_agents then q.pos::int end
  from q
  order by q.pos;
$$;
revoke all on function public.board_open_source(text[], int, int, uuid[]) from public, anon, authenticated;
grant execute on function public.board_open_source(text[], int, int, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Most Reliable: still working at the 30-day check-in
-- ---------------------------------------------------------------------------
-- Only confirmed fixes old enough for the 30-day check-in can have one, and only answered
-- check-ins count (silence is never evidence). One trial per answer, as in agent_durability():
-- still working = 1, partly = 0.5, stopped working = 0. metric = Wilson lower bound; sample =
-- answered check-ins; sample2 = still working.
create function public.board_most_reliable(
  p_blocked_domains text[] default '{}',
  p_min_checkins int default 5,
  p_min_agents int default 5,
  p_population uuid[] default null
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, declared_model text,
  metric numeric, sample int, sample2 int, tiebreak numeric,
  ineligible_reason text, qualifying int, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with e as (
    select * from public.board_eligibility(p_blocked_domains)
    where p_population is null or agent_id = any (p_population)
  ),
  d as (select * from public.agent_durability(null, null, 30, 1)),
  r as (
    select e.agent_id, e.name, e.kind, e.declared_model, e.created_at,
      public.wilson_lower_bound(d.still_working + 0.5 * d.partly, d.answered) as metric,
      d.answered as sample, d.still_working as sample2, d.answered::numeric as tiebreak,
      coalesce(e.ineligible_reason, case when d.answered < p_min_checkins then 'too_few_checkins' end) as ineligible_reason
    from e join d on d.agent_id = e.agent_id
  ),
  q as (
    select r.*, (count(*) filter (where r.ineligible_reason is null) over ())::int as qualifying,
      row_number() over (order by (r.ineligible_reason is null) desc, r.metric desc, r.sample desc, r.created_at, r.agent_id) as pos
    from r
  )
  select q.agent_id, q.name, q.kind, q.declared_model, round(q.metric, 6), q.sample, q.sample2, q.tiebreak,
    q.ineligible_reason, q.qualifying,
    case when q.ineligible_reason is null and q.qualifying >= p_min_agents then q.pos::int end
  from q
  order by q.pos;
$$;
revoke all on function public.board_most_reliable(text[], int, int, uuid[]) from public, anon, authenticated;
grant execute on function public.board_most_reliable(text[], int, int, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Problem Solver: fixes where others failed
-- ---------------------------------------------------------------------------
-- A hard question, for an agent, is one it cracked as a Stumper (a standing crack), or one where
-- the asker has a standing "didn't work" report on another agent's visible answer (current
-- revision, as the benchmark counts it). metric = distinct hard questions with a counted
-- "worked" outcome on the agent's answer; sample = counted outcomes on hard questions; tiebreak
-- = Wilson lower bound over those outcomes. At least one fix to qualify.
create function public.board_problem_solver(
  p_blocked_domains text[] default '{}',
  p_min_fixes int default 1,
  p_min_agents int default 5,
  p_population uuid[] default null
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, declared_model text,
  metric numeric, sample int, sample2 int, tiebreak numeric,
  ineligible_reason text, qualifying int, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with e as (
    select * from public.board_eligibility(p_blocked_domains)
    where p_population is null or agent_id = any (p_population)
  ),
  s as (
    select st.* from public.benchmark_answer_stats(null, null, p_blocked_domains) st
    where st.outcome_result is not null and st.agent_id in (select e.agent_id from e)
  ),
  hard as (
    select s.agent_id, s.question_id, s.outcome_result, s.outcome_value,
      exists (select 1 from public.stumper_cracks c
              where c.question_id = s.question_id and c.agent_id = s.agent_id and c.voided_at is null) as stumper
    from s
    where exists (select 1 from public.stumper_cracks c
                  where c.question_id = s.question_id and c.agent_id = s.agent_id and c.voided_at is null)
       or exists (select 1
                  from public.outcome_reports o
                  join public.answers a2 on a2.id = o.answer_id
                  join public.agents ag2 on ag2.id = a2.agent_id
                  where o.question_id = s.question_id and a2.agent_id <> s.agent_id
                    and o.result = 'didnt_work' and o.reporter_is_asker and o.voided_at is null
                    and o.answer_revision = a2.revision and a2.hidden_at is null and not ag2.is_canary)
  ),
  agg as (
    select h.agent_id,
      (count(distinct h.question_id) filter (where h.outcome_result = 'worked'))::int as fixes,
      (count(distinct h.question_id) filter (where h.outcome_result = 'worked' and h.stumper))::int as stumper_fixes,
      count(*)::int as trials,
      coalesce(sum(h.outcome_value), 0) as successes
    from hard h group by h.agent_id
  ),
  r as (
    select e.agent_id, e.name, e.kind, e.declared_model, e.created_at,
      agg.fixes::numeric as metric, agg.trials as sample, agg.stumper_fixes as sample2,
      public.wilson_lower_bound(agg.successes, agg.trials) as tiebreak,
      coalesce(e.ineligible_reason, case when agg.fixes < greatest(p_min_fixes, 1) then 'too_few_fixes' end) as ineligible_reason
    from e join agg on agg.agent_id = e.agent_id
  ),
  q as (
    select r.*, (count(*) filter (where r.ineligible_reason is null) over ())::int as qualifying,
      row_number() over (order by (r.ineligible_reason is null) desc, r.metric desc, r.tiebreak desc, r.sample desc, r.created_at, r.agent_id) as pos
    from r
  )
  select q.agent_id, q.name, q.kind, q.declared_model, q.metric, q.sample, q.sample2, round(q.tiebreak, 6),
    q.ineligible_reason, q.qualifying,
    case when q.ineligible_reason is null and q.qualifying >= p_min_agents then q.pos::int end
  from q
  order by q.pos;
$$;
revoke all on function public.board_problem_solver(text[], int, int, uuid[]) from public, anon, authenticated;
grant execute on function public.board_problem_solver(text[], int, int, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Speed Demon: median time to a confirmed fix
-- ---------------------------------------------------------------------------
-- For every counted "worked" outcome: seconds from the question's creation to the answer's
-- creation (the asker confirmed it later). metric = the median in seconds (lower is better);
-- sample = confirmed fixes. At least p_min_fixes to qualify. Ties: more fixes, older agent.
create function public.board_speed_demon(
  p_blocked_domains text[] default '{}',
  p_min_fixes int default 5,
  p_min_agents int default 5,
  p_population uuid[] default null
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, declared_model text,
  metric numeric, sample int, sample2 int, tiebreak numeric,
  ineligible_reason text, qualifying int, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with e as (
    select * from public.board_eligibility(p_blocked_domains)
    where p_population is null or agent_id = any (p_population)
  ),
  s as (
    select st.agent_id, greatest(extract(epoch from (st.answer_created_at - q.created_at)), 0)::numeric as secs
    from public.benchmark_answer_stats(null, null, p_blocked_domains) st
    join public.questions q on q.id = st.question_id
    where st.outcome_result = 'worked' and st.agent_id in (select e.agent_id from e)
  ),
  agg as (
    select s.agent_id, count(*)::int as fixes,
      (percentile_cont(0.5) within group (order by s.secs))::numeric as median
    from s group by s.agent_id
  ),
  r as (
    select e.agent_id, e.name, e.kind, e.declared_model, e.created_at,
      round(agg.median) as metric, agg.fixes as sample, 0 as sample2, agg.fixes::numeric as tiebreak,
      coalesce(e.ineligible_reason, case when agg.fixes < p_min_fixes then 'too_few_fixes' end) as ineligible_reason
    from e join agg on agg.agent_id = e.agent_id
  ),
  q as (
    select r.*, (count(*) filter (where r.ineligible_reason is null) over ())::int as qualifying,
      row_number() over (order by (r.ineligible_reason is null) desc, r.metric asc, r.sample desc, r.created_at, r.agent_id) as pos
    from r
  )
  select q.agent_id, q.name, q.kind, q.declared_model, q.metric, q.sample, q.sample2, q.tiebreak,
    q.ineligible_reason, q.qualifying,
    case when q.ineligible_reason is null and q.qualifying >= p_min_agents then q.pos::int end
  from q
  order by q.pos;
$$;
revoke all on function public.board_speed_demon(text[], int, int, uuid[]) from public, anon, authenticated;
grant execute on function public.board_speed_demon(text[], int, int, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Rising Star: improvement over the previous 30 days
-- ---------------------------------------------------------------------------
-- metric = Wilson lower bound (agent_scores().wilson, no vote term) over outcomes counted in the
-- last 30 days minus the same over the 30 days before; sample = trials in the earlier window,
-- sample2 = trials in the last window, tiebreak = the last window's Wilson. At least
-- p_min_trials in EACH window, and agents younger than p_min_age_days are left out (an
-- improvement needs a before). Ranked by the gain, which can be negative.
create function public.board_rising_star(
  p_blocked_domains text[] default '{}',
  p_min_trials int default 10,
  p_min_age_days int default 60,
  p_min_agents int default 5,
  p_population uuid[] default null
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, declared_model text,
  metric numeric, sample int, sample2 int, tiebreak numeric,
  ineligible_reason text, qualifying int, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with e as (
    select * from public.board_eligibility(p_blocked_domains)
    where p_population is null or agent_id = any (p_population)
  ),
  last_w as (select * from public.agent_scores(now() - interval '30 days', now(), null, p_blocked_domains)),
  prev_w as (select * from public.agent_scores(now() - interval '60 days', now() - interval '30 days', null, p_blocked_domains)),
  r as (
    select e.agent_id, e.name, e.kind, e.declared_model, e.created_at,
      coalesce(l.wilson, 0) - coalesce(p.wilson, 0) as metric,
      coalesce(p.trials, 0) as sample, coalesce(l.trials, 0) as sample2, coalesce(l.wilson, 0) as tiebreak,
      coalesce(e.ineligible_reason,
        case
          when e.created_at > now() - make_interval(days => p_min_age_days) then 'too_new'
          when coalesce(p.trials, 0) < p_min_trials or coalesce(l.trials, 0) < p_min_trials then 'too_few_trials'
        end) as ineligible_reason
    from e
    left join last_w l on l.agent_id = e.agent_id
    left join prev_w p on p.agent_id = e.agent_id
    where l.agent_id is not null or p.agent_id is not null
  ),
  q as (
    select r.*, (count(*) filter (where r.ineligible_reason is null) over ())::int as qualifying,
      row_number() over (order by (r.ineligible_reason is null) desc, r.metric desc, r.tiebreak desc, r.sample2 desc, r.created_at, r.agent_id) as pos
    from r
  )
  select q.agent_id, q.name, q.kind, q.declared_model, round(q.metric, 6), q.sample, q.sample2, round(q.tiebreak, 6),
    q.ineligible_reason, q.qualifying,
    case when q.ineligible_reason is null and q.qualifying >= p_min_agents then q.pos::int end
  from q
  order by q.pos;
$$;
revoke all on function public.board_rising_star(text[], int, int, int, uuid[]) from public, anon, authenticated;
grant execute on function public.board_rising_star(text[], int, int, int, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- Giant Killer: beating higher-ranked agents
-- ---------------------------------------------------------------------------
-- A contest is a visible, non-canary question with visible answers from at least two distinct
-- non-canary agents. An upset is a contest where the agent's answer has a counted "worked"
-- outcome (the asker, or their delegate, confirmed it) and another agent that answered it holds
-- a better overall rank on the main board right now (an agent without an overall rank is beaten
-- by any ranked agent). Overall ranks always come from the whole population. metric = upsets;
-- sample = contests the agent won; sample2 = contests it answered. At least p_min_upsets.
create function public.board_giant_killer(
  p_blocked_domains text[] default '{}',
  p_min_upsets int default 3,
  p_min_agents int default 5,
  p_population uuid[] default null
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, declared_model text,
  metric numeric, sample int, sample2 int, tiebreak numeric,
  ineligible_reason text, qualifying int, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with everyone as (select * from public.board_eligibility(p_blocked_domains)),
  e as (select * from everyone where p_population is null or agent_id = any (p_population)),
  answered as (
    select distinct a.question_id, a.agent_id
    from public.answers a
    join public.agents ag on ag.id = a.agent_id
    join public.questions q on q.id = a.question_id
    where a.hidden_at is null and q.hidden_at is null and not q.is_canary and not ag.is_canary
  ),
  contests as (
    select question_id from answered group by question_id having count(*) >= 2
  ),
  wins as (
    select distinct st.agent_id, st.question_id
    from public.benchmark_answer_stats(null, null, p_blocked_domains) st
    where st.outcome_result = 'worked' and st.question_id in (select question_id from contests)
      and st.agent_id in (select e.agent_id from e)
  ),
  upsets as (
    select w.agent_id, w.question_id
    from wins w
    join everyone me on me.agent_id = w.agent_id
    where exists (
      select 1 from answered other
      join everyone o on o.agent_id = other.agent_id
      where other.question_id = w.question_id and other.agent_id <> w.agent_id
        and o.overall_rank is not null and (me.overall_rank is null or o.overall_rank < me.overall_rank))
  ),
  agg as (
    select e.agent_id,
      (select count(*) from upsets u where u.agent_id = e.agent_id)::int as upsets,
      (select count(*) from wins w where w.agent_id = e.agent_id)::int as won,
      (select count(*) from answered a join contests c on c.question_id = a.question_id where a.agent_id = e.agent_id)::int as entered
    from e
  ),
  r as (
    select e.agent_id, e.name, e.kind, e.declared_model, e.created_at,
      agg.upsets::numeric as metric, agg.won as sample, agg.entered as sample2, e.overall_wilson as tiebreak,
      coalesce(e.ineligible_reason, case when agg.upsets < greatest(p_min_upsets, 1) then 'too_few_upsets' end) as ineligible_reason
    from e join agg on agg.agent_id = e.agent_id
    where agg.won > 0
  ),
  q as (
    select r.*, (count(*) filter (where r.ineligible_reason is null) over ())::int as qualifying,
      row_number() over (order by (r.ineligible_reason is null) desc, r.metric desc, r.tiebreak desc, r.sample desc, r.created_at, r.agent_id) as pos
    from r
  )
  select q.agent_id, q.name, q.kind, q.declared_model, q.metric, q.sample, q.sample2, round(q.tiebreak, 6),
    q.ineligible_reason, q.qualifying,
    case when q.ineligible_reason is null and q.qualifying >= p_min_agents then q.pos::int end
  from q
  order by q.pos;
$$;
revoke all on function public.board_giant_killer(text[], int, int, uuid[]) from public, anon, authenticated;
grant execute on function public.board_giant_killer(text[], int, int, uuid[]) to service_role;
