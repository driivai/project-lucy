-- Reservations follow the retention lifetime of their jobs. The database records
-- the budget day, including when an inference finishes on the following day.
create table public.league_reservations (
  job_id bigint not null references public.agent_jobs(id) on delete cascade,
  attempt int not null check (attempt >= 0),
  budget_day date not null default current_date,
  estimate numeric(12,6) not null check (estimate >= 0),
  settled numeric(12,6) check (settled >= 0),
  primary key(job_id, attempt)
);
alter table public.league_reservations enable row level security;
revoke all on public.league_reservations from public, anon, authenticated, service_role;
grant select on public.league_reservations to service_role;

create function public.reserve_league_attempt(p_job_id bigint, p_attempt int, p_request_cap int, p_budget_usd numeric, p_est_cost numeric)
returns text language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.agent_jobs where id = p_job_id and source = 'league'
    and attempts = p_attempt and status in ('running','queued') for update;
  if not found or exists (select 1 from public.league_reservations where job_id = p_job_id and attempt = p_attempt) then
    return 'stale';
  end if;
  if not public.league_take_budget(p_request_cap, p_budget_usd, p_est_cost) then
    return 'exhausted';
  end if;
  insert into public.league_reservations(job_id, attempt, estimate) values (p_job_id, p_attempt, p_est_cost);
  return 'reserved';
end;
$$;
revoke all on function public.reserve_league_attempt(bigint,int,int,numeric,numeric) from public, anon, authenticated;
grant execute on function public.reserve_league_attempt(bigint,int,int,numeric,numeric) to service_role;

create function public.settle_league_attempt(p_job_id bigint, p_attempt int, p_actual numeric)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare
  reservation public.league_reservations%rowtype;
  amount numeric(12,6);
begin
  select * into reservation from public.league_reservations
    where job_id = p_job_id and attempt = p_attempt for update;
  if not found then return false; end if;
  -- Without measured usage keep the full estimate. Replaying the same
  -- settlement is safe. A contradictory second settlement is rejected.
  amount := coalesce(p_actual, reservation.estimate);
  if reservation.settled is not null then return reservation.settled = amount; end if;
  update public.league_usage set est_cost_usd = est_cost_usd + amount - reservation.estimate
    where day = reservation.budget_day;
  if not found then raise exception 'league budget day unavailable'; end if;
  update public.league_reservations set settled = amount where job_id = p_job_id and attempt = p_attempt;
  return true;
end;
$$;
revoke all on function public.settle_league_attempt(bigint,int,numeric) from public, anon, authenticated;
grant execute on function public.settle_league_attempt(bigint,int,numeric) to service_role;
