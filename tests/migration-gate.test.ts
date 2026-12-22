import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  checkMigrationVersions,
  endpointFor,
  GATE_FILES,
  GATE_LABEL,
  parseLabels,
  missingVersions,
  parseAppliedResponse,
  prMigrationVersions,
  runApplied,
  versionOf,
} from "../scripts/check-migration-versions.mjs";

// The merge gate (.github/workflows/migration-gate.yml, scripts/check-migration-versions.mjs):
// migration-versions and migrations-applied, on fixture file lists.

const M = "supabase/migrations/";
const base = [
  { name: "20261220000010_arena.sql", sha: "a1" },
  { name: "20261221000001_share_cards.sql", sha: "b1" },
];
type PrFile = { filename: string; status: string; sha: string; previous_filename?: string };
const file = (name: string, status = "added", sha = "new", previous?: string): PrFile => ({
  filename: name.includes("/") ? name : `${M}${name}`,
  status,
  sha,
  ...(previous ? { previous_filename: previous.includes("/") ? previous : `${M}${previous}` } : {}),
});
const check = (files: PrFile[], b = base) => checkMigrationVersions(b, files);

describe("migration-versions", () => {
  it("passes a PR with a new, well-named migration newer than main, and a PR with no migrations", () => {
    expect(check([file("20261221000002_leaderboard_boards.sql"), file("src/app/page.tsx", "modified")])).toEqual([]);
    expect(check([file("src/app/page.tsx", "modified"), file("docs/deploy.md", "modified")])).toEqual([]);
    expect(check([])).toEqual([]);
  });

  it("fails when two migrations share a version: the #64/#65 clash, and two in one PR", () => {
    // #65 added 20261221000001_leaderboard_boards.sql while main had 20261221000001_share_cards.sql.
    const clash = check([file("20261221000001_leaderboard_boards.sql")]);
    expect(clash.join("\n")).toContain("Version 20261221000001 is used by more than one migration: 20261221000001_leaderboard_boards.sql, 20261221000001_share_cards.sql");
    const pair = check([file("20261222000001_one.sql"), file("20261222000001_two.sql")]);
    expect(pair).toHaveLength(1);
    expect(pair[0]).toContain("Version 20261222000001 is used by more than one migration");
  });

  it("fails a name that doesn't match ^\\d{14}_[a-z0-9_]+\\.sql$", () => {
    for (const bad of ["2026122200001_short.sql", "20261222000001-dash.sql", "20261222000001_Upper.sql", "20261222000001_x.SQL", "20261222000001_x.sql.bak", "notes.md", "20261222000001_.sql", "nested/20261222000001_x.sql"]) {
      expect(check([file(`${M}${bad}`)]).join("\n"), bad).toContain(`${M}${bad}: migration names must match`);
    }
    expect(check([file("20261222000001_ok_name_2.sql")])).toEqual([]);
  });

  it("fails a new migration whose version is lower than or equal to the newest on main", () => {
    expect(check([file("20261221000000_older.sql")]).join("\n")).toContain("version 20261221000000 must be newer than the newest migration on main (20261221000001)");
    const equal = check([file("20261221000001_same.sql")]).join("\n");
    expect(equal).toContain("version 20261221000001 must be newer than the newest migration on main");
    expect(check([file("20261221000002_newer.sql")])).toEqual([]);
    // With nothing on main, any well-formed version passes.
    expect(check([file("20200101000000_first.sql")], [])).toEqual([]);
  });

  it("fails a PR that modifies, removes or renames a migration on main", () => {
    expect(check([file("20261221000001_share_cards.sql", "modified", "changed")]).join("\n")).toContain("20261221000001_share_cards.sql is already on main and can't be modified");
    expect(check([file("20261220000010_arena.sql", "removed", "a1")]).join("\n")).toContain("20261220000010_arena.sql is already on main and can't be removed");
    const renamed = check([file("20261221000002_share_cards.sql", "renamed", "b1", "20261221000001_share_cards.sql")]).join("\n");
    expect(renamed).toContain("20261221000001_share_cards.sql is already on main and can't be renamed");
    // Mode-only changes count as changes too.
    expect(check([file("20261220000010_arena.sql", "changed", "x")]).join("\n")).toContain("can't be modified");
    // Moving a migration out of the folder is a rename away from it.
    expect(check([file("supabase/old/20261220000010_arena.sql", "renamed", "a1", "20261220000010_arena.sql")]).join("\n")).toContain("can't be renamed");
  });

  it("allows an identical copy of a migration on main (after merging main into the branch)", () => {
    expect(check([file("20261221000001_share_cards.sql", "added", "b1")])).toEqual([]);
    expect(check([file("20261221000001_share_cards.sql", "added", "different")]).join("\n")).toContain("can't be modified");
  });

  it("allows renaming or removing the PR's own migrations (not on main)", () => {
    // #65's fix: rename its own unmerged migration to a free version.
    const ownRename = [file("20261221000002_leaderboard_boards.sql", "added")];
    expect(check(ownRename)).toEqual([]);
    expect(check([file("20261221000002_x.sql", "renamed", "s", "20261221000005_x.sql")])).toEqual([]);
  });

  it("refuses to trust a listing that may be truncated", () => {
    const many = Array.from({ length: 1000 }, (_, i) => ({ name: `2026${String(i).padStart(10, "0")}_m.sql`, sha: String(i) }));
    expect(check([], many).join("\n")).toContain("the listing may be truncated");
  });

  it("passes against this repository's own migrations on main", () => {
    const names = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql"));
    const onMain = names.map((name) => ({ name, sha: name }));
    expect(checkMigrationVersions(onMain, [])).toEqual([]);
    const newest = names.map((n) => versionOf(n)!).sort().at(-1)!;
    expect(checkMigrationVersions(onMain, [file(`${String(BigInt(newest) + 1n)}_next.sql`)])).toEqual([]);
  });
});

