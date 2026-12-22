// The migration merge gate (.github/workflows/migration-gate.yml; docs/deploy.md, "Merge gate").
//
// #60, #61 and #64 merged before their migrations reached production, and #64 and #65 both used
// version 20261221000001. Two checks stop that:
//
//   node check-migration-versions.mjs versions <base.json> <files.json>
//     migration-versions: fails when two migrations share a version, a new migration's name is not
//     <14 digits>_<lowercase name>.sql, a new migration is not newer than everything on main, the
//     PR changes, renames or removes a migration that is already on main, or the PR changes the
//     gate itself (GATE_FILES) without the `gate-change` label. Labels: PR_LABELS, a JSON array.
//
//   node check-migration-versions.mjs applied <files.json>
//     migrations-applied: fails unless production has applied every migration the PR adds or
//     changes. Asks GET <MIGRATIONS_CHECK_SITE_URL>/api/internal/migrations with the bearer token
//     in MIGRATIONS_CHECK_TOKEN. Neither value is ever printed. A fork PR
//     (MIGRATIONS_CHECK_FORK=true) gets no secrets and always fails.
//
// base.json: the base branch's supabase/migrations listing from the contents API ([{name, sha}]).
// files.json: the PR's files from the pulls API ([{filename, status, sha, previous_filename?}]).
// The workflow runs this file as it is on the base branch, so a PR's copy never judges the PR.
// New inputs arrive as environment variables, so an older copy on the base branch still runs.
// Plain Node (20+), no dependencies: CI runs it without npm install.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const MIGRATIONS_DIR = "supabase/migrations/";
export const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+\.sql$/;
const VERSION_PREFIX = /^(\d{14})_/;
/** The contents API lists at most 1,000 entries in a folder. */
export const LISTING_LIMIT = 1000;
/** Changing these needs the GATE_LABEL label on the PR: the workflow runs from the PR's branch. */
export const GATE_FILES = [".github/workflows/migration-gate.yml", "scripts/check-migration-versions.mjs"];
export const GATE_LABEL = "gate-change";
/** PR file statuses that put a file's content on the head branch. */
const WRITES = new Set(["added", "modified", "renamed", "copied", "changed"]);

/** The migration's name when `path` is in supabase/migrations/ (any depth), else null. */
export function migrationName(path) {
  return typeof path === "string" && path.startsWith(MIGRATIONS_DIR) ? path.slice(MIGRATIONS_DIR.length) : null;
}

/** "20261221000001_share_cards.sql" → "20261221000001"; null without a 14-digit version prefix. */
export function versionOf(name) {
  const m = VERSION_PREFIX.exec(name ?? "");
  return m ? m[1] : null;
}

/**
 * The migration-versions rules. `base`: the migrations on the base branch, [{name, sha}].
 * `files`: the PR's changed files. `labels`: the PR's label names. Returns one message per
 * problem; empty when the PR passes.
 * @param {{ name: string, sha: string }[]} base
 * @param {{ filename: string, status: string, sha?: string, previous_filename?: string }[]} files
 * @param {{ labels?: string[] }} [options]
 */
