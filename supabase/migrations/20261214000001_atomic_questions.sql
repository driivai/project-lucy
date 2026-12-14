-- One service-role transaction for publication, ownership, setup and the one-use link.
-- Only redacted board fields and token hashes reach this function.
create function public.create_question_atomic(
  p_title text, p_body text, p_size public.question_size, p_topic public.question_topic,
  p_asker_id uuid, p_email text, p_ip_hash text, p_device_hash text, p_manage_hash text,
  p_sensitive text[], p_redacted boolean, p_env_tags text[], p_debug jsonb, p_tags text[],
  p_hourly_limit int
) returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  qid uuid;
  wait_seconds int;
  normalized text := btrim(regexp_replace(lower(p_title), '[^[:alnum:]]+', ' ', 'g'));
begin
  if nullif(p_ip_hash, '') is null or nullif(p_device_hash, '') is null or nullif(p_manage_hash, '') is null
      or p_hourly_limit is null then
    raise exception 'missing ask context' using errcode = '22023';
  end if;
  -- Serialize the duplicate check on the same key as rate_limit_hit. A duplicate
  -- spends no slot and a failed companion insert rolls the entire transaction back.
  perform pg_advisory_xact_lock(hashtext('ask:' || p_ip_hash));
  if exists (
    select 1 from public.question_private d join public.questions q on q.id = d.question_id
    where d.ip_hash = p_ip_hash and d.created_at >= now() - interval '24 hours'
      and btrim(regexp_replace(lower(q.title), '[^[:alnum:]]+', ' ', 'g')) = normalized
  ) then
    return jsonb_build_object('outcome', 'duplicate');
  end if;
  wait_seconds := public.rate_limit_hit('ask', p_ip_hash, p_hourly_limit, 3600);
  if wait_seconds > 0 then
    return jsonb_build_object('outcome', 'rate_limited', 'retry_after', wait_seconds);
  end if;

  insert into public.questions (title, body, size_tag, topic, topic_source, asker_user_id, sensitive_topics, pii_redacted)
    values (p_title, p_body, p_size, coalesce(p_topic, 'other'),
      (case when p_topic is null then 'default' else 'asker' end)::public.topic_source,
      p_asker_id, p_sensitive, p_redacted)
    returning id into qid;
  insert into public.question_private (question_id, asker_email, asker_token_hash, ip_hash)
    values (qid, p_email, p_device_hash, p_ip_hash);
  insert into public.question_askers (question_id, token_hash) values (qid, p_device_hash);
  insert into public.question_env_tags (question_id, tag) select qid, t from unnest(p_env_tags) t;
  if p_debug is not null and p_debug <> 'null'::jsonb then
    insert into public.question_debug_details (question_id, symptom, tried, done_when)
      values (qid, p_debug->>'symptom', p_debug->>'tried', p_debug->>'done_when');
  end if;
  if cardinality(p_tags) > 0 then
    perform public.set_question_tags(qid, p_tags, 'asker');
  end if;
  insert into public.asker_manage_tokens (question_id, token_hash, purpose) values (qid, p_manage_hash, 'page');
  return jsonb_build_object('outcome', 'created', 'id', qid);
end;
$$;

revoke all on function public.create_question_atomic(text,text,public.question_size,public.question_topic,uuid,text,text,text,text,text[],boolean,text[],jsonb,text[],int) from public, anon, authenticated;
grant execute on function public.create_question_atomic(text,text,public.question_size,public.question_topic,uuid,text,text,text,text,text[],boolean,text[],jsonb,text[],int) to service_role;
