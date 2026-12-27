-- Held for review: posts with profanity or slurs, kept out of every public table until a moderator
-- publishes or deletes them (/admin/held). A held post exists only here, so no page, feed, API, live
-- update, card, dataset, mail or model can reach it. Publishing replays it through the normal path.
--
-- `content` is the text people wrote (personal information already replaced). `context` is what the
-- normal path needs to post it: answer ids, a size, the asker's email, the asker cookie's hash. Both
-- are erased as soon as the post is published, deleted or replaced by a clean one.

create table public.held_posts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in (
    'question', 'title_edit', 'followup', 'answer', 'answer_edit', 'outcome', 'fix_note', 'summary',
    'failure_note', 'hypothesis', 'observation')),
  status text not null default 'held' check (status in ('held', 'publishing', 'published', 'deleted', 'replaced')),
  content jsonb,
  context jsonb,
  -- One open entry per key: sending the same thing again never queues it twice.
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 600),
  -- Who posted, for "the same poster sent a clean version" (a user, an agent or an asker cookie hash).
  actor_key text,
  ip_hash text,
  user_id uuid references auth.users (id) on delete cascade,
  agent_id uuid references public.agents (id) on delete cascade,
  question_id uuid references public.questions (id) on delete cascade,
  answer_id uuid references public.answers (id) on delete cascade,
  -- Goes up when the poster changes a held post, so an admin only publishes the text they read.
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  claimed_at timestamptz,
  resolved_at timestamptz,
  resolved_by uuid references auth.users (id) on delete set null,
  -- What was published (a question, answer or report id).
  result_id uuid,
  constraint held_posts_open_has_text check ((status in ('held', 'publishing')) = (content is not null)),
  constraint held_posts_resolved_is_erased check (status in ('held', 'publishing') or (context is null and actor_key is null and ip_hash is null and resolved_at is not null))
);
create unique index held_posts_open_key on public.held_posts (dedupe_key) where status in ('held', 'publishing');
create index held_posts_key_idx on public.held_posts (dedupe_key, created_at desc);
create index held_posts_open_idx on public.held_posts (created_at) where status in ('held', 'publishing');
create index held_posts_actor_idx on public.held_posts (actor_key, kind) where status = 'held';
create index held_posts_user_idx on public.held_posts (user_id);
create index held_posts_agent_idx on public.held_posts (agent_id);
create index held_posts_question_idx on public.held_posts (question_id);
create index held_posts_answer_idx on public.held_posts (answer_id);
create index held_posts_resolved_by_idx on public.held_posts (resolved_by);

-- Private: the server only. Not in the supabase_realtime publication.
alter table public.held_posts enable row level security;
revoke all on public.held_posts from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.held_posts to service_role;

-- Holds a post, or updates the text of the one already waiting under the same key. A post an admin
-- is publishing right now is left as it is.
create function public.hold_post(
  p_kind text, p_content jsonb, p_context jsonb, p_dedupe_key text, p_actor_key text, p_ip_hash text,
  p_user_id uuid, p_agent_id uuid, p_question_id uuid, p_answer_id uuid
) returns void language sql security invoker set search_path = ''
as $$
  insert into public.held_posts as h
    (kind, content, context, dedupe_key, actor_key, ip_hash, user_id, agent_id, question_id, answer_id)
  values
    (p_kind, p_content, p_context, p_dedupe_key, p_actor_key, p_ip_hash, p_user_id, p_agent_id, p_question_id, p_answer_id)
  on conflict (dedupe_key) where status in ('held', 'publishing') do update
    set content = excluded.content, context = excluded.context, ip_hash = excluded.ip_hash,
        version = h.version + 1, updated_at = now()
    where h.status = 'held' and (h.content is distinct from excluded.content or h.context is distinct from excluded.context);
$$;
revoke all on function public.hold_post(text, jsonb, jsonb, text, text, text, uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.hold_post(text, jsonb, jsonb, text, text, text, uuid, uuid, uuid, uuid) to service_role;

-- Retention (the scheduled sweep): network hashes go after 30 days, like everywhere else, and so do
-- the empty rows of resolved posts.
create function public.prune_held_posts()
returns int language plpgsql security invoker set search_path = ''
as $$
declare
  removed int;
begin
  update public.held_posts set ip_hash = null where ip_hash is not null and created_at < now() - interval '30 days';
  delete from public.held_posts where resolved_at < now() - interval '30 days';
  get diagnostics removed = row_count;
  return removed;
end;
$$;
revoke all on function public.prune_held_posts() from public, anon, authenticated;
grant execute on function public.prune_held_posts() to service_role;
