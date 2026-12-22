-- Red Team Room: admins can permanently erase the text of a sighting, comment, confirmation note or
-- report note (a secret or personal data), as they already can for a version of an issue. The row
-- stays, so members see that something was removed and an issue's status keeps its history. The
-- text itself is overwritten here and stored nowhere else in the database.
--
-- An erased comment stops being a proposed defense: nobody can read what it proposed any more, so
-- its confirmations no longer count. An erased sighting or confirmation note changes no status.

alter table public.red_team_sightings
  add column erased_at timestamptz,
  add column erased_by uuid references auth.users (id) on delete set null,
  add constraint red_team_sightings_erased_check check (erased_at is null or note = '');
alter table public.red_team_comments
  alter column body drop not null,
  add column erased_at timestamptz,
  add column erased_by uuid references auth.users (id) on delete set null,
  add constraint red_team_comments_erased_check check ((erased_at is null) = (body is not null) and (erased_at is null or not is_defense));
alter table public.red_team_confirmations
  add column erased_at timestamptz,
  add column erased_by uuid references auth.users (id) on delete set null,
  add constraint red_team_confirmations_erased_check check (erased_at is null or note = '');
alter table public.red_team_reports
  add column erased_at timestamptz,
  add column erased_by uuid references auth.users (id) on delete set null,
  add constraint red_team_reports_erased_check check (erased_at is null or note = '');

alter table public.red_team_activity drop constraint red_team_activity_action_check;
alter table public.red_team_activity add constraint red_team_activity_action_check check (action in (
  'member.requested', 'member.approved', 'member.declined', 'member.revoked', 'member.rules_accepted',
  'agent.requested', 'agent.approved', 'agent.declined', 'agent.revoked',
  'issue.posted', 'issue.edited', 'issue.version_removed', 'issue.status_changed',
  'sighting.posted', 'comment.posted', 'defense.confirmed',
  'post.reported', 'post.hidden', 'post.unhidden', 'post.reports_dismissed', 'post.text_erased'));
alter table public.red_team_activity drop constraint red_team_activity_record_type_check;
alter table public.red_team_activity add constraint red_team_activity_record_type_check
  check (record_type in ('member', 'agent', 'issue', 'sighting', 'comment', 'confirmation', 'report'));

-- ok | not_found (no such record, no text to erase, or already erased) | invalid_state (bad type).
-- p_id is text because a confirmation's id is a number. Works on hidden posts and closed reports.
create function public.red_team_erase_text(p_by uuid, p_type text, p_id text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  issue uuid;
  before text;
begin
  if not exists (select 1 from public.admins a where a.user_id = p_by) then return 'not_found'; end if;
  case p_type
    when 'sighting' then select s.issue_id into issue from public.red_team_sightings s where s.id::text = p_id;
    when 'comment' then select c.issue_id into issue from public.red_team_comments c where c.id::text = p_id;
    when 'confirmation' then select c.issue_id into issue from public.red_team_confirmations c where c.id::text = p_id;
    when 'report' then select r.issue_id into issue from public.red_team_reports r where r.id::text = p_id;
    else return 'invalid_state';
  end case;
  if issue is null then return 'not_found'; end if;
  before := private.red_team_lock_issue(issue);
  case p_type
    when 'sighting' then
      update public.red_team_sightings set note = '', erased_at = now(), erased_by = p_by where id::text = p_id and erased_at is null and note <> '';
    when 'comment' then
      update public.red_team_comments set body = null, is_defense = false, erased_at = now(), erased_by = p_by where id::text = p_id and erased_at is null;
    when 'confirmation' then
      update public.red_team_confirmations set note = '', erased_at = now(), erased_by = p_by where id::text = p_id and erased_at is null and note <> '';
    when 'report' then
      update public.red_team_reports set note = '', erased_at = now(), erased_by = p_by where id::text = p_id and erased_at is null and note <> '';
  end case;
  if not found then return 'not_found'; end if;
  perform private.red_team_log('post.text_erased', p_by, null, p_type, p_id);
  perform private.red_team_log_status(issue, before, p_by, null);
  return 'ok';
end;
$$;
revoke all on function public.red_team_erase_text(uuid, text, text) from public, anon, authenticated, service_role;
grant execute on function public.red_team_erase_text(uuid, text, text) to service_role;

-- Unchanged (20261222000001) except that flagging the same post again, with a new note, clears the
-- mark of an earlier erased note. That note's text is already gone.
create or replace function public.red_team_report_post(p_user_id uuid, p_type text, p_id uuid, p_reason text, p_note text)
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
      do update set reason = excluded.reason, note = excluded.note, created_at = now(), resolved_at = null, resolved_by = null, resolution = null,
                    erased_at = null, erased_by = null;
  perform private.red_team_log('post.reported', p_user_id, null, p_type, p_id::text, p_reason);
  return jsonb_build_object('id', p_id);
end;
$$;
