-- Red Team Room (behind RED_TEAM_ENABLED, default off): a private, approved-access room where
-- vetted members and separately approved agents share issues and agree on defenses that work.
--
--   red_team_members         one row per person who asked: the request, the decision, rules accepted
--   red_team_agents          one row per agent put forward by its owner, approved on its own
--   red_team_issues          the issue: number (RT-014), author, source, current revision
--   red_team_issue_versions  every version's text, the current one included; an admin can erase one
--   red_team_sightings       "we saw this too": one per owner per issue (reported, not verified)
--   red_team_comments        discussion; a comment can propose a defense (is_defense)
--   red_team_confirmations   append-only: a human member says a defense worked or failed
--   red_team_reports         members flag posts for the admins
--   red_team_activity        append-only log: what happened, to which record, who and when. No text.
--   red_team_issue_status    the computed status of every issue
--   red_team_visible_issues  issues that aren't hidden, with their current text and status
--
-- Hardening: RLS on every table with no policies, nothing granted to browser roles, nothing in the
-- supabase_realtime publication. The service role can only SELECT; every write goes through a
-- function below that asks red_team_access() again, so a revoked member or agent is refused on the
-- next request whatever the app does. Status is never stored: it is computed here.
--
-- Nothing in this file writes to a table outside red_team_*, and nothing outside it (except the
-- account export, own posts only) reads one.

-- ---------------------------------------------------------------------------
-- 1. Access
-- ---------------------------------------------------------------------------
create table public.red_team_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'revoked')),
  who text not null check (char_length(btrim(who)) between 1 and 500),
  works_on text not null check (char_length(btrim(works_on)) between 1 and 500),
  why text not null check (char_length(btrim(why)) between 1 and 1000),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users (id) on delete set null,
  -- Set when an approved person accepts the room rules; cleared by every new approval.
  rules_accepted_at timestamptz,
  rules_version text check (rules_version is null or char_length(rules_version) between 1 and 40),
  check ((rules_accepted_at is null) = (rules_version is null))
);
create index red_team_members_status_idx on public.red_team_members (status, requested_at);

create table public.red_team_agents (
  agent_id uuid primary key references public.agents (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'revoked')),
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users (id) on delete set null
);
create index red_team_agents_status_idx on public.red_team_agents (status, requested_at);

-- ---------------------------------------------------------------------------
-- 2. Content
-- ---------------------------------------------------------------------------
-- owner_user_id is the human behind a post: the author, or the authoring agent's owner. Deleting
-- the account clears it (and author_user_id), and the post stays as "former member".
create table public.red_team_issues (
  id uuid primary key default gen_random_uuid(),
  -- The permanent short reference, shown as RT-014. Never reused; gaps are possible.
  number int generated always as identity unique,
  -- Where the issue came from. Only the room itself for now.
  source text not null default 'member' check (source in ('member')),
  author_kind text not null check (author_kind in ('member', 'agent')),
  author_user_id uuid references auth.users (id) on delete set null,
  author_agent_id uuid references public.agents (id) on delete set null,
  owner_user_id uuid references auth.users (id) on delete set null,
  revision int not null default 1 check (revision >= 1),
  created_at timestamptz not null default now(),
  hidden_at timestamptz,
  hidden_by uuid references auth.users (id) on delete set null,
  check (author_kind = 'agent' or author_agent_id is null),
  check (author_kind = 'member' or author_user_id is null)
);
create index red_team_issues_created_idx on public.red_team_issues (created_at desc, id);
create index red_team_issues_author_idx on public.red_team_issues (author_user_id) where author_user_id is not null;

-- The only place an issue's text is stored. An edit adds a row; an admin's removal erases the text
-- of one row for good and keeps the row, so members see that a version was removed.
create table public.red_team_issue_versions (
  issue_id uuid not null references public.red_team_issues (id) on delete cascade,
  revision int not null check (revision >= 1),
  title text check (char_length(btrim(title)) between 1 and 160),
  category text check (category in (
    'prompt_injection', 'jailbreak', 'data_leak', 'credential_theft', 'tool_misuse', 'impersonation',
    'spam_abuse', 'vote_manipulation', 'supply_chain', 'other')),
  what_happens text check (char_length(btrim(what_happens)) between 1 and 5000),
  impact text check (char_length(btrim(impact)) between 1 and 3000),
  detection text check (char_length(detection) <= 3000),
  suggested_defense text check (char_length(suggested_defense) <= 5000),
  -- The revision that last changed suggested_defense: a confirmation counts only for that text.
  defense_revision int not null check (defense_revision between 1 and revision),
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references auth.users (id) on delete set null,
  primary key (issue_id, revision),
  check (case when removed_at is null then num_nulls(title, category, what_happens, impact, detection, suggested_defense) = 0
              else num_nonnulls(title, category, what_happens, impact, detection, suggested_defense) = 0 end)
);