export function checkMigrationVersions(base, files, { labels = [] } = {}) {
  const errors = [];
  // Rule: the gate itself changes only with the gate-change label (a reminder to review closely).
  const touched = new Set(files.flatMap((f) => [f.filename, f.previous_filename]).filter((p) => GATE_FILES.includes(p)));
  if (touched.size && !labels.includes(GATE_LABEL)) {
    errors.push(`This PR changes the migration gate (${[...touched].sort().join(", ")}). Add the \`${GATE_LABEL}\` label once the change has been reviewed closely.`);
  }
  if (base.length >= LISTING_LIMIT) {
    errors.push(`supabase/migrations on main has ${base.length} entries; the listing may be truncated, so the check can't be trusted.`);
    return errors;
  }
  const onBase = new Map(base.map((f) => [f.name, f.sha]));
  const newestOnBase = base.map((f) => versionOf(f.name)).filter(Boolean).sort().at(-1) ?? null;

  // What supabase/migrations will hold after the merge: main's files, minus the ones the PR
  // removes or renames away, plus the ones it adds or renames in.
  const merged = new Set(onBase.keys());
  const added = [];
  for (const f of files) {
    const name = migrationName(f.filename);
    const previous = migrationName(f.previous_filename);

    // Rule: a migration that is on main is never modified, renamed or removed.
    if (previous !== null && previous !== name && onBase.has(previous)) {
      errors.push(`${MIGRATIONS_DIR}${previous} is already on main and can't be renamed (to ${f.filename}). Add a new migration instead.`);
    }
    if (previous !== null && previous !== name) merged.delete(previous);
    if (name === null) continue;
    if (f.status === "removed") {
      if (onBase.has(name)) errors.push(`${MIGRATIONS_DIR}${name} is already on main and can't be removed. Add a new migration instead.`);
      merged.delete(name);
      continue;
    }
    if (!WRITES.has(f.status)) continue;
    if (onBase.has(name)) {
      // On main already: only an identical copy (the same blob) is allowed, e.g. after merging main.
      if (onBase.get(name) !== f.sha) errors.push(`${MIGRATIONS_DIR}${name} is already on main and can't be modified. Add a new migration instead.`);
      continue;
    }
    merged.add(name);
    added.push(name);
  }

  // Rule: every new migration is named <14-digit version>_<lowercase letters, digits, _>.sql.
  for (const name of added) {
    if (!MIGRATION_NAME.test(name)) {
      errors.push(`${MIGRATIONS_DIR}${name}: migration names must match ${MIGRATION_NAME.source} (a 14-digit version, an underscore, lowercase letters, digits and underscores, .sql).`);
    }
  }

  // Rule: every new migration is newer than the newest one on main.
  if (newestOnBase) {
    for (const name of added) {
      const v = versionOf(name);
      if (v && v <= newestOnBase) {
        errors.push(`${MIGRATIONS_DIR}${name}: version ${v} must be newer than the newest migration on main (${newestOnBase}). Rename it with a later version.`);
      }
    }
  }

  // Rule: no two migrations share a version, after the merge.
  const byVersion = new Map();
  for (const name of [...merged].sort()) {
    const v = versionOf(name);
    if (!v) continue;
    byVersion.set(v, [...(byVersion.get(v) ?? []), name]);
  }
  for (const [v, names] of byVersion) {
    if (names.length > 1) errors.push(`Version ${v} is used by more than one migration: ${names.join(", ")}. Each migration needs its own version.`);
  }
  return errors;
}

/**
 * The versions production must have before the PR merges: every migration the PR adds or
 * changes. `unreadable` lists files under supabase/migrations/ with no 14-digit version.
 */
export function prMigrationVersions(files) {
  const versions = new Set();
  const unreadable = [];
  for (const f of files) {
    const name = migrationName(f.filename);
    if (name === null || !WRITES.has(f.status)) continue;
    const v = versionOf(name);
    if (v) versions.add(v);
    else unreadable.push(f.filename);
  }
  return { versions: [...versions].sort(), unreadable };
}

/** The versions in `required` that `applied` lacks. */
export function missingVersions(required, applied) {
  const have = new Set(applied);
  return required.filter((v) => !have.has(v));
}

/** The endpoint's body, or null when it is not { versions: string[] } of 14-digit versions. */
export function parseAppliedResponse(body) {
  if (!body || typeof body !== "object" || !Array.isArray(body.versions)) return null;
  return body.versions.every((v) => typeof v === "string" && /^\d{14}$/.test(v)) ? body.versions : null;
}

