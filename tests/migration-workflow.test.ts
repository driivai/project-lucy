import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// .github/workflows/migrations.yml: warn on every PR with migrations, and fail a PR that
// changes a migration that already exists on main. Its jq programs run here against fixtures.

const workflow = readFileSync(".github/workflows/migrations.yml", "utf8");

/** The literal block scalar `NAME: |` in the workflow, without its indentation. */
function block(name: string): string {
  const lines = workflow.split("\n");
  const start = lines.findIndex((l) => l.trim() === `${name}: |`);
  expect(start, name).toBeGreaterThan(-1);
  const indent = lines[start]!.search(/\S/);
  const body: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && line.search(/\S/) <= indent) break;
    body.push(line);
  }
  const strip = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
  return body.map((l) => l.slice(strip)).join("\n");
}

let hasJq = true;
try { execFileSync("jq", ["--version"]); } catch { hasJq = false; }

function jq(program: string, input: unknown, args: string[] = []): string {
  const dir = mkdtempSync(path.join(tmpdir(), "lucy-jq-"));
  const file = path.join(dir, "in.json");
  writeFileSync(file, JSON.stringify(input));
  return execFileSync("jq", ["-r", ...args, program, file], { encoding: "utf8" });
}

const merged = [
  { path: "supabase/migrations/20261214000003_league_reservations.sql", sha: "aaa" },
  { path: "supabase/migrations/20261214000002_redaction_pages.sql", sha: "bbb" },
];
const file = (filename: string, status: string, sha: string, previous_filename?: string) =>
  ({ filename, status, sha, ...(previous_filename ? { previous_filename } : {}) });

describe("migration workflow configuration", () => {
  it("runs on pull_request to main and by hand, never on the blocked pull_request_target", () => {
    expect(workflow).toMatch(/^on:\n {2}pull_request:\n {4}branches: \[main\]\n {4}types: \[opened, synchronize, reopened, edited, ready_for_review\]\n/m);
    expect(workflow).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}pr:\n/m);
    expect(workflow).not.toMatch(/^\s+pull_request_target:/m);
    expect(workflow).toContain(`case "$PR" in ''|*[!0-9]*)`);
    // A fork PR's read-only token can't comment: the warning job says so and stops.
    expect(workflow).toContain('if [ "$PR_IS_FORK" = "true" ]; then');
  });

  it("runs no third-party actions and nothing from the PR, with least-privilege tokens", () => {
    expect(workflow).not.toMatch(/^\s*-?\s*uses:/m); // nothing to pin; nothing checked out
    expect(workflow).not.toMatch(/checkout|github\.head_ref|\$\{\{\s*github\.event\.pull_request\.(title|body|head)/);
    for (const expr of workflow.match(/\$\{\{[^}]*\}\}/g) ?? []) {
      expect(expr).toMatch(/^\$\{\{ github\.(token|repository|event\.pull_request\.number \|\| inputs\.pr) \}\}$/);
    }
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    const jobs = workflow.split(/^ {2}(?=[a-z-]+:\n {4}name:)/m).slice(1);
    expect(jobs).toHaveLength(2);
    const [guard, warning] = jobs;
    expect(guard).toMatch(/permissions:\n {6}contents: read\n {6}pull-requests: read\n/);
    expect(warning).toMatch(/permissions:\n {6}pull-requests: write\n {4}env:/);
    expect(warning).toContain("⚠️ This PR has database migrations. They must be applied to production before merging.");
  });
});

describe.skipIf(!hasJq)("merged migrations are immutable", () => {
  const violations = (files: unknown[]) =>
    jq(block("VIOLATIONS"), files, ["--slurpfile", "merged", writeMerged()]).trim().split("\n").filter(Boolean);
  const writeMerged = () => {
    const p = path.join(mkdtempSync(path.join(tmpdir(), "lucy-merged-")), "merged.json");
    writeFileSync(p, JSON.stringify(merged));
    return p;
  };

  it("allows new migrations and unrelated files", () => {
    expect(violations([
      file("supabase/migrations/20261215000001_migration_status.sql", "added", "new"),
      file("src/app/api/health/route.ts", "modified", "x"),
      file("supabase/migrations/20261214000003_league_reservations.sql", "added", "aaa"), // identical
    ])).toEqual([]);
  });

  it("fails on modifying, removing or renaming a migration that exists on main", () => {
    expect(violations([file("supabase/migrations/20261214000003_league_reservations.sql", "modified", "changed")]))
      .toEqual(["supabase/migrations/20261214000003_league_reservations.sql (modified)"]);
    expect(violations([file("supabase/migrations/20261214000002_redaction_pages.sql", "removed", "bbb")]))
      .toEqual(["supabase/migrations/20261214000002_redaction_pages.sql (removed)"]);
    expect(violations([file("supabase/migrations/20261216000000_renamed.sql", "renamed", "bbb",
      "supabase/migrations/20261214000002_redaction_pages.sql")]))
      .toEqual(["supabase/migrations/20261214000002_redaction_pages.sql (renamed)"]);
    // Moving a merged migration out of the folder is also a removal from main's history.
    expect(violations([file("supabase/old.sql", "renamed", "aaa", "supabase/migrations/20261214000003_league_reservations.sql")]))
      .toHaveLength(1);
  });
});

describe.skipIf(!hasJq)("migration warning comment", () => {
  const comment = (files: unknown[]) => jq(block("COMMENT"), files, ["--arg", "marker", "<!-- m -->"]);

  it("posts nothing for a PR without migrations", () => {
    expect(comment([file("README.md", "modified", "x")])).toBe("");
  });

  it("lists the PR's migrations, echoing only well-formed names", () => {
    const body = comment([
      file("supabase/migrations/20261215000001_migration_status.sql", "added", "x"),
      file("supabase/migrations/@everyone `oops`.sql", "added", "y"),
      file("src/x.ts", "modified", "z"),
    ]);
    expect(body.startsWith("<!-- m -->\n⚠️ This PR has database migrations. They must be applied to production before merging.")).toBe(true);
    expect(body).toContain("- `20261215000001_migration_status.sql` (added)");
    expect(body).toContain("- 1 other file(s) under `supabase/migrations/`");
    expect(body).not.toContain("@everyone");
    expect(body).toContain("review → apply to production → re-run `migrations-applied` until it is green → merge → verify `/api/health`");
  });
});
