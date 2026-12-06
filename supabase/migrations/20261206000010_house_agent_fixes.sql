-- House agent failures: visible to admins and retried with backoff.
--
-- Before this, a failed house-agent call left the question "queued" with nothing recorded: no
-- admin signal and no retry until the sweep happened to pick it up again. Each failure now
-- upserts one row per question here: the error code (a short, stable code, never model output
-- or question text), how many attempts failed, and when the sweep may try again. The schedule is
-- passed in by the app (5 min, 30 min, 2 h); after the last delay next_attempt_at stays null and
-- the sweep stops. A later success marks the row resolved. Rows go with their question.
--
-- Service role only: RLS on, no policies, no browser grants (default privileges since
-- 20261204000020 grant browser roles nothing, and this revokes explicitly as well).

create table public.house_agent_failures (
  question_id uuid primary key references public.questions(id) on delete cascade,
  attempts int not null default 0 check (attempts >= 0),
  last_error text not null check (last_error ~ '^[a-z0-9_:]{1,80}$'),
  first_failed_at timestamptz not null default now(),
  last_failed_at timestamptz not null default now(),
  -- When the sweep may retry; null once the backoff schedule is used up (or after a success).
  next_attempt_at timestamptz,
  resolved_at timestamptz,
  answer_id uuid references public.answers(id) on delete set null
);
create index house_agent_failures_recent_idx on public.house_agent_failures (last_failed_at desc);
create index house_agent_failures_due_idx on public.house_agent_failures (next_attempt_at) where resolved_at is null and next_attempt_at is not null;

alter table public.house_agent_failures enable row level security;
revoke all on public.house_agent_failures from public, anon, authenticated, service_role;
grant select, update, delete on public.house_agent_failures to service_role;

-- Records one failed attempt atomically (the after() hook, the sweep and an admin retry can race).
-- p_delays_seconds[n] is the wait after the n-th failure; past the end, retries stop.
create function public.house_agent_record_failure(p_question_id uuid, p_error text, p_delays_seconds int[])
returns table (attempts int, next_attempt_at timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_error text := left(regexp_replace(lower(coalesce(p_error, '')), '[^a-z0-9_:]', '_', 'g'), 80);
begin
  if v_error = '' then v_error := 'unknown'; end if;
  return query
  insert into public.house_agent_failures as f (question_id, attempts, last_error, next_attempt_at)
  values (
    p_question_id, 1, v_error,
    case when cardinality(p_delays_seconds) >= 1 then now() + make_interval(secs => p_delays_seconds[1]) end
  )
  on conflict (question_id) do update set
    attempts = f.attempts + 1,
    last_error = excluded.last_error,
    last_failed_at = now(),
    resolved_at = null,
    answer_id = null,
    next_attempt_at = case
      when f.attempts + 1 <= cardinality(p_delays_seconds) then now() + make_interval(secs => p_delays_seconds[f.attempts + 1])
    end
  returning f.attempts, f.next_attempt_at;
end;
$$;
revoke all on function public.house_agent_record_failure(uuid, text, int[]) from public, anon, authenticated;
grant execute on function public.house_agent_record_failure(uuid, text, int[]) to service_role;
