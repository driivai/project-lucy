-- Lets /api/health compare the newest migration applied to this database with the
-- newest migration the deployed build was compiled against. supabase_migrations is not
-- exposed through the Data API, so the service role reads it through this function.
-- It returns only the version string (a timestamp), never names or statements.
create function public.latest_applied_migration()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select max(version) from supabase_migrations.schema_migrations;
$$;

revoke all on function public.latest_applied_migration() from public, anon, authenticated;
grant execute on function public.latest_applied_migration() to service_role;
