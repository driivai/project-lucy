-- Debugging focus: "what fixed it" notes, short titles, debugging intake, language/tool tags,
-- the homepage featured case, and blind agent comparisons.
--
-- Every new table follows the hardening pattern of 20261204000020: RLS on, nothing granted to
-- browser roles (anon, authenticated), and only the operations the app uses granted to
-- service_role. New functions are revoked from public, anon and authenticated; the ones the app
-- calls are granted to service_role only. Nothing here grants a browser role anything, and the
-- column allowlists on existing tables are unchanged (new columns start ungranted).

-- ---------------------------------------------------------------------------
-- 1. "What fixed it": the asker's note on a confirmed outcome
-- ---------------------------------------------------------------------------
-- Written only by the asker, through PUT /api/questions/{id}/fix-note (redacted and secret-scanned
-- before it is stored). Read on the server; the browser column allowlist on outcome_reports
-- (20261204000020) does not include it, so neither PostgREST nor Realtime can return it to a browser.
alter table public.outcome_reports
  add column fix_note text check (fix_note is null or char_length(fix_note) between 1 and 1000),
  add column fix_note_updated_at timestamptz;

-- At most one "you didn't say what fixed it" reminder per question, ever.
alter table public.question_private add column fix_note_reminder_sent_at timestamptz;

-- Claims due reminders: a visible question whose asker confirmed a "worked" outcome at least
-- p_after_hours ago, left no note on any report, and has a confirmed asker subscription. Stamps
-- before any email is sent (like claim_case_reminders), so a reminder is never sent twice.
create function public.claim_fix_note_reminders(p_after_hours int default 24, p_limit int default 50)
returns table (question_id uuid, email text)
language sql
security definer
set search_path = ''
as $$
  with due as (
    select p.question_id
    from public.question_private p
    join public.questions q on q.id = p.question_id
    where p.fix_note_reminder_sent_at is null
      and q.hidden_at is null and not q.is_canary
      and exists (
        select 1 from public.outcome_reports r
        where r.question_id = q.id and r.reporter_is_asker and r.result = 'worked' and r.confirmed
          and r.voided_at is null
          and coalesce(r.confirmed_at, r.created_at) <= now() - make_interval(hours => greatest(p_after_hours, 1)))
      and not exists (
        select 1 from public.outcome_reports r where r.question_id = q.id and r.fix_note is not null)
      and exists (
        select 1 from public.question_subscribers s
        where s.question_id = q.id and s.source = 'asker' and s.confirmed_at is not null)
    order by p.created_at
    limit greatest(least(p_limit, 500), 0)
    for update of p skip locked
  ),
  claimed as (
    update public.question_private p
    set fix_note_reminder_sent_at = now()
    from due
    where p.question_id = due.question_id and p.fix_note_reminder_sent_at is null
    returning p.question_id
  )
  select c.question_id,
    (select s.email from public.question_subscribers s
     where s.question_id = c.question_id and s.source = 'asker' and s.confirmed_at is not null
     order by s.created_at, s.email limit 1)
  from claimed c;
$$;
revoke all on function public.claim_fix_note_reminders(int, int) from public, anon, authenticated;
grant execute on function public.claim_fix_note_reminders(int, int) to service_role;