/** The endpoint for a site URL (origin only), or null when the URL isn't https (http for localhost). */
export function endpointFor(siteUrl) {
  let u;
  try {
    u = new URL(siteUrl);
  } catch {
    return null;
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) return null;
  if (u.username || u.password) return null;
  return new URL("/api/internal/migrations", u.origin).toString();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * migrations-applied. Returns { ok, lines }: the lines to print. Never puts the token or the
 * site URL in a line, an error or a request other than the one to the endpoint.
 * @param {{ filename: string, status: string, previous_filename?: string }[]} files
 * @param {{ env?: Record<string, string | undefined>, fetchImpl?: (url: string, init: RequestInit) => Promise<Response>, retries?: number, retryDelayMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, lines: string[] }>}
 */
export async function runApplied(files, { env = process.env, fetchImpl = fetch, retries = 3, retryDelayMs = 10_000 } = {}) {
  if (env.MIGRATIONS_CHECK_FORK === "true") {
    return {
      ok: false,
      lines: [
        "::error::This PR comes from a fork: fork PRs can't be checked automatically, because their runs get no secrets.",
        "A maintainer can push its commits to a branch in this repository and open the PR from there. See docs/deploy.md, \"Merge gate\".",
      ],
    };
  }
  const { versions: required, unreadable } = prMigrationVersions(files);
  if (unreadable.length) {
    return { ok: false, lines: [`::error::Can't read a version from: ${unreadable.join(", ")}. Migration names start with a 14-digit version.`] };
  }
  if (required.length === 0) return { ok: true, lines: ["This PR adds or changes no migrations. Nothing to check."] };

  const token = env.MIGRATIONS_CHECK_TOKEN ?? "";
  const siteUrl = env.MIGRATIONS_CHECK_SITE_URL ?? "";
  if (!token) {
    return {
      ok: false,
      lines: [
        "::error::The MIGRATIONS_CHECK_TOKEN secret is not available to this job, so production's migrations can't be checked.",
        "Add it under Settings → Secrets and variables → Actions → Secrets (the same value as MIGRATIONS_CHECK_TOKEN in Vercel), then re-run this job. See docs/deploy.md, \"Merge gate\".",
      ],
    };
  }
  const endpoint = endpointFor(siteUrl);
  if (!endpoint) {
    return {
      ok: false,
      lines: [
        "::error::The MIGRATIONS_CHECK_SITE_URL repository variable is missing or not an https URL.",
        "Set it under Settings → Secrets and variables → Actions → Variables to the production site's URL, then re-run this job.",
      ],
    };
  }

  let applied = null;
  let problem = "";
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetchImpl(endpoint, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 404) {
        problem = "The endpoint answered 404: the token doesn't match MIGRATIONS_CHECK_TOKEN in Vercel (Production), the variable isn't set there, or the live deploy predates the endpoint.";
        break;
      }
      if (!res.ok) {
        problem = `The endpoint answered ${res.status}.`;
      } else {
        applied = parseAppliedResponse(await res.json().catch(() => null));
        if (applied) break;
        problem = "The endpoint's answer was not { versions: string[] }.";
        break;
      }
    } catch {
      // Network errors can name the host: say nothing more specific.
      problem = "The request to the endpoint failed (network error or timeout).";
    }
    if (attempt < retries) await sleep(retryDelayMs);
  }
  if (!applied) return { ok: false, lines: [`::error::Could not read production's applied migrations. ${problem}`] };

  const missing = missingVersions(required, applied);
  const lines = required.map((v) => `${missing.includes(v) ? "✗ not applied" : "✓ applied    "}  ${v}`);
  if (missing.length) {
    return {
      ok: false,
      lines: [
        ...lines,
        `::error::Production has not applied ${missing.length === 1 ? "migration" : "migrations"} ${missing.join(", ")}. Apply ${missing.length === 1 ? "it" : "them"} (docs/deploy.md, "Releasing a PR with migrations"), then re-run this job. No new commit is needed.`,
      ],
    };
  }
  return { ok: true, lines: [...lines, "Every migration in this PR is applied in production."] };
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** PR_LABELS: a JSON array of label names; anything else is no labels. */
export function parseLabels(raw) {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function main([command, ...args]) {
  if (command === "versions" && args.length === 2) {
    const base = readJson(args[0]).filter((e) => e.type === undefined || e.type === "file").map((e) => ({ name: e.name, sha: e.sha }));
    const errors = checkMigrationVersions(base, readJson(args[1]), { labels: parseLabels(process.env.PR_LABELS) });
    if (errors.length) {
      for (const e of errors) console.log(`::error::${e}`);
      return 1;
    }
    console.log("Migration versions are unique, well named and newer than main; no migration on main is changed.");
    return 0;
  }
  if (command === "applied" && args.length === 1) {
    const { ok, lines } = await runApplied(readJson(args[0]));
    for (const line of lines) console.log(line);
    return ok ? 0 : 1;
  }
  console.error("usage: check-migration-versions.mjs versions <base.json> <files.json> | applied <files.json>");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    () => {
      console.log("::error::The migration check failed unexpectedly.");
      process.exit(1);
    },
  );
}
