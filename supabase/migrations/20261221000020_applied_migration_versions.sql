-- Lets CI's migrations-applied check (GET /api/internal/migrations) see which migrations
-- production has applied, so a PR that adds a migration can't merge before it is applied.
-- supabase_migrations is not exposed through the Data API, so the service role reads it
-- through this function. It returns only the versions (timestamps), never names or statements.
create function public.applied_migration_versions()
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(version order by version), '{}'::text[])
  from supabase_migrations.schema_migrations;
$$;

revoke all on function public.applied_migration_versions() from public, anon, authenticated;
grant execute on function public.applied_migration_versions() to service_role;
