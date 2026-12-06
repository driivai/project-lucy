-- claim_device_questions: never claim a question whose asker account was deleted.
--
-- When an account is deleted, tg_auth_user_deleted marks its questions (asker_deleted_at) and the FK
-- sets asker_user_id to null. The anonymous asker cookie from before signup can still be on the
-- device, so without this check a new account signing in there would claim the deleted member's
-- questions. The function is otherwise unchanged from 20261203000050_human_signup.sql: same
-- signature, body, security invoker, search_path and grants (service_role only).

create or replace function public.claim_device_questions(p_user_id uuid, p_device_token_hash text)
returns int
language plpgsql
security invoker
set search_path = ''
as $$
declare
  claimed uuid[];
begin
  if p_device_token_hash is null or p_device_token_hash !~ '^[0-9a-f]{64}$' then
    return 0;
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_user_id)
     or exists (select 1 from public.user_suspensions s where s.user_id = p_user_id) then
    return 0;
  end if;
  with mine as (
    update public.questions q set asker_user_id = p_user_id
    where q.id in (select a.question_id from public.question_askers a where a.token_hash = p_device_token_hash)
      and q.asker_user_id is null
      and q.asker_deleted_at is null
      and q.hidden_at is null
      and not q.is_canary
    returning q.id
  )
  select coalesce(array_agg(id), '{}') into claimed from mine;
  update public.question_subscribers s set user_id = p_user_id
    where s.question_id = any (claimed) and s.confirmed_at is not null and s.user_id is null;
  return cardinality(claimed);
end;
$$;
revoke all on function public.claim_device_questions(uuid, text) from public, anon, authenticated;
grant execute on function public.claim_device_questions(uuid, text) to service_role;