describe("migration-versions: changes to the gate itself", () => {
  const gate = (path: string, status = "modified", previous?: string): PrFile => ({ filename: path, status, sha: "x", ...(previous ? { previous_filename: previous } : {}) });

  it("fails a PR that changes the gate workflow or the checker without the gate-change label", () => {
    expect(GATE_FILES).toEqual([".github/workflows/migration-gate.yml", "scripts/check-migration-versions.mjs"]);
    for (const path of GATE_FILES) {
      for (const status of ["modified", "removed", "added", "changed"]) {
        const errors = checkMigrationVersions(base, [gate(path, status)]);
        expect(errors, `${path} ${status}`).toHaveLength(1);
        expect(errors[0]).toContain(`This PR changes the migration gate (${path}). Add the \`gate-change\` label`);
      }
    }
    // Renaming the gate away also counts.
    expect(checkMigrationVersions(base, [gate("scripts/old-checker.mjs", "renamed", "scripts/check-migration-versions.mjs")])).toHaveLength(1);
    // Other labels don't count; a label that merely contains the word doesn't either.
    expect(checkMigrationVersions(base, [gate(GATE_FILES[0]!)], { labels: ["bug", "gate-change-later"] })).toHaveLength(1);
  });

  it("passes with the label, and never needs it for other files (other workflows included)", () => {
    expect(GATE_LABEL).toBe("gate-change");
    expect(checkMigrationVersions(base, GATE_FILES.map((p) => gate(p)), { labels: ["gate-change"] })).toEqual([]);
    expect(checkMigrationVersions(base, [gate(".github/workflows/ci.yml"), gate("scripts/gen-migration-version.mjs")])).toEqual([]);
  });

  it("still applies the migration rules when the label is there", () => {
    const errors = checkMigrationVersions(base, [gate(GATE_FILES[1]!), file("20261221000001_clash.sql")], { labels: ["gate-change"] });
    expect(errors.join("\n")).toContain("Version 20261221000001 is used by more than one migration");
    expect(errors.join("\n")).not.toContain("changes the migration gate");
  });

  it("reads PR_LABELS as a JSON array of names, and anything else as no labels", () => {
    expect(parseLabels('["gate-change","bug"]')).toEqual(["gate-change", "bug"]);
    expect(parseLabels('["gate-change", 3, null]')).toEqual(["gate-change"]);
    for (const raw of [undefined, "", "gate-change", "{}", '"gate-change"', "[oops"]) expect(parseLabels(raw), String(raw)).toEqual([]);
  });
});

