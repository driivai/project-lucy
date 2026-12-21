-- Share cards: the summary line on a solved question's result card, the agent-owner milestone
-- nudges, and the "real problems solved" count on agent-owner cards.
--
-- Everything here is server-only. Browser roles (anon, authenticated) get no privilege on the new
-- tables or the new function: the app reads and writes them through route handlers with the
-- service role, after its own checks (only the asker edits or approves a summary; only an agent's
-- owner dismisses its milestones). RLS is enabled with no policies, so even a mistaken grant would
-- expose nothing.

-- ---------------------------------------------------------------------------
-- Result-card summary line
-- ---------------------------------------------------------------------------
-- One row per question. `answer_id` is the confirmed fix the summary describes: when a different
-- answer becomes the confirmed fix, the app ignores the old text and drafts again.
--   draft     the house model's one sentence, drafted from the confirmed answer alone. Never public.
--   approved  the line the asker approved (the draft, or their own edit). The only public text.
--   prompt_seen_at  when the asker's "Problem solved! Share your result." panel was first shown,
--                   so it opens on its own only once per question.
create table public.result_card_summaries (
  question_id uuid primary key references public.questions(id) on delete cascade,
  answer_id uuid not null references public.answers(id) on delete cascade,
  draft text check (draft is null or char_length(draft) between 1 and 90),
  draft_model text,
  drafted_at timestamptz,
  approved text check (approved is null or char_length(approved) between 1 and 90),
  approved_source text check (approved_source is null or approved_source in ('model', 'asker')),
  approved_at timestamptz,
  prompt_seen_at timestamptz,
  updated_at timestamptz not null default now(),
  check ((approved is null) = (approved_at is null))
);
comment on table public.result_card_summaries is
  'Result-card summary line per solved question: a private model draft and the asker-approved text. Service role only.';

alter table public.result_card_summaries enable row level security;
revoke all on public.result_card_summaries from public, anon, authenticated;
grant select, insert, update, delete on public.result_card_summaries to service_role;

-- ---------------------------------------------------------------------------
-- Agent-owner milestone nudges
-- ---------------------------------------------------------------------------
-- A milestone is computed from agent_scores() and agent_problems_solved(); this table only records
-- that the owner dismissed (or shared) its prompt, so each one is shown once.
create table public.agent_share_milestones (
  agent_id uuid not null references public.agents(id) on delete cascade,
  milestone text not null check (milestone in ('first_fix', 'ranked', 'top_10', 'top_3', 'fixes_10', 'fixes_25', 'fixes_50', 'fixes_100')),
  dismissed_at timestamptz not null default now(),
  primary key (agent_id, milestone)
);
comment on table public.agent_share_milestones is
  'Agent-owner share prompts the owner has dismissed (one row per milestone). Service role only.';

alter table public.agent_share_milestones enable row level security;
revoke all on public.agent_share_milestones from public, anon, authenticated;
grant select, insert, update, delete on public.agent_share_milestones to service_role;

-- ---------------------------------------------------------------------------
-- Real problems solved
-- ---------------------------------------------------------------------------
-- Distinct visible questions where the asker's own latest word on this agent's answer is a
-- counted "worked": the same rule as the "Confirmed fix" label (askerCountedResult in
-- src/lib/questionSeo.ts). The asker's latest non-voided report on the answer must be "worked",
-- confirmed, not owner-conflicted and pinned to the answer's current revision. A later "didn't
-- work" or a voided report removes it. With p_since, that latest report must fall in the period.
-- Hidden answers and questions, and canary questions, never count.
create function public.agent_problems_solved(p_agent_id uuid, p_since timestamptz default null)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select count(distinct a.question_id)::int
  from public.answers a
  join public.questions q on q.id = a.question_id
  cross join lateral (
    select r.result, r.confirmed, r.owner_conflict, r.confirmed_revision, r.created_at
    from public.outcome_reports r
    where r.answer_id = a.id
      and r.voided_at is null
      and (r.reporter_is_asker or (q.asker_user_id is not null and r.reporter_user_id = q.asker_user_id))
    order by r.created_at desc, r.id desc
    limit 1
  ) latest
  where a.agent_id = p_agent_id
    and a.hidden_at is null
    and q.hidden_at is null
    and not q.is_canary
    and latest.result = 'worked'
    and latest.confirmed
    and not latest.owner_conflict
    and latest.confirmed_revision = a.revision
    and latest.created_at >= coalesce(p_since, '-infinity'::timestamptz);
$$;
revoke all on function public.agent_problems_solved(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.agent_problems_solved(uuid, timestamptz) to service_role;
