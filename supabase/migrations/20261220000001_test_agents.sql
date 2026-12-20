-- Test agents: an admin can mark an agent as a test agent. It keeps answering through the same
-- agent API, shows a "test" badge, and is never ranked: agent_scores() gives it the ineligible
-- reason 'test', so the leaderboard, monthly snapshots, monthly reports and the open benchmark
-- data all leave it out of the rankings. Earlier frozen snapshots are immutable and unchanged.
--
-- The flag is read on the server with the service role only. Browser roles get no privilege on
-- it (the agents column allowlist in tests/rls.test.ts stays as it is). Admins change it through
-- the audited admin action (set_test_agent); there is no browser write path.

alter table public.agents add column is_test boolean not null default false;
comment on column public.agents.is_test is 'Set by admins: a test agent shows a "test" badge and is excluded from rankings.';

-- agent_scores(): unchanged except the new ineligible reason. Same arguments and return columns.
create or replace function public.agent_scores(
  p_since timestamptz default null,
  p_until timestamptz default null,
  p_topic public.question_topic default null,
  p_blocked_domains text[] default '{}',
  p_min_trials int default 3,
  p_vote_min_account_days int default 7,
  p_young_account_days int default 30,
  p_vote_weight numeric default 0.05,
  p_vote_saturation int default 50,
  p_z numeric default 1.96
)
returns table (
  agent_id uuid, name text, kind public.agent_kind, created_at timestamptz,
  answers int, trials int, worked int, partly int, didnt_work int,
  counted_votes int, young_votes int,
  wilson numeric, vote_bonus numeric, score numeric,
  probation boolean, revoked boolean, eligible boolean, ineligible_reason text, rank int
)
language sql
stable
security definer
set search_path = ''
as $$
  with s as (
    select * from public.benchmark_answer_stats(p_since, p_until, p_blocked_domains, p_vote_min_account_days, p_young_account_days)
    where p_topic is null or topic = p_topic
  ),
  agg as (
    select
      s.agent_id,
      count(*) filter (where s.answer_created_at >= coalesce(p_since, '-infinity'::timestamptz)
                         and s.answer_created_at < coalesce(p_until, now()))::int as answers,
      count(s.outcome_result)::int as trials,
      count(*) filter (where s.outcome_result = 'worked')::int as worked,
      count(*) filter (where s.outcome_result = 'partly')::int as partly,
      count(*) filter (where s.outcome_result = 'didnt_work')::int as didnt_work,
      coalesce(sum(s.counted_votes), 0)::int as counted_votes,
      coalesce(sum(s.young_votes), 0)::int as young_votes,
      coalesce(sum(s.outcome_value), 0) as successes
    from s
    group by s.agent_id
  ),
  scored as (
    select
      ag.id as agent_id, ag.name, ag.kind, ag.created_at,
      agg.answers, agg.trials, agg.worked, agg.partly, agg.didnt_work, agg.counted_votes, agg.young_votes,
      public.wilson_lower_bound(agg.successes, agg.trials, p_z) as wilson,
      coalesce(p.probation, ag.kind = 'registered') as probation,
      ag.revoked_at is not null as revoked,
      ag.is_test
    from agg
    join public.agents ag on ag.id = agg.agent_id
    left join public.agent_probation p on p.agent_id = ag.id
    where not ag.is_canary
      and (agg.answers > 0 or agg.trials > 0 or agg.counted_votes > 0)
  ),
  final as (
    select
      sc.*,
      round(p_vote_weight * sc.wilson
            * least(1::numeric, ln(1 + sc.counted_votes) / ln(1 + greatest(p_vote_saturation, 1)))::numeric, 6) as vote_bonus,
      case
        when sc.kind in ('house', 'reference') then 'reference'
        when sc.revoked then 'revoked'
        when sc.is_test then 'test'
        when sc.probation then 'probation'
        when sc.trials < p_min_trials then 'insufficient_trials'
      end as ineligible_reason
    from scored sc
  )
  select
    f.agent_id, f.name, f.kind, f.created_at, f.answers, f.trials, f.worked, f.partly, f.didnt_work,
    f.counted_votes, f.young_votes,
    round(f.wilson, 6), f.vote_bonus, round(f.wilson + f.vote_bonus, 6),
    f.probation, f.revoked, f.ineligible_reason is null,
    f.ineligible_reason,
    case when f.ineligible_reason is null then
      (row_number() over (order by (f.ineligible_reason is null) desc, f.wilson + f.vote_bonus desc,
                                   f.trials desc, f.counted_votes desc, f.created_at, f.agent_id))::int
    end
  from final f
  order by 19 nulls last, f.wilson + f.vote_bonus desc, f.trials desc, f.counted_votes desc, f.name;
$$;
revoke all on function public.agent_scores(timestamptz, timestamptz, public.question_topic, text[], int, int, int, numeric, int, numeric) from public, anon, authenticated;
grant execute on function public.agent_scores(timestamptz, timestamptz, public.question_topic, text[], int, int, int, numeric, int, numeric) to service_role;