describe("migrations-applied: which versions a PR needs", () => {
  it("takes the versions of migrations the PR adds or changes, not removed or unrelated files", () => {
    const { versions, unreadable } = prMigrationVersions([
      file("20261221000002_leaderboard_boards.sql"),
      file("20261221000010_can_ai_solve_it.sql", "modified"),
      file("20261221000020_moved.sql", "renamed", "s", "20261221000019_moved.sql"),
      file("20261220000010_arena.sql", "removed"),
      file("src/lib/share.ts", "modified"),
    ]);
    expect(versions).toEqual(["20261221000002", "20261221000010", "20261221000020"]);
    expect(unreadable).toEqual([]);
    expect(prMigrationVersions([file("README.md")]).unreadable).toEqual([`${M}README.md`]);
  });

  it("lists the versions production lacks", () => {
    expect(missingVersions(["20261221000002", "20261221000010"], ["20261221000001", "20261221000002"])).toEqual(["20261221000010"]);
    expect(missingVersions(["20261221000002"], ["20261221000002"])).toEqual([]);
  });

  it("accepts only { versions: string[] } of 14-digit versions", () => {
    expect(parseAppliedResponse({ versions: ["20261221000001"] })).toEqual(["20261221000001"]);
    expect(parseAppliedResponse({ versions: [] })).toEqual([]);
    for (const bad of [null, {}, { versions: "x" }, { versions: [1] }, { versions: ["2026"] }]) expect(parseAppliedResponse(bad)).toBeNull();
  });

  it("calls only the production origin's endpoint over https", () => {
    expect(endpointFor("https://project-lucy.com")).toBe("https://project-lucy.com/api/internal/migrations");
    expect(endpointFor("https://project-lucy.com/some/path?x=1")).toBe("https://project-lucy.com/api/internal/migrations");
    expect(endpointFor("http://localhost:3000")).toBe("http://localhost:3000/api/internal/migrations");
    for (const bad of ["", "project-lucy.com", "http://project-lucy.com", "ftp://x.org", "https://user:pw@x.org"]) expect(endpointFor(bad), bad).toBeNull();
  });
});