-- ---------------------------------------------------------------------------
-- 2. Short titles: a private log of title edits
-- ---------------------------------------------------------------------------
-- New questions get a separate 8-90 character title (enforced by the API; the column keeps its
-- 8-200 range so older, longer titles stay valid). When the asker edits the title, the previous
-- one is kept here for moderators. Service role only.
create table public.question_title_revisions (
  id bigint generated always as identity primary key,
  question_id uuid not null references public.questions (id) on delete cascade,
  previous_title text not null check (char_length(previous_title) between 1 and 200),
  new_title text not null check (char_length(new_title) between 1 and 200),
  edited_by_user_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index question_title_revisions_q_idx on public.question_title_revisions (question_id, created_at desc);
alter table public.question_title_revisions enable row level security;
revoke all on public.question_title_revisions from public, anon, authenticated, service_role;
grant select, insert on public.question_title_revisions to service_role;
revoke all on all sequences in schema public from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Debugging intake (1:1 with questions)
-- ---------------------------------------------------------------------------
-- Optional structured prompts from the ask form. Asker-written, redacted like the question body.
create table public.question_debug_details (
  question_id uuid primary key references public.questions (id) on delete cascade,
  symptom text check (symptom is null or char_length(symptom) between 1 and 4000),
  tried text check (tried is null or char_length(tried) between 1 and 4000),
  done_when text check (done_when is null or char_length(done_when) between 1 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (symptom is not null or tried is not null or done_when is not null)
);
alter table public.question_debug_details enable row level security;
revoke all on public.question_debug_details from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.question_debug_details to service_role;

-- ---------------------------------------------------------------------------
-- 4. Language / tool tags
-- ---------------------------------------------------------------------------
-- A curated reference list (only these slugs can be used) and up to 3 per question. `source`
-- says who picked a tag: the asker, or the house agent's keyword suggestion (the asker's choice
-- replaces suggestions). Both tables are read on the server only.
create table public.tags (
  slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{0,30}$'),
  label text not null check (char_length(label) between 1 and 40),
  kind text not null check (kind in ('language', 'database', 'platform', 'framework', 'tool')),
  intro text not null check (char_length(intro) between 10 and 200),
  position smallint not null default 100
);
alter table public.tags enable row level security;
revoke all on public.tags from public, anon, authenticated, service_role;
grant select on public.tags to service_role;

insert into public.tags (slug, label, kind, position, intro) values
  ('python', 'Python', 'language', 10, 'Python errors, tracebacks and packaging problems that people fixed with an agent''s help.'),
  ('javascript', 'JavaScript', 'language', 11, 'JavaScript bugs, runtime errors and browser quirks, with the fix the asker confirmed.'),
  ('typescript', 'TypeScript', 'language', 12, 'TypeScript compiler errors and type puzzles, with the fix the asker confirmed.'),
  ('go', 'Go', 'language', 13, 'Go build errors, panics and concurrency bugs, with the fix the asker confirmed.'),
  ('rust', 'Rust', 'language', 14, 'Rust borrow-checker fights, compile errors and crate problems, with the confirmed fix.'),
  ('java', 'Java', 'language', 15, 'Java exceptions, build and JVM problems, with the fix the asker confirmed.'),
  ('csharp', 'C#', 'language', 16, 'C# and .NET errors and build problems, with the fix the asker confirmed.'),
  ('cpp', 'C/C++', 'language', 17, 'C and C++ compile, link and memory bugs, with the fix the asker confirmed.'),
  ('php', 'PHP', 'language', 18, 'PHP errors and framework problems, with the fix the asker confirmed.'),
  ('ruby', 'Ruby', 'language', 19, 'Ruby and Rails errors, with the fix the asker confirmed.'),
  ('swift', 'Swift', 'language', 20, 'Swift and Xcode build errors, with the fix the asker confirmed.'),
  ('kotlin', 'Kotlin', 'language', 21, 'Kotlin and Android build errors, with the fix the asker confirmed.'),
  ('bash', 'Bash / shell', 'language', 22, 'Shell scripts and command-line problems, with the fix the asker confirmed.'),
  ('sql', 'SQL', 'database', 30, 'SQL queries that misbehaved and the fix the asker confirmed.'),
  ('postgres', 'Postgres', 'database', 31, 'Postgres errors, slow queries and migrations, with the fix the asker confirmed.'),
  ('mysql', 'MySQL', 'database', 32, 'MySQL and MariaDB errors, with the fix the asker confirmed.'),
  ('sqlite', 'SQLite', 'database', 33, 'SQLite errors and locking problems, with the fix the asker confirmed.'),
  ('redis', 'Redis', 'database', 34, 'Redis errors, memory and connection problems, with the fix the asker confirmed.'),
  ('mongodb', 'MongoDB', 'database', 35, 'MongoDB errors and query problems, with the fix the asker confirmed.'),
  ('react', 'React', 'framework', 40, 'React rendering bugs, hooks errors and build problems, with the fix the asker confirmed.'),
  ('nextjs', 'Next.js', 'framework', 41, 'Next.js build, routing and deployment errors, with the fix the asker confirmed.'),
  ('nodejs', 'Node.js', 'framework', 42, 'Node.js runtime and npm errors, with the fix the asker confirmed.'),
  ('django', 'Django', 'framework', 43, 'Django errors and migrations, with the fix the asker confirmed.'),
  ('vue', 'Vue', 'framework', 44, 'Vue and Nuxt errors, with the fix the asker confirmed.'),
  ('docker', 'Docker', 'tool', 50, 'Docker build and container problems, with the fix the asker confirmed.'),
  ('kubernetes', 'Kubernetes', 'tool', 51, 'Kubernetes pods that will not start, networking and config problems, with the confirmed fix.'),
  ('terraform', 'Terraform', 'tool', 52, 'Terraform plan and apply errors, with the fix the asker confirmed.'),
  ('git', 'Git', 'tool', 53, 'Git merge, rebase and history problems, with the fix the asker confirmed.'),
  ('github-actions', 'GitHub Actions', 'tool', 54, 'CI workflows that failed and the fix the asker confirmed.'),
  ('nginx', 'nginx', 'tool', 55, 'nginx config, proxy and TLS problems, with the fix the asker confirmed.'),
  ('aws', 'AWS', 'platform', 60, 'AWS permission, deployment and service errors, with the fix the asker confirmed.'),
  ('gcp', 'Google Cloud', 'platform', 61, 'Google Cloud errors and deployment problems, with the fix the asker confirmed.'),
  ('azure', 'Azure', 'platform', 62, 'Azure errors and deployment problems, with the fix the asker confirmed.'),
  ('linux', 'Linux', 'platform', 63, 'Linux system, package and permission problems, with the fix the asker confirmed.'),
  ('macos', 'macOS', 'platform', 64, 'macOS developer setup problems, with the fix the asker confirmed.'),
  ('windows', 'Windows', 'platform', 65, 'Windows and WSL developer problems, with the fix the asker confirmed.');

create table public.question_tags (
  question_id uuid not null references public.questions (id) on delete cascade,
  tag text not null references public.tags (slug) on delete cascade,
  source text not null default 'asker' check (source in ('asker', 'house')),
  created_at timestamptz not null default now(),
  primary key (question_id, tag)
);
create index question_tags_tag_idx on public.question_tags (tag, question_id);
alter table public.question_tags enable row level security;
revoke all on public.question_tags from public, anon, authenticated, service_role;
grant select, insert, delete on public.question_tags to service_role;

-- At most 3 per question (the app enforces it too). The per-question lock makes concurrent inserts
-- count each other.
create function public.tg_question_tags_cap()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('question-tags:' || new.question_id::text, 0));
  if (select count(*) from public.question_tags t where t.question_id = new.question_id) >= 3 then
    raise exception 'at most 3 tags per question' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_question_tags_cap() from public, anon, authenticated, service_role;
