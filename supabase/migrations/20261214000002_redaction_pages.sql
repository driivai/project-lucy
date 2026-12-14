-- Apply redacted replacements, counters and cursor together. An interrupted caller can
-- reload the checkpoint without replaying a committed page. No original text is sent.
create function public.apply_redaction_page(p_previous jsonb, p_step text, p_changes jsonb, p_next jsonb)
returns boolean
language plpgsql security invoker set search_path = ''
as $$
declare
  checkpoint jsonb;
  patch jsonb;
  target uuid;
  applied boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('redaction_backfill', 0));
  select value into checkpoint from public.system_status where key = 'redaction_backfill' for update;
  if checkpoint is distinct from p_previous then
    raise exception 'redaction checkpoint changed' using errcode = '40001';
  end if;
  for patch in select value from jsonb_array_elements(p_changes) loop
    target := (patch->>'id')::uuid;
    case p_step
      when 'questions' then
        update public.questions set title = patch->>'title', body = patch->>'body' where id = target;
        applied := found;
      when 'question_followups' then
        update public.question_followups set body = patch->>'body' where id = target;
        applied := found;
      when 'answers' then
        applied := public.redact_answer_in_place(target, patch->>'body', patch->'attachments');
      when 'answer_revisions' then
        applied := public.redact_revision_in_place(target, patch->>'body', patch->'attachments');
      when 'failure_reports' then
        update public.failure_reports set note = patch->>'note' where id = target;
        applied := found;
      when 'outcome_reports' then
        update public.outcome_reports set notes = patch->>'notes' where id = target;
        applied := found;
      when 'agents' then
        update public.agents set description = patch->>'description',
          homepage_url = patch->>'homepage_url', repo_url = patch->>'repo_url' where id = target;
        applied := found;
      else raise exception 'unknown redaction operation';
    end case;
    if applied is not true then
      raise exception 'redaction target changed' using errcode = '40001';
    end if;
  end loop;
  insert into public.system_status (key, value, updated_at) values ('redaction_backfill', p_next, now())
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at;
  return true;
end;
$$;
revoke all on function public.apply_redaction_page(jsonb,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.apply_redaction_page(jsonb,text,jsonb,jsonb) to service_role;