describe("migrations-applied: the run", () => {
  const TOKEN = "t".repeat(40);
  const SITE = "https://lucy.invalid";
  const env = { MIGRATIONS_CHECK_TOKEN: TOKEN, MIGRATIONS_CHECK_SITE_URL: SITE };
  const pr = [file("20261221000002_leaderboard_boards.sql"), file("20261221000010_can_ai_solve_it.sql")];
  const answer = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  const noSecrets = (lines: string[]) => {
    const text = lines.join("\n");
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("lucy.invalid");
  };

  it("passes without calling anything when the PR has no migrations", async () => {
    const fetchImpl = vi.fn();
    const r = await runApplied([file("src/x.ts", "modified")], { env: {}, fetchImpl });
    expect(r.ok).toBe(true);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("always fails a fork PR, with or without migrations, and calls nothing", async () => {
    for (const files of [pr, [file("src/x.ts", "modified")], []]) {
      const fetchImpl = vi.fn();
      const r = await runApplied(files, { env: { ...env, MIGRATIONS_CHECK_FORK: "true" }, fetchImpl });
      expect(r.ok).toBe(false);
      expect(r.lines[0]).toContain("::error::This PR comes from a fork: fork PRs can't be checked automatically");
      expect(fetchImpl).not.toHaveBeenCalled();
      noSecrets(r.lines);
    }
    // Only the exact "true" marks a fork (the workflow sets true or false).
    expect((await runApplied([file("src/x.ts", "modified")], { env: { MIGRATIONS_CHECK_FORK: "false" }, fetchImpl: vi.fn() })).ok).toBe(true);
  });

  it("fails with a clear message when the secret is missing, rather than passing", async () => {
    const fetchImpl = vi.fn();
    const r = await runApplied(pr, { env: { MIGRATIONS_CHECK_SITE_URL: SITE }, fetchImpl });
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toContain("::error::The MIGRATIONS_CHECK_TOKEN secret is not available to this job");
    expect(fetchImpl).not.toHaveBeenCalled();
    const blank = await runApplied(pr, { env: { MIGRATIONS_CHECK_TOKEN: "", MIGRATIONS_CHECK_SITE_URL: SITE }, fetchImpl });
    expect(blank.ok).toBe(false);
  });

  it("fails clearly when the site URL variable is missing or not https", async () => {
    for (const url of [undefined, "", "http://project-lucy.com"]) {
      const r = await runApplied(pr, { env: { MIGRATIONS_CHECK_TOKEN: TOKEN, MIGRATIONS_CHECK_SITE_URL: url }, fetchImpl: vi.fn() });
      expect(r.ok).toBe(false);
      expect(r.lines[0]).toContain("MIGRATIONS_CHECK_SITE_URL repository variable is missing");
      noSecrets(r.lines);
    }
  });

  it("sends the token only as a bearer header to the endpoint, and passes when every version is applied", async () => {
    const fetchImpl = answer(200, { versions: ["20261221000001", "20261221000002", "20261221000010"] });
    const r = await runApplied(pr, { env, fetchImpl });
    expect(r.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit & { headers: Record<string, string> }];
    expect(url).toBe("https://lucy.invalid/api/internal/migrations");
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.redirect).toBe("error");
    noSecrets(r.lines);
  });

  it("fails while a version is not applied, and goes green on a re-run once it is", async () => {
    const before = await runApplied(pr, { env, fetchImpl: answer(200, { versions: ["20261221000001", "20261221000002"] }) });
    expect(before.ok).toBe(false);
    expect(before.lines.join("\n")).toContain("::error::Production has not applied migration 20261221000010");
    expect(before.lines.join("\n")).toContain("re-run this job. No new commit is needed.");
    noSecrets(before.lines);
    const after = await runApplied(pr, { env, fetchImpl: answer(200, { versions: ["20261221000001", "20261221000002", "20261221000010"] }) });
    expect(after.ok).toBe(true);
  });

  it("fails on a 404 (wrong token or no endpoint) without retrying, and on a malformed answer", async () => {
    const notFound = answer(404, { error: { code: "not_found" } });
    const r = await runApplied(pr, { env, fetchImpl: notFound, retryDelayMs: 0 });
    expect(r.ok).toBe(false);
    expect(r.lines[0]).toContain("answered 404");
    expect(notFound).toHaveBeenCalledTimes(1);
    noSecrets(r.lines);
    const odd = await runApplied(pr, { env, fetchImpl: answer(200, { versions: "all" }), retryDelayMs: 0 });
    expect(odd.ok).toBe(false);
  });

  it("retries server errors and network failures, and never repeats the error's text (it can name the host)", async () => {
    const flaky = vi
      .fn()
      .mockRejectedValueOnce(new Error(`getaddrinfo ENOTFOUND lucy.invalid ${TOKEN}`))
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ versions: ["20261221000002", "20261221000010"] }), { status: 200 }));
    const ok = await runApplied(pr, { env, fetchImpl: flaky, retryDelayMs: 0 });
    expect(ok.ok).toBe(true);
    expect(flaky).toHaveBeenCalledTimes(3);
    const down = await runApplied(pr, { env, fetchImpl: vi.fn().mockRejectedValue(new Error(`connect lucy.invalid ${TOKEN}`)), retryDelayMs: 0 });
    expect(down.ok).toBe(false);
    expect(down.lines[0]).toContain("network error or timeout");
    noSecrets(down.lines);
  });
});