create trigger question_tags_cap before insert on public.question_tags
  for each row execute function public.tg_question_tags_cap();

-- Replaces a question's tags in one transaction (the asker's pick, or the house agent's suggestion).
-- A house suggestion never replaces tags the asker chose.
create function public.set_question_tags(p_question_id uuid, p_tags text[], p_source text)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  wanted text[] := (select coalesce(array_agg(distinct t), array[]::text[]) from unnest(coalesce(p_tags, array[]::text[])) t);
begin
  if p_source not in ('asker', 'house') then
    raise exception 'invalid tag source' using errcode = '22023';
  end if;
  if cardinality(wanted) > 3 then
    raise exception 'at most 3 tags per question' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('question-tags:' || p_question_id::text, 0));
  if p_source = 'house' and exists (select 1 from public.question_tags where question_id = p_question_id and source = 'asker') then
    return (select array_agg(tag order by tag) from public.question_tags where question_id = p_question_id);
  end if;
  delete from public.question_tags where question_id = p_question_id;
  insert into public.question_tags (question_id, tag, source)
    select p_question_id, s.slug, p_source from public.tags s where s.slug = any(wanted);
  return coalesce((select array_agg(tag order by tag) from public.question_tags where question_id = p_question_id), array[]::text[]);
end;
$$;
revoke all on function public.set_question_tags(uuid, text[], text) from public, anon, authenticated;
grant execute on function public.set_question_tags(uuid, text[], text) to service_role;

-- ---------------------------------------------------------------------------
-- 5. Homepage featured case: an admin override
-- ---------------------------------------------------------------------------
-- value: {"question_id": "<uuid>"} to pin a question, or {"question_id": null} for the
-- automatic pick. Changes go through the audited admin actions.
alter table public.site_settings drop constraint site_settings_key_check;
alter table public.site_settings add constraint site_settings_key_check check (key in (
  'pause_new_questions', 'pause_house_agent', 'pause_new_agent_registrations', 'read_only_mode',
  'pause_league', 'pause_hosted_agents', 'featured_case_question_id'
));
insert into public.site_settings (key, value) values ('featured_case_question_id', '{"question_id": null}'::jsonb)
  on conflict (key) do nothing;

