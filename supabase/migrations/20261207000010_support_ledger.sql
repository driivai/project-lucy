-- "Keep the model running" (/support): what the house agent costs this month, against donations.
--
--   house_agent_calls        one row per house-agent model request (every attempt, failed ones
--                            included): model, token counts (null when the provider reported no
--                            usage) and the question, if it still exists. The name differs from
--                            the brief's "house_agent_usage" because that table already exists:
--                            it is the per-day request counter behind house_agent_take_budget.
--   support_ledger           donations recorded from verified Stripe webhooks: event id (for
--                            idempotency), once/monthly, amount (negative for refunds), currency
--                            and time. Nothing that identifies a donor: no email, name, customer
--                            id or address.
--   support_month_summary()  this calendar month (America/New_York): model cost from the token
--                            counts and the prices passed in, hosting, USD donations, call counts.
--
-- Both tables are server-only: RLS on, no browser grants, service_role only (the hardening pattern
-- of 20261204000020). Prices and hosting are arguments, so the values stay in the app's env.

-- ---------------------------------------------------------------------------
-- house_agent_calls
-- ---------------------------------------------------------------------------
create table public.house_agent_calls (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  model text not null check (char_length(model) between 1 and 200),
  prompt_tokens integer check (prompt_tokens is null or prompt_tokens >= 0),
  completion_tokens integer check (completion_tokens is null or completion_tokens >= 0),
  question_id uuid references public.questions (id) on delete set null,
  ok boolean not null
);
create index house_agent_calls_created_at_idx on public.house_agent_calls (created_at);
alter table public.house_agent_calls enable row level security;
revoke all on public.house_agent_calls from public, anon, authenticated, service_role;
grant select, insert on public.house_agent_calls to service_role;
grant usage on sequence public.house_agent_calls_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- support_ledger
-- ---------------------------------------------------------------------------
create table public.support_ledger (
  id bigint generated always as identity primary key,
  stripe_event_id text not null unique check (stripe_event_id ~ '^evt_[A-Za-z0-9_]{1,250}$'),
  kind text not null check (kind in ('once', 'monthly')),
  amount_cents integer not null check (amount_cents <> 0),
  currency text not null check (currency ~ '^[a-z]{3}$'),
  created_at timestamptz not null default now()
);
create index support_ledger_created_at_idx on public.support_ledger (created_at);
alter table public.support_ledger enable row level security;
-- Append-only from the app: the webhook inserts (on conflict do nothing); nothing updates or deletes.
revoke all on public.support_ledger from public, anon, authenticated, service_role;
grant select, insert on public.support_ledger to service_role;
grant usage on sequence public.support_ledger_id_seq to service_role;

-- ---------------------------------------------------------------------------
-- support_month_summary()
-- ---------------------------------------------------------------------------
-- The month is the America/New_York calendar month containing p_now (DST handled by the zone).
-- model_cost_usd = prompt tokens x input price + completion tokens x output price (USD per
-- million), over calls with reported usage, rounded UP to the cent. Calls without usage are
-- counted in unknown_usage_calls and cost nothing here. donated_usd sums USD rows only (refunds
-- are negative rows); other currencies are stored but left out.
create function public.support_month_summary(
  p_price_input_per_m numeric,
  p_price_output_per_m numeric,
  p_hosting_usd numeric,
  p_now timestamptz default now()
)
returns table (
  month_start date,
  model_cost_usd numeric,
  hosting_usd numeric,
  donated_usd numeric,
  calls bigint,
  unknown_usage_calls bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_local_start timestamp := date_trunc('month', p_now at time zone 'America/New_York');
  v_from timestamptz := v_local_start at time zone 'America/New_York';
  v_to timestamptz := (v_local_start + interval '1 month') at time zone 'America/New_York';
begin
  if p_price_input_per_m is null or p_price_output_per_m is null or p_hosting_usd is null
     or p_price_input_per_m < 0 or p_price_output_per_m < 0 or p_hosting_usd < 0 then
    raise exception 'prices and hosting must be non-negative numbers' using errcode = '22023';
  end if;
  return query
  with usage as (
    select
      count(*) as n,
      count(*) filter (where c.prompt_tokens is null or c.completion_tokens is null) as unknown_n,
      coalesce(sum(c.prompt_tokens) filter (where c.prompt_tokens is not null and c.completion_tokens is not null), 0)::numeric as prompt,
      coalesce(sum(c.completion_tokens) filter (where c.prompt_tokens is not null and c.completion_tokens is not null), 0)::numeric as completion
    from public.house_agent_calls c
    where c.created_at >= v_from and c.created_at < v_to
  ),
  gifts as (
    select coalesce(sum(l.amount_cents), 0)::numeric as cents
    from public.support_ledger l
    where l.currency = 'usd' and l.created_at >= v_from and l.created_at < v_to
  )
  select
    v_local_start::date,
    ceil((u.prompt * p_price_input_per_m + u.completion * p_price_output_per_m) / 10000) / 100,
    round(p_hosting_usd, 2),
    g.cents / 100,
    u.n,
    u.unknown_n
  from usage u, gifts g;
end;
$$;
revoke all on function public.support_month_summary(numeric, numeric, numeric, timestamptz) from public, anon, authenticated;
grant execute on function public.support_month_summary(numeric, numeric, numeric, timestamptz) to service_role;