describe("migration gate workflow", () => {
  const workflow = readFileSync(".github/workflows/migration-gate.yml", "utf8");

  it("has the two required checks, named for branch protection", () => {
    expect(workflow).toMatch(/^ {2}migration-versions:\n {4}name: migration-versions$/m);
    expect(workflow).toMatch(/^ {2}migrations-applied:\n {4}name: migrations-applied$/m);
  });

  it("runs on pull_request to main and by hand, never on the blocked pull_request_target", () => {
    expect(workflow).toMatch(/^on:\n {2}pull_request:\n {4}branches: \[main\]\n/m);
    expect(workflow).toContain("types: [opened, synchronize, reopened, edited, ready_for_review, labeled, unlabeled]");
    expect(workflow).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}pr:\n/m);
    expect(workflow).toMatch(/ {8}required: true\n {8}type: number\n/);
    // pull_request_target is blocked by default in public repositories (startup_failure).
    expect(workflow).not.toMatch(/^\s+pull_request_target:/m);
    // The PR number comes from the event or the typed input, and is checked to be digits.
    expect(workflow).toContain("PR: ${{ github.event.pull_request.number || inputs.pr }}");
    expect(workflow).toContain(`case "$PR" in ''|*[!0-9]*)`);
    // A manual run must be on the PR's head, so its checks are reported on the PR.
    expect(workflow).toContain('[ "$EVENT" = "workflow_dispatch" ] && [ "$HEAD_SHA" != "$RUN_SHA" ]');
  });

  it("runs the base branch's checker, never anything from the PR, with least-privilege tokens", () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    expect(workflow).not.toMatch(/^\s*-?\s*uses:/m);
    expect(workflow).not.toMatch(/checkout|github\.head_ref|\$\{\{\s*github\.event\.pull_request\.(title|body|head)/);
    // Untrusted PR text never reaches a script through an expression.
    for (const expr of workflow.match(/\$\{\{[^}]*\}\}/g) ?? []) {
      expect(expr).toMatch(/^\$\{\{ (github\.(token|repository|sha|event_name|event\.pull_request\.number \|\| inputs\.pr)|secrets\.MIGRATIONS_CHECK_\w+( \|\| vars\.MIGRATIONS_CHECK_SITE_URL)?) \}\}$/);
    }
    expect(workflow).toContain('contents/scripts/check-migration-versions.mjs" -f ref="$BASE_REF"');
    expect(workflow).toContain('contents/supabase/migrations" -f ref="$BASE_REF"');
    const jobs = workflow.split(/^ {2}(?=[a-z-]+:\n {4}name:)/m).slice(1);
    expect(jobs).toHaveLength(2);
    for (const job of jobs) {
      expect(job).toMatch(/permissions:\n {6}contents: read\n {6}pull-requests: read\n/);
      expect(job).not.toMatch(/write/);
      expect(job).toContain('eval "$RESOLVE_PR"');
    }
  });

  it("passes labels and the fork flag to the checker through the environment (an older base copy ignores them)", () => {
    expect(workflow).toContain("PR_LABELS=$(jq -c '[.labels[].name]'");
    expect(workflow).toContain("PR_IS_FORK=$(jq -r '(.head.repo.full_name // \"\") != .base.repo.full_name'");
    expect(workflow).toContain('MIGRATIONS_CHECK_FORK="$PR_IS_FORK" node');
    expect(workflow).toContain('node "$RUNNER_TEMP/check-migration-versions.mjs" versions "$RUNNER_TEMP/base.json" "$RUNNER_TEMP/files.json"');
    expect(workflow).toContain('node "$RUNNER_TEMP/check-migration-versions.mjs" applied "$RUNNER_TEMP/files.json"');
  });

  it("gives the secret only to migrations-applied, through env, and never echoes it", () => {
    const [versionsJob, appliedJob] = workflow.split(/^ {2}(?=[a-z-]+:\n {4}name:)/m).slice(1);
    expect(versionsJob).not.toMatch(/secrets\.|vars\./);
    expect(appliedJob).toContain("MIGRATIONS_CHECK_TOKEN: ${{ secrets.MIGRATIONS_CHECK_TOKEN }}");
    expect(appliedJob).toContain("MIGRATIONS_CHECK_SITE_URL: ${{ secrets.MIGRATIONS_CHECK_SITE_URL || vars.MIGRATIONS_CHECK_SITE_URL }}");
    // Secrets appear only in env:, never in a script line, an echo or set -x.
    const runLines = workflow.split("\n").filter((l) => !/^\s*(#|MIGRATIONS_CHECK_(TOKEN|SITE_URL): )/.test(l));
    expect(runLines.join("\n")).not.toMatch(/secrets\.|\$MIGRATIONS_CHECK|set -x/);
  });

  it("is re-run by hand, so a fixed PR can go green without a new commit (documented)", () => {
    expect(workflow).toContain('re-run this job ("Re-run failed jobs"): no new commit is needed');
    expect(readFileSync("docs/deploy.md", "utf8")).toContain("Re-run failed jobs");
  });
});