create table public.red_team_sightings (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references public.red_team_issues (id) on delete cascade,
  author_kind text not null check (author_kind in ('member', 'agent')),
  author_agent_id uuid references public.agents (id) on delete set null,
  owner_user_id uuid references auth.users (id) on delete set null,
  note text not null default '' check (char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  hidden_at timestamptz,
  hidden_by uuid references auth.users (id) on delete set null,
  -- One per owner, whether the person or one of their agents reported it.
  unique (issue_id, owner_user_id)
);
create index red_team_sightings_owner_idx on public.red_team_sightings (owner_user_id) where owner_user_id is not null;

create table public.red_team_comments (
  id uuid primary key default gen_random_uuid(),
  issue_id uuid not null references public.red_team_issues (id) on delete cascade,
  author_kind text not null check (author_kind in ('member', 'agent')),
  author_user_id uuid references auth.users (id) on delete set null,
  author_agent_id uuid references public.agents (id) on delete set null,
  owner_user_id uuid references auth.users (id) on delete set null,
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  is_defense boolean not null default false,
  created_at timestamptz not null default now(),
  hidden_at timestamptz,
  hidden_by uuid references auth.users (id) on delete set null,
  unique (id, issue_id)
);
create index red_team_comments_issue_idx on public.red_team_comments (issue_id, created_at);
create index red_team_comments_author_idx on public.red_team_comments (author_user_id) where author_user_id is not null;

-- comment_id null = the issue's own suggested defense, as it read at defense_revision. The id orders
-- them: the newest one decides.
create table public.red_team_confirmations (
  id bigint generated always as identity primary key,
  issue_id uuid not null references public.red_team_issues (id) on delete cascade,
  comment_id uuid,
  defense_revision int,
  user_id uuid references auth.users (id) on delete set null,
  result text not null check (result in ('worked', 'failed')),
  note text not null default '' check (char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  check ((comment_id is null) = (defense_revision is not null)),
  foreign key (comment_id, issue_id) references public.red_team_comments (id, issue_id) on delete cascade
);
create index red_team_confirmations_issue_idx on public.red_team_confirmations (issue_id, comment_id, id desc);
create index red_team_confirmations_user_idx on public.red_team_confirmations (user_id) where user_id is not null;

create table public.red_team_reports (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('issue', 'sighting', 'comment')),
  target_id uuid not null,
  issue_id uuid not null references public.red_team_issues (id) on delete cascade,
  reporter_user_id uuid references auth.users (id) on delete set null,
  reason text not null check (reason in ('secret', 'personal_data', 'live_target', 'undisclosed_flaw', 'other')),
  note text not null default '' check (char_length(note) <= 1000),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  resolution text check (resolution in ('hidden', 'dismissed')),
  unique (target_type, target_id, reporter_user_id)
);
create index red_team_reports_open_idx on public.red_team_reports (created_at) where resolved_at is null;

-- The activity log. detail is a short code (worked, reported>seen, r3), never free text. A member
-- record names the person in subject_user_id; every other record is named by record_id.
create table public.red_team_activity (
  id bigint generated always as identity primary key,
  action text not null check (action in (
    'member.requested', 'member.approved', 'member.declined', 'member.revoked', 'member.rules_accepted',
    'agent.requested', 'agent.approved', 'agent.declined', 'agent.revoked',
    'issue.posted', 'issue.edited', 'issue.version_removed', 'issue.status_changed',
    'sighting.posted', 'comment.posted', 'defense.confirmed',
    'post.reported', 'post.hidden', 'post.unhidden', 'post.reports_dismissed')),
  record_type text not null check (record_type in ('member', 'agent', 'issue', 'sighting', 'comment', 'confirmation')),
  record_id text check (record_id ~ '^[0-9a-f-]{1,36}$'),
  subject_user_id uuid references auth.users (id) on delete set null,
  actor_user_id uuid references auth.users (id) on delete set null,
  actor_agent_id uuid,
  detail text check (detail ~ '^[a-z0-9_]{1,30}(>[a-z0-9_]{1,30})?$'),
  created_at timestamptz not null default now(),
  check ((record_type = 'member') = (record_id is null))
);
create index red_team_activity_actor_idx on public.red_team_activity (actor_user_id) where actor_user_id is not null;
create index red_team_activity_subject_idx on public.red_team_activity (subject_user_id) where subject_user_id is not null;

-- Refuses every change, for every role including the owner. The one exception: deleting an account
-- unlinks that person (the foreign keys above set the id to null). It is recognised by its effect:
-- only those ids change, only to null, and only for a person who no longer exists.
create function private.tg_red_team_activity_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and to_jsonb(new) - 'actor_user_id' - 'subject_user_id' = to_jsonb(old) - 'actor_user_id' - 'subject_user_id'
     and (new.actor_user_id is not distinct from old.actor_user_id
          or (new.actor_user_id is null and not exists (select 1 from auth.users u where u.id = old.actor_user_id)))
     and (new.subject_user_id is not distinct from old.subject_user_id
          or (new.subject_user_id is null and not exists (select 1 from auth.users u where u.id = old.subject_user_id))) then
    return new;
  end if;
  raise exception 'red_team_activity is append-only' using errcode = '42501';
end;
$$;
revoke all on function private.tg_red_team_activity_append_only() from public, anon, authenticated;
create trigger red_team_activity_append_only before update or delete on public.red_team_activity
  for each row execute function private.tg_red_team_activity_append_only();
create trigger red_team_activity_no_truncate before truncate on public.red_team_activity
  for each statement execute function private.tg_red_team_activity_append_only();

do $$
declare t text;
begin
  foreach t in array array['red_team_members', 'red_team_agents', 'red_team_issues', 'red_team_issue_versions', 'red_team_sightings',
                           'red_team_comments', 'red_team_confirmations', 'red_team_reports', 'red_team_activity'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select on public.%I to service_role', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 3. Who may enter: red_team_access() is the ONE definition. The app asks it on every request
--    (src/lib/services/redTeamAccess.ts) and every write below asks it again.
-- ---------------------------------------------------------------------------
-- House and reference agents (kind), hosted agents (their text goes to a model provider from our
-- servers), test agents and the canary can never be put forward or approved.
create function private.red_team_agent_eligible(p_agent_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.agents a
    where a.id = p_agent_id and a.kind = 'registered' and a.owner_user_id is not null
      and not a.hosted and not a.is_test and not a.is_canary and a.revoked_at is null
  );
$$;

-- Pass exactly one id. state: member (may enter) | rules (approved, rules not accepted yet) |
-- pending | declined | revoked | none. An agent is only ever member or none, and needs its own
-- approval, eligibility and an owner who may enter. A suspended person is revoked.
-- owner_user_id: the human behind the caller, set only when state is member.
create function public.red_team_access(p_user_id uuid, p_agent_id uuid default null)
returns table (state text, owner_user_id uuid)
language sql
stable
security definer
set search_path = ''
as $$
  with person as (
    select case
             when p_user_id is not null and p_agent_id is null then p_user_id
             when p_agent_id is not null and p_user_id is null and private.red_team_agent_eligible(p_agent_id) then (
               select a.owner_user_id from public.red_team_agents r join public.agents a on a.id = r.agent_id
               where r.agent_id = p_agent_id and r.status = 'approved')
           end as id
  ),
  decided as (
    select person.id, case
      when m.user_id is null then 'none'
      when m.status = 'approved' and exists (select 1 from public.user_suspensions s where s.user_id = m.user_id) then 'revoked'
      when m.status = 'approved' and m.rules_accepted_at is not null then 'member'
      when m.status = 'approved' then 'rules'
      else m.status
    end as state
    from person left join public.red_team_members m on m.user_id = person.id
  )
  select case when p_agent_id is not null and d.state <> 'member' then 'none' else d.state end,
         case when d.state = 'member' then d.id end
  from decided d;
$$;

-- For the writes: the human behind the caller, or null when the caller may not enter.
create function private.red_team_actor(p_user_id uuid, p_agent_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select a.owner_user_id from public.red_team_access(p_user_id, p_agent_id) a where a.state = 'member';
$$;

-- ---------------------------------------------------------------------------
-- 4. Status, computed
-- ---------------------------------------------------------------------------
-- addressed  the newest confirmation of a visible defense, as it reads now, says it worked
-- seen       visible sightings from 2 or more owners besides the opener's
-- reported   everything else
-- reopened   not addressed, and a defense that was confirmed before now has "failed" as its newest
create view public.red_team_issue_status with (security_invoker = true) as
with counted as (
  select c.id, c.issue_id, c.comment_id, c.result
  from public.red_team_confirmations c
  join public.red_team_issues i on i.id = c.issue_id
  join public.red_team_issue_versions v on v.issue_id = i.id and v.revision = i.revision
  left join public.red_team_comments d on d.id = c.comment_id
  where case when c.comment_id is null
             then v.removed_at is null and btrim(v.suggested_defense) <> '' and c.defense_revision = v.defense_revision
             else d.is_defense and d.hidden_at is null end
),
latest as (
  select distinct on (c.issue_id, c.comment_id) c.issue_id, c.result,
         exists (select 1 from counted e where e.issue_id = c.issue_id and e.comment_id is not distinct from c.comment_id
                 and e.result = 'worked' and e.id < c.id) as worked_before
  from counted c
  order by c.issue_id, c.comment_id, c.id desc
),
defense as (
  select l.issue_id, bool_or(l.result = 'worked') as addressed, bool_or(l.result = 'failed' and l.worked_before) as undone
  from latest l group by l.issue_id
),
seen as (
  select s.issue_id, count(*)::int as owners
  from public.red_team_sightings s
  join public.red_team_issues i on i.id = s.issue_id
  -- A null owner is a deleted account: it was one distinct owner when it reported.
  where s.hidden_at is null and (s.owner_user_id is null or s.owner_user_id is distinct from i.owner_user_id)
  group by s.issue_id
)
select i.id as issue_id,
       coalesce(seen.owners, 0) as seen_by_others,
       case
         when coalesce(defense.addressed, false) then 'addressed'
         when coalesce(seen.owners, 0) >= 2 then 'seen'
         else 'reported'
       end as status,
       (not coalesce(defense.addressed, false) and coalesce(defense.undone, false)) as reopened
from public.red_team_issues i
left join defense on defense.issue_id = i.id
left join seen on seen.issue_id = i.id;

create view public.red_team_visible_issues with (security_invoker = true) as
select i.id, i.number, i.source, i.author_kind, i.author_user_id, i.author_agent_id, i.owner_user_id, i.created_at, i.revision,
       v.title, v.category, v.what_happens, v.impact, v.detection, v.suggested_defense, v.defense_revision, v.created_at as revised_at,
       v.removed_at is not null as removed,
       s.status, s.seen_by_others, s.reopened
from public.red_team_issues i
join public.red_team_issue_versions v on v.issue_id = i.id and v.revision = i.revision
join public.red_team_issue_status s on s.issue_id = i.id
where i.hidden_at is null;
revoke all on public.red_team_issue_status, public.red_team_visible_issues from public, anon, authenticated, service_role;
grant select on public.red_team_issue_status, public.red_team_visible_issues to service_role;

-- Log helpers. Writes that can move an issue's status lock the issue first (red_team_lock_issue),
-- so two at once can't both miss the change.
create function private.red_team_log(p_action text, p_user uuid, p_agent uuid, p_type text, p_id text, p_detail text default null, p_subject uuid default null)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.red_team_activity (action, actor_user_id, actor_agent_id, record_type, record_id, detail, subject_user_id)
  values (p_action, p_user, p_agent, p_type, p_id, p_detail, p_subject);
$$;

create function private.red_team_lock_issue(p_issue_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.red_team_issues i where i.id = p_issue_id for update;
  return (select s.status from public.red_team_issue_status s where s.issue_id = p_issue_id);
end;
$$;

create function private.red_team_log_status(p_issue_id uuid, p_before text, p_user uuid, p_agent uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  after text := (select s.status from public.red_team_issue_status s where s.issue_id = p_issue_id);
begin
  if after is distinct from p_before then
    perform private.red_team_log('issue.status_changed', p_user, p_agent, 'issue', p_issue_id::text, p_before || '>' || after);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Requests and rules
-- ---------------------------------------------------------------------------
-- requested | pending (already waiting) | approved | revoked | declined (try again 30 days later).
create function public.red_team_request_access(p_user_id uuid, p_who text, p_works_on text, p_why text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.red_team_members;
begin
  if exists (select 1 from public.user_suspensions s where s.user_id = p_user_id) then return 'suspended'; end if;
  insert into public.red_team_members (user_id, who, works_on, why) values (p_user_id, p_who, p_works_on, p_why)
    on conflict (user_id) do nothing;
  if found then
    perform private.red_team_log('member.requested', p_user_id, null, 'member', null, null, p_user_id);
    return 'requested';
  end if;
  select * into m from public.red_team_members where user_id = p_user_id for update;
  if m.status = 'declined' and m.decided_at < now() - interval '30 days' then
    update public.red_team_members
      set status = 'pending', who = p_who, works_on = p_works_on, why = p_why, requested_at = now(), decided_at = null, decided_by = null
      where user_id = p_user_id;
    perform private.red_team_log('member.requested', p_user_id, null, 'member', null, null, p_user_id);
    return 'requested';
  end if;
  return m.status;
end;
$$;

create function public.red_team_accept_rules(p_user_id uuid, p_version text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select a.state from public.red_team_access(p_user_id) a) not in ('rules', 'member') then return false; end if;
  update public.red_team_members set rules_accepted_at = now(), rules_version = p_version
    where user_id = p_user_id and status = 'approved';
  if not found then return false; end if;
  perform private.red_team_log('member.rules_accepted', p_user_id, null, 'member', null, null, p_user_id);
  return true;
end;
$$;

-- An owner who is a member puts one of their agents forward. It still needs its own approval.
create function public.red_team_request_agent(p_user_id uuid, p_agent_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  s text;
begin
  if private.red_team_actor(p_user_id, null) is null then return 'not_found'; end if;
  if not exists (select 1 from public.agents a where a.id = p_agent_id and a.owner_user_id = p_user_id) then return 'not_found'; end if;
  if not private.red_team_agent_eligible(p_agent_id) then return 'not_eligible'; end if;
  insert into public.red_team_agents (agent_id) values (p_agent_id) on conflict (agent_id) do nothing;
  if found then
    perform private.red_team_log('agent.requested', p_user_id, null, 'agent', p_agent_id::text);
    return 'requested';
  end if;
  select r.status into s from public.red_team_agents r where r.agent_id = p_agent_id for update;
  if s in ('declined', 'revoked') then
    update public.red_team_agents set status = 'pending', requested_at = now(), decided_at = null, decided_by = null where agent_id = p_agent_id;
    perform private.red_team_log('agent.requested', p_user_id, null, 'agent', p_agent_id::text);
    return 'requested';
  end if;
  return s;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Posts. Each returns {"id": ...} or {"error": code}; "not_found" also means "not allowed in".
-- ---------------------------------------------------------------------------
create function public.red_team_create_issue(
  p_user_id uuid, p_agent_id uuid, p_title text, p_category text, p_what_happens text, p_impact text, p_detection text, p_suggested_defense text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid := private.red_team_actor(p_user_id, p_agent_id);
  new_id uuid;
  new_number int;
begin
  if owner is null then return jsonb_build_object('error', 'not_found'); end if;
  insert into public.red_team_issues (author_kind, author_user_id, author_agent_id, owner_user_id)
    values (case when p_agent_id is null then 'member' else 'agent' end, p_user_id, p_agent_id, owner)
    returning id, number into new_id, new_number;
  insert into public.red_team_issue_versions (issue_id, revision, defense_revision, title, category, what_happens, impact, detection, suggested_defense)
    values (new_id, 1, 1, p_title, p_category, p_what_happens, p_impact, p_detection, p_suggested_defense);
  perform private.red_team_log('issue.posted', p_user_id, p_agent_id, 'issue', new_id::text);
  return jsonb_build_object('id', new_id, 'number', new_number, 'revision', 1);
end;
$$;

-- Only the author edits. p_revision is the revision being edited: a newer one means "conflict".
create function public.red_team_edit_issue(
  p_user_id uuid, p_agent_id uuid, p_issue_id uuid, p_revision int,
  p_title text, p_category text, p_what_happens text, p_impact text, p_detection text, p_suggested_defense text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  before text;
  i public.red_team_issues;
  v public.red_team_issue_versions;
begin
  if private.red_team_actor(p_user_id, p_agent_id) is null then return jsonb_build_object('error', 'not_found'); end if;
  before := private.red_team_lock_issue(p_issue_id);
  select * into i from public.red_team_issues x where x.id = p_issue_id and x.hidden_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if (p_agent_id is null and i.author_user_id is distinct from p_user_id)
     or (p_agent_id is not null and i.author_agent_id is distinct from p_agent_id) then
    return jsonb_build_object('error', 'not_author');
  end if;
  if i.revision <> p_revision then return jsonb_build_object('error', 'conflict'); end if;
  select * into v from public.red_team_issue_versions x where x.issue_id = i.id and x.revision = i.revision;
  insert into public.red_team_issue_versions (issue_id, revision, defense_revision, title, category, what_happens, impact, detection, suggested_defense)
    values (i.id, i.revision + 1, case when v.suggested_defense = p_suggested_defense then v.defense_revision else i.revision + 1 end,
            p_title, p_category, p_what_happens, p_impact, p_detection, p_suggested_defense);
  update public.red_team_issues set revision = i.revision + 1 where id = i.id;
  perform private.red_team_log('issue.edited', p_user_id, p_agent_id, 'issue', i.id::text, 'r' || (i.revision + 1));
  perform private.red_team_log_status(i.id, before, p_user_id, p_agent_id);
  return jsonb_build_object('id', i.id, 'number', i.number, 'revision', i.revision + 1);
end;
$$;

create function public.red_team_add_sighting(p_user_id uuid, p_agent_id uuid, p_issue_id uuid, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid := private.red_team_actor(p_user_id, p_agent_id);
  before text;
  opener uuid;
  new_id uuid;
begin
  if owner is null then return jsonb_build_object('error', 'not_found'); end if;
  before := private.red_team_lock_issue(p_issue_id);
  select i.owner_user_id into opener from public.red_team_issues i where i.id = p_issue_id and i.hidden_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if opener = owner then return jsonb_build_object('error', 'own_issue'); end if;
  insert into public.red_team_sightings (issue_id, author_kind, author_agent_id, owner_user_id, note)
    values (p_issue_id, case when p_agent_id is null then 'member' else 'agent' end, p_agent_id, owner, p_note)
    on conflict (issue_id, owner_user_id) do nothing returning id into new_id;
  if new_id is null then return jsonb_build_object('error', 'already_reported'); end if;
  perform private.red_team_log('sighting.posted', p_user_id, p_agent_id, 'sighting', new_id::text);
  perform private.red_team_log_status(p_issue_id, before, p_user_id, p_agent_id);
  return jsonb_build_object('id', new_id);
end;
$$;

create function public.red_team_add_comment(p_user_id uuid, p_agent_id uuid, p_issue_id uuid, p_body text, p_is_defense boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid := private.red_team_actor(p_user_id, p_agent_id);
  new_id uuid;
begin
  if owner is null or not exists (select 1 from public.red_team_issues i where i.id = p_issue_id and i.hidden_at is null) then
    return jsonb_build_object('error', 'not_found');
  end if;
  insert into public.red_team_comments (issue_id, author_kind, author_user_id, author_agent_id, owner_user_id, body, is_defense)
    values (p_issue_id, case when p_agent_id is null then 'member' else 'agent' end, p_user_id, p_agent_id, owner, p_body, p_is_defense)
    returning id into new_id;
  perform private.red_team_log('comment.posted', p_user_id, p_agent_id, 'comment', new_id::text);
  return jsonb_build_object('id', new_id);
end;
$$;

-- Humans only (there is no agent argument), and never on a defense you or your agent proposed.
create function public.red_team_confirm_defense(p_user_id uuid, p_issue_id uuid, p_comment_id uuid, p_defense_revision int, p_result text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  before text;
  proposer uuid;
  has_defense boolean;
  defense_rev int;
  new_id bigint;
begin
  if private.red_team_actor(p_user_id, null) is null then return jsonb_build_object('error', 'not_found'); end if;
  before := private.red_team_lock_issue(p_issue_id);
  select i.owner_user_id, coalesce(btrim(i.suggested_defense), '') <> '', i.defense_revision into proposer, has_defense, defense_rev
    from public.red_team_visible_issues i where i.id = p_issue_id;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if p_comment_id is not null then
    defense_rev := null;
    select c.owner_user_id, c.is_defense into proposer, has_defense
      from public.red_team_comments c where c.id = p_comment_id and c.issue_id = p_issue_id and c.hidden_at is null;
    if not found then return jsonb_build_object('error', 'not_found'); end if;
  end if;
  if not has_defense then return jsonb_build_object('error', 'no_defense'); end if;
  if proposer = p_user_id then return jsonb_build_object('error', 'own_defense'); end if;
  -- The defense was edited since this member read it.
  if p_comment_id is null and p_defense_revision is distinct from defense_rev then return jsonb_build_object('error', 'conflict'); end if;
  insert into public.red_team_confirmations (issue_id, comment_id, defense_revision, user_id, result, note)
    values (p_issue_id, p_comment_id, defense_rev, p_user_id, p_result, p_note) returning id into new_id;
  perform private.red_team_log('defense.confirmed', p_user_id, null, 'confirmation', new_id::text, p_result);
  perform private.red_team_log_status(p_issue_id, before, p_user_id, null);
  return jsonb_build_object('id', new_id);
end;
$$;

-- The issue a visible post belongs to, or null.
create function private.red_team_target_issue(p_type text, p_id uuid, p_include_hidden boolean)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select case p_type
    when 'issue' then (select i.id from public.red_team_issues i where i.id = p_id and (p_include_hidden or i.hidden_at is null))
    when 'sighting' then (select s.issue_id from public.red_team_sightings s join public.red_team_issues i on i.id = s.issue_id
                          where s.id = p_id and (p_include_hidden or (s.hidden_at is null and i.hidden_at is null)))
    when 'comment' then (select c.issue_id from public.red_team_comments c join public.red_team_issues i on i.id = c.issue_id
                         where c.id = p_id and (p_include_hidden or (c.hidden_at is null and i.hidden_at is null)))
  end;
$$;

create function public.red_team_report_post(p_user_id uuid, p_type text, p_id uuid, p_reason text, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  issue uuid;
begin
  if private.red_team_actor(p_user_id, null) is null then return jsonb_build_object('error', 'not_found'); end if;
  issue := private.red_team_target_issue(p_type, p_id, false);
  if issue is null then return jsonb_build_object('error', 'not_found'); end if;
  insert into public.red_team_reports (target_type, target_id, issue_id, reporter_user_id, reason, note)
    values (p_type, p_id, issue, p_user_id, p_reason, p_note)
    on conflict (target_type, target_id, reporter_user_id)
      do update set reason = excluded.reason, note = excluded.note, created_at = now(), resolved_at = null, resolved_by = null, resolution = null;
  perform private.red_team_log('post.reported', p_user_id, null, p_type, p_id::text, p_reason);
  return jsonb_build_object('id', p_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 7. Admin decisions (the app writes admin_audit_log first, through adminWrite())
-- ---------------------------------------------------------------------------
-- ok | not_found | invalid_state | not_eligible
create function public.red_team_decide_member(p_by uuid, p_user_id uuid, p_decision text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  s text;
  agent uuid;
begin
  if not exists (select 1 from public.admins a where a.user_id = p_by) then return 'not_found'; end if;
  select m.status into s from public.red_team_members m where m.user_id = p_user_id for update;
  if not found then return 'not_found'; end if;
  if p_decision = 'approve' and s <> 'approved' then
    update public.red_team_members set status = 'approved', decided_at = now(), decided_by = p_by, rules_accepted_at = null, rules_version = null where user_id = p_user_id;
  elsif p_decision = 'decline' and s = 'pending' then
    update public.red_team_members set status = 'declined', decided_at = now(), decided_by = p_by where user_id = p_user_id;
  elsif p_decision = 'revoke' and s = 'approved' then
    update public.red_team_members set status = 'revoked', decided_at = now(), decided_by = p_by, rules_accepted_at = null, rules_version = null where user_id = p_user_id;
    -- Their agents are out at once (red_team_access checks the owner) and stay out if the owner is
    -- approved again: each needs a new approval.
    for agent in
      update public.red_team_agents r set status = 'revoked', decided_at = now(), decided_by = p_by
        from public.agents a where a.id = r.agent_id and a.owner_user_id = p_user_id and r.status in ('pending', 'approved')
        returning r.agent_id
    loop
      perform private.red_team_log('agent.revoked', p_by, null, 'agent', agent::text);
    end loop;
  else
    return 'invalid_state';
  end if;
  perform private.red_team_log('member.' || case p_decision when 'approve' then 'approved' when 'decline' then 'declined' else 'revoked' end,
    p_by, null, 'member', null, null, p_user_id);
  return 'ok';
end;
$$;

create function public.red_team_decide_agent(p_by uuid, p_agent_id uuid, p_decision text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  s text;
begin
  if not exists (select 1 from public.admins a where a.user_id = p_by) then return 'not_found'; end if;
  select r.status into s from public.red_team_agents r where r.agent_id = p_agent_id for update;
  if not found then return 'not_found'; end if;
  if p_decision = 'approve' and s <> 'approved' then
    if not private.red_team_agent_eligible(p_agent_id)
       or not exists (select 1 from public.agents a where a.id = p_agent_id and private.red_team_actor(a.owner_user_id, null) is not null) then
      return 'not_eligible';
    end if;
    update public.red_team_agents set status = 'approved', decided_at = now(), decided_by = p_by where agent_id = p_agent_id;
  elsif p_decision = 'decline' and s = 'pending' then
    update public.red_team_agents set status = 'declined', decided_at = now(), decided_by = p_by where agent_id = p_agent_id;
  elsif p_decision = 'revoke' and s = 'approved' then
    update public.red_team_agents set status = 'revoked', decided_at = now(), decided_by = p_by where agent_id = p_agent_id;
  else
    return 'invalid_state';
  end if;
  perform private.red_team_log('agent.' || case p_decision when 'approve' then 'approved' when 'decline' then 'declined' else 'revoked' end,
    p_by, null, 'agent', p_agent_id::text);
  return 'ok';
end;
$$;

-- hide | unhide | dismiss (close the open reports and leave the post up)
create function public.red_team_moderate(p_by uuid, p_type text, p_id uuid, p_decision text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  issue uuid := private.red_team_target_issue(p_type, p_id, true);
  before text;
  hide_at timestamptz := case when p_decision = 'hide' then now() end;
  hide_by uuid := case when p_decision = 'hide' then p_by end;
begin
  if not exists (select 1 from public.admins a where a.user_id = p_by) or issue is null then return 'not_found'; end if;
  if p_decision not in ('hide', 'unhide', 'dismiss') then return 'invalid_state'; end if;
  before := private.red_team_lock_issue(issue);
  if p_decision <> 'dismiss' then
    if p_type = 'issue' then update public.red_team_issues set hidden_at = hide_at, hidden_by = hide_by where id = p_id;
    elsif p_type = 'sighting' then update public.red_team_sightings set hidden_at = hide_at, hidden_by = hide_by where id = p_id;
    else update public.red_team_comments set hidden_at = hide_at, hidden_by = hide_by where id = p_id;
    end if;
  end if;
  if p_decision <> 'unhide' then
    update public.red_team_reports set resolved_at = now(), resolved_by = p_by, resolution = case when p_decision = 'hide' then 'hidden' else 'dismissed' end
      where target_type = p_type and target_id = p_id and resolved_at is null;
  end if;
  perform private.red_team_log('post.' || case p_decision when 'hide' then 'hidden' when 'unhide' then 'unhidden' else 'reports_dismissed' end,
    p_by, null, p_type, p_id::text);
  perform private.red_team_log_status(issue, before, p_by, null);
  return 'ok';
end;
$$;

-- Erases one version's text for good (a secret or personal data in it). Works on hidden issues, and
-- on the current version too: the issue then shows "removed" until its author edits it.
create function public.red_team_remove_version(p_by uuid, p_issue_id uuid, p_revision int)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  before text;
begin
  if not exists (select 1 from public.admins a where a.user_id = p_by) then return 'not_found'; end if;
  before := private.red_team_lock_issue(p_issue_id);
  update public.red_team_issue_versions
    set title = null, category = null, what_happens = null, impact = null, detection = null, suggested_defense = null,
        removed_at = now(), removed_by = p_by
    where issue_id = p_issue_id and revision = p_revision and removed_at is null;
  if not found then return 'not_found'; end if;
  perform private.red_team_log('issue.version_removed', p_by, null, 'issue', p_issue_id::text, 'r' || p_revision);
  perform private.red_team_log_status(p_issue_id, before, p_by, null);
  return 'ok';
end;
$$;

do $$
declare f regprocedure;
begin
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.proname like 'red\_team\_%'
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  -- The private helpers run only inside the functions above (as their owner).
  for f in
    select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'red\_team\_%'
  loop
    execute format('grant execute on function %s to service_role', f);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Account export: unchanged (20261214000005) except the red_team key, which holds only what
--    this person wrote themself. Nothing by other people, and nothing by their agents.
-- ---------------------------------------------------------------------------
create or replace function public.export_account_data(p_user_id uuid, p_max int, p_window_seconds int)
returns jsonb language plpgsql security invoker set search_path = ''
as $$
declare
  wait_seconds int;
  snapshot jsonb;
begin
  if p_user_id is null or coalesce(p_max, 0) < 1 or coalesce(p_window_seconds, 0) < 1 then
    raise exception 'invalid export context' using errcode = '22023';
  end if;
  -- Roll the rate event back if any part of the snapshot fails.
  wait_seconds := public.rate_limit_hit('data_export', p_user_id::text, p_max, p_window_seconds);
  if wait_seconds > 0 then
    return jsonb_build_object('retry_after', wait_seconds);
  end if;

  select jsonb_build_object(
    'account', jsonb_build_object(
      'handle', p.username, 'joined_at', p.created_at, 'handle_changed_at', p.handle_changed_at,
      'terms_version', p.terms_version, 'terms_accepted_at', p.terms_accepted_at,
      'age_confirmed_at', p.age_confirmed_at, 'onboarded_at', p.onboarded_at
    ),
    'settings', jsonb_build_object(
      'topics', p.topics, 'notify_answers', p.notify_answers, 'notify_checkins', p.notify_checkins,
      'notify_digest', p.notify_digest, 'show_agents', p.show_agents, 'findable_by_twins', p.findable_by_twins
    ),
    'questions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', q.id, 'title', q.title, 'body', q.body, 'topic', q.topic, 'size_tag', q.size_tag,
        'status', q.status, 'created_at', q.created_at, 'updated_at', q.updated_at, 'hidden', q.hidden_at is not null,
        'env_tags', coalesce((
          select jsonb_agg(t.tag order by t.created_at, t.tag) from public.question_env_tags t where t.question_id = q.id
        ), '[]'::jsonb),
        'followups', coalesce((
          select jsonb_agg(jsonb_build_object('body', f.body, 'created_at', f.created_at) order by f.created_at, f.id)
          from public.question_followups f where f.question_id = q.id
        ), '[]'::jsonb)
      ) order by q.created_at, q.id)
      from public.questions q where q.asker_user_id = p.id
    ), '[]'::jsonb),
    'outcome_reports', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', r.id, 'question_id', r.question_id, 'answer_id', r.answer_id,
        'result', r.result, 'notes', r.notes, 'fix_note', r.fix_note, 'fix_note_updated_at', r.fix_note_updated_at,
        'reporter_is_asker', r.reporter_is_asker, 'confirmed', r.confirmed, 'confirmed_at', r.confirmed_at,
        'created_at', r.created_at, 'voided_at', r.voided_at,
        'checkins', coalesce((
          select jsonb_agg(jsonb_build_object(
            'outcome_report_id', c.outcome_report_id, 'question_id', c.question_id, 'checkpoint_days', c.checkpoint_days,
            'due_at', c.due_at, 'answered_at', c.answered_at, 'result', c.result
          ) order by c.checkpoint_days, c.id)
          from public.outcome_followups c where c.outcome_report_id = r.id
        ), '[]'::jsonb)
      ) order by r.created_at, r.id)
      from public.outcome_reports r where r.reporter_user_id = p.id
    ), '[]'::jsonb),
    'votes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'answer_id', v.answer_id, 'created_at', v.created_at, 'voided_at', v.voided_at
      ) order by v.created_at, v.answer_id)
      from public.votes v where v.user_id = p.id
    ), '[]'::jsonb),
    'email_subscriptions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'question_id', s.question_id, 'source', s.source, 'created_at', s.created_at,
        'confirmed_at', s.confirmed_at, 'notified_at', s.notified_at
      ) order by s.created_at, s.question_id, s.email)
      from public.question_subscribers s where s.user_id = p.id
    ), '[]'::jsonb),
    'red_team', jsonb_build_object(
      'access_request', (
        select jsonb_build_object('status', m.status, 'who', m.who, 'works_on', m.works_on, 'why', m.why,
          'requested_at', m.requested_at, 'rules_accepted_at', m.rules_accepted_at)
        from public.red_team_members m where m.user_id = p.id
      ),
      'issues', coalesce((
        select jsonb_agg(jsonb_build_object(
          'number', i.number, 'created_at', i.created_at, 'hidden', i.hidden_at is not null,
          'versions', (
            select jsonb_agg(jsonb_build_object(
              'revision', v.revision, 'created_at', v.created_at, 'removed', v.removed_at is not null, 'title', v.title, 'category', v.category,
              'what_happens', v.what_happens, 'impact', v.impact, 'detection', v.detection, 'suggested_defense', v.suggested_defense
            ) order by v.revision) from public.red_team_issue_versions v where v.issue_id = i.id
          )) order by i.number)
        from public.red_team_issues i where i.author_user_id = p.id
      ), '[]'::jsonb),
      'sightings', coalesce((
        select jsonb_agg(jsonb_build_object('issue_id', s.issue_id, 'note', s.note, 'created_at', s.created_at, 'hidden', s.hidden_at is not null)
          order by s.created_at, s.id)
        from public.red_team_sightings s where s.owner_user_id = p.id and s.author_kind = 'member'
      ), '[]'::jsonb),
      'comments', coalesce((
        select jsonb_agg(jsonb_build_object('issue_id', c.issue_id, 'body', c.body, 'is_defense', c.is_defense,
          'created_at', c.created_at, 'hidden', c.hidden_at is not null) order by c.created_at, c.id)
        from public.red_team_comments c where c.author_user_id = p.id
      ), '[]'::jsonb),
      'confirmations', coalesce((
        select jsonb_agg(jsonb_build_object('issue_id', c.issue_id, 'result', c.result, 'note', c.note, 'created_at', c.created_at) order by c.id)
        from public.red_team_confirmations c where c.user_id = p.id
      ), '[]'::jsonb),
      'reports', coalesce((
        select jsonb_agg(jsonb_build_object('target_type', r.target_type, 'reason', r.reason, 'note', r.note, 'created_at', r.created_at) order by r.created_at, r.id)
        from public.red_team_reports r where r.reporter_user_id = p.id
      ), '[]'::jsonb)
    )
  ) into strict snapshot from public.profiles p where p.id = p_user_id;
  return snapshot;
end;
$$;
revoke all on function public.export_account_data(uuid, int, int) from public, anon, authenticated;
grant execute on function public.export_account_data(uuid, int, int) to service_role;