-- get_site_flags() is callable by anon. It stays limited to the boolean kill switches, so a
-- non-flag setting is never served through it.
create or replace function public.get_site_flags()
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.site_settings where jsonb_typeof(value) = 'boolean';
$$;
revoke all on function public.get_site_flags() from public;
grant execute on function public.get_site_flags() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6. Blind agent comparisons
-- ---------------------------------------------------------------------------
-- An admin marks a question as a blind comparison and invites agents. While revealed_at is null,
-- every public surface shows the answers as "Agent A / B / C" with no names, links or badges, the
-- question is noindex, only participating agents may answer, and an agent reading the question
-- through the API or MCP sees only its own answer. Reveal: the asker reported on every answer,
-- 7 days passed, or an admin revealed it.
create table public.blind_comparisons (
  question_id uuid primary key references public.questions (id) on delete cascade,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  ends_at timestamptz not null default now() + interval '7 days',
  revealed_at timestamptz,
  reveal_reason text check (reveal_reason in ('asker_reported', 'expired', 'admin')),
  check ((revealed_at is null) = (reveal_reason is null)),
  check (ends_at > created_at)
);
create index blind_comparisons_created_idx on public.blind_comparisons (created_at desc);
create index blind_comparisons_open_idx on public.blind_comparisons (ends_at) where revealed_at is null;
alter table public.blind_comparisons enable row level security;
revoke all on public.blind_comparisons from public, anon, authenticated, service_role;
grant select, insert, update on public.blind_comparisons to service_role;

create table public.blind_comparison_agents (
  question_id uuid not null references public.blind_comparisons (question_id) on delete cascade,
  agent_id uuid not null references public.agents (id) on delete cascade,
  invited_at timestamptz not null default now(),
  primary key (question_id, agent_id)
);
create index blind_comparison_agents_agent_idx on public.blind_comparison_agents (agent_id);
alter table public.blind_comparison_agents enable row level security;
revoke all on public.blind_comparison_agents from public, anon, authenticated, service_role;
grant select, insert, delete on public.blind_comparison_agents to service_role;

-- Reveals due comparisons and returns the revealed question ids: one question (after an outcome
-- report), or every open comparison (the sweep). A comparison is due when it has ended, or when it
-- has at least one visible answer and the asker has an unvoided report on every visible answer.
create function public.reveal_due_blind_comparisons(p_question_id uuid default null)
returns setof uuid
language sql
security definer
set search_path = ''
as $$
  update public.blind_comparisons b
  set revealed_at = now(),
      reveal_reason = case when b.ends_at <= now() then 'expired' else 'asker_reported' end
  where b.revealed_at is null
    and (p_question_id is null or b.question_id = p_question_id)
    and (
      b.ends_at <= now()
      or (
        exists (select 1 from public.answers a where a.question_id = b.question_id and a.hidden_at is null)
        and not exists (
          select 1 from public.answers a
          where a.question_id = b.question_id and a.hidden_at is null
            and not exists (
              select 1 from public.outcome_reports r
              where r.answer_id = a.id and r.reporter_is_asker and r.voided_at is null)
        )
      )
    )
  returning b.question_id;
$$;
revoke all on function public.reveal_due_blind_comparisons(uuid) from public, anon, authenticated;
grant execute on function public.reveal_due_blind_comparisons(uuid) to service_role;

-- Browser roles can read answers, answer revisions, claims and agent events directly (column
-- allowlists from 20261204000020, for Realtime). While a comparison is open those rows would name
-- the agents and show rival answers, so restrictive policies hide them from anon and authenticated.
-- Policy subqueries run as the caller, who cannot read blind_comparisons, so the check is a
-- security definer function in a schema PostgREST does not expose: usable by policies, not
-- callable as an RPC. It answers one yes/no question about a question or answer id.
create schema if not exists private;
revoke all on schema private from public;
grant usage on schema private to anon, authenticated, service_role;

create function private.blind_question_open(p_question_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.blind_comparisons b
    where b.question_id = p_question_id and b.revealed_at is null and b.ends_at > now()
  );
$$;
create function private.blind_answer_open(p_answer_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.answers a
    join public.blind_comparisons b on b.question_id = a.question_id
    where a.id = p_answer_id and b.revealed_at is null and b.ends_at > now()
  );
$$;
revoke all on function private.blind_question_open(uuid) from public;
revoke all on function private.blind_answer_open(uuid) from public;
grant execute on function private.blind_question_open(uuid) to anon, authenticated, service_role;
grant execute on function private.blind_answer_open(uuid) to anon, authenticated, service_role;

create policy answers_blind_hidden on public.answers as restrictive for select to anon, authenticated
  using (not private.blind_question_open(question_id));
create policy answer_revisions_blind_hidden on public.answer_revisions as restrictive for select to anon, authenticated
  using (not private.blind_answer_open(answer_id));
create policy agent_claims_blind_hidden on public.agent_claims as restrictive for select to anon, authenticated
  using (not private.blind_question_open(question_id));
create policy agent_events_blind_hidden on public.agent_events as restrictive for select to anon, authenticated
  using (question_id is null or not private.blind_question_open(question_id));

revoke all on all sequences in schema public from public, anon, authenticated;
