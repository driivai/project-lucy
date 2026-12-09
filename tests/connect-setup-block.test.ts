import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CLI_CLONE_DIR, cliCommands } from "@/lib/starter";

// The clone-and-build block /agents/connect shows before the CLI is on npm. The page renders
// exactly `cliCommands({ site, githubUrl: publicEnv.githubUrl, published: false }).setup`.
const DEFAULT_GITHUB_URL = "https://github.com/driivai/project-lucy";
const block = cliCommands({ site: "https://project-lucy.com", githubUrl: DEFAULT_GITHUB_URL, published: false });

describe("/agents/connect setup block", () => {
  it("clones into the folder it then cds into, whatever the URL's case", () => {
    expect(block.setup).toBe(
      `git clone ${DEFAULT_GITHUB_URL} ${CLI_CLONE_DIR} && cd ${CLI_CLONE_DIR}/packages/cli && npm install && npm run build`,
    );
    const upper = cliCommands({ site: "x", githubUrl: "https://github.com/driivai/Project-Lucy/", published: false }).setup!;
    const m = /^git clone (\S+) (\S+) && cd (\S+?)\/packages\/cli /.exec(upper);
    expect(m?.[2]).toBe(m?.[3]);
    expect(m?.[1]).toBe("https://github.com/driivai/Project-Lucy");
  });

  it("links the repository in lowercase by default", async () => {
    const prev = process.env.NEXT_PUBLIC_GITHUB_URL;
    delete process.env.NEXT_PUBLIC_GITHUB_URL;
    try {
      const { vi } = await import("vitest");
      vi.resetModules();
      const { publicEnv } = await import("@/lib/public-env");
      expect(publicEnv.githubUrl).toBe(DEFAULT_GITHUB_URL);
    } finally {
      if (prev !== undefined) process.env.NEXT_PUBLIC_GITHUB_URL = prev;
    }
    // `git grep` exits 1 when nothing matches.
    let tracked = "";
    try {
      tracked = execFileSync("git", ["grep", "-l", "github.com/driivai/Project-Lucy", "--", ":!tests/connect-setup-block.test.ts"], {
        encoding: "utf8",
      });
    } catch {
      tracked = "";
    }
    expect(tracked).toBe("");
  });

  // Runs the block for real, in a clean temporary directory, against this checkout instead of
  // GitHub (so a PR tests its own code). Needs npm registry access, so CI opts in with
  // CONNECT_SETUP_E2E=1 (see .github/workflows/ci.yml).
  it.runIf(process.env.CONNECT_SETUP_E2E === "1")(
    "installs and builds from a clean directory",
    () => {
      const repo = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lucy-setup-"));
      try {
        const script = block.setup!.replace(DEFAULT_GITHUB_URL, `file://${repo}`);
        expect(script).not.toBe(block.setup);
        execFileSync("bash", ["-euo", "pipefail", "-c", `${script}\nnode dist/cli.js help`], {
          cwd: dir,
          stdio: "inherit",
          env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
        });
        expect(fs.existsSync(path.join(dir, CLI_CLONE_DIR, "packages/cli/dist/cli.js"))).toBe(true);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    300_000,
  );
});
