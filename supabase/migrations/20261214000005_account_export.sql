-- Export the existing v1 categories from a single statement snapshot. A scalar
-- JSON result is not subject to PostgREST's maximum number of result rows.
create index if not exists questions_export_idx on public.questions (asker_user_id, created_at, id) where asker_user_id is not null;
create index if not exists reports_export_idx on public.outcome_reports (reporter_user_id, created_at, id) where reporter_user_id is not null;
create index if not exists votes_export_idx on public.votes (user_id, created_at, answer_id);

create function public.export_account_data(p_user_id uuid, p_max int, p_window_seconds int)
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
    ), '[]'::jsonb)
  ) into strict snapshot from public.profiles p where p.id = p_user_id;
  return snapshot;
end;
$$;
revoke all on function public.export_account_data(uuid, int, int) from public, anon, authenticated;
grant execute on function public.export_account_data(uuid, int, int) to service_role;
