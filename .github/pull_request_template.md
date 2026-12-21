## What and why

<!-- What this changes and why. Link the issue if there is one. -->

## Database migrations

- [ ] This PR has **no** files under `supabase/migrations/`.
- [ ] This PR **contains migrations**, and Claude reviewed them and applied them to production **before merge**. Versions applied:
  - <!-- e.g. 20261215000001_migration_status.sql -->

Merged migrations are never edited: add a new one. Release order: review → apply to production → re-run `migrations-applied` until it is green → merge → verify `/api/health` returns 200 (see `docs/deploy.md`, "Releasing a PR with migrations" and "Merge gate").

## Tests

- [ ] `npm test`, `npm run lint`, `npm run typecheck` and `npm run build` pass.
- [ ] Integration cases ran against the local Supabase stack (list any skipped checks here).
- [ ] New permission rules have allowed and denied tests (`tests/rls.test.ts` for database privileges).

## Docs

- [ ] `docs/agents.md` and `docs/openapi.yaml` match any API change.
- [ ] Other docs (`docs/deploy.md`, `docs/security.md`, ...) are updated, or nothing needed changing.
