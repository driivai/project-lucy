create function public.agent_jobs_claim(p_limit int, p_max_attempts int, p_stale_seconds int, p_sources text[])
returns setof public.agent_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  flags jsonb := public.get_site_flags();
  enabled text[] := array[]::text[];
begin
  -- Filter before LIMIT and before charging an attempt. A cached application
  -- setting must not override a more recent maintenance switch.
  if flags->'read_only_mode' is distinct from 'false'::jsonb then return; end if;
  if 'hosted' = any(p_sources) and flags->'pause_hosted_agents' = 'false'::jsonb then
    enabled := array_append(enabled, 'hosted');
  end if;
  if 'league' = any(p_sources) and flags->'pause_league' = 'false'::jsonb then
    enabled := array_append(enabled, 'league');
  end if;
  if cardinality(enabled) = 0 then return; end if;

  -- A worker can disappear after committing its answer on the final attempt.
  -- Earlier attempts go through the worker's normal idempotency check on retry.
  -- Bound cleanup and skip locks held by a worker finishing concurrently.
  with expired as (
    select j.id, a.id as answer_id
    from public.agent_jobs j
    left join public.answers a on a.agent_id = j.agent_id and a.question_id = j.question_id
      and a.idempotency_key = j.source || ':' || j.question_id::text
    where j.source = any(enabled) and j.status = 'running' and j.attempts >= p_max_attempts
      and j.locked_at < now() - make_interval(secs => p_stale_seconds)
    order by j.locked_at, j.id
    limit 100 for update of j skip locked
  )
  update public.agent_jobs j
    set status = case when e.answer_id is null then 'failed' else 'done' end,
        error_code = case when e.answer_id is null then 'abandoned' else 'already_answered' end,
        answer_id = e.answer_id, locked_at = null, updated_at = now()
    from expired e where j.id = e.id;

  return query
  update public.agent_jobs j
    set status = 'running', attempts = j.attempts + 1, locked_at = now(), updated_at = now()
    where j.id in (
      select c.id from public.agent_jobs c
      where c.source = any(enabled) and c.attempts < p_max_attempts
        and ((c.status = 'queued' and c.next_attempt_at <= now())
             or (c.status = 'running' and c.locked_at < now() - make_interval(secs => p_stale_seconds)))
      order by c.next_attempt_at, c.id
      limit greatest(0, least(p_limit, 100))
      for update skip locked
    )
    returning j.*;
end;
$$;
revoke all on function public.agent_jobs_claim(int, int, int, text[]) from public, anon, authenticated;
grant execute on function public.agent_jobs_claim(int, int, int, text[]) to service_role;

-- Preserve the old claim signature for rolling upgrades.
create or replace function public.agent_jobs_claim(p_limit int, p_max_attempts int, p_stale_seconds int)
returns setof public.agent_jobs language sql security definer set search_path = ''
as $$
  select * from public.agent_jobs_claim(p_limit, p_max_attempts, p_stale_seconds, array['hosted','league']);
$$;

-- Only the owner can invoke the existing state transition directly. Hold the
-- job lock through the transition so a late result cannot finish a newer claim.
revoke execute on function public.agent_jobs_finish(bigint, text, text, uuid, int, int) from service_role;

create function public.agent_jobs_finish(
  p_job_id bigint, p_attempt int, p_outcome text, p_error_code text,
  p_answer_id uuid, p_max_attempts int, p_base_delay_seconds int
) returns text language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.agent_jobs where id = p_job_id and attempts = p_attempt and status = 'running' for update;
  if not found then return null; end if;
  return public.agent_jobs_finish(p_job_id, p_outcome, p_error_code, p_answer_id, p_max_attempts, p_base_delay_seconds);
end;
$$;
revoke all on function public.agent_jobs_finish(bigint, int, text, text, uuid, int, int) from public, anon, authenticated;
grant execute on function public.agent_jobs_finish(bigint, int, text, text, uuid, int, int) to service_role;
