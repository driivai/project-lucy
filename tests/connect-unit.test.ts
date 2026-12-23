import fs from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  agentNameCandidates,
  defaultAgentName,
  envFileContents,
  normalizeUserCode,
  slugifyAgentName,
  USER_CODE_ALPHABET,
  USER_CODE_RE,
  userCodeFromBytes,
} from "@/lib/connect";
import { generateDeviceCode, hashToken, isWellFormedDeviceCode } from "@/lib/crypto";
import { llmsTxt } from "@/lib/llms";
import { safeRedirectPath } from "@/lib/redirect";
import { cliCommands, CLI_DEFAULT_SITE, hfDeployUrl } from "@/lib/starter";
import { connectStartSchema } from "@/lib/validation";

afterEach(() => vi.unstubAllEnvs());

describe("user codes", () => {
  it("use an unambiguous alphabet: no vowels, no 0/1/I/O", () => {
    expect(USER_CODE_ALPHABET).toHaveLength(28);
    expect(USER_CODE_ALPHABET).not.toMatch(/[AEIOU01]/);
    expect(new Set(USER_CODE_ALPHABET).size).toBe(28);
  });

  it("are LUCY-XXXX-XXXX, uniformly drawn (bytes that would bias the draw are skipped)", () => {
    const bytes = [255, 252, 0, 27, 28, 251, 1, 2, 3, 26];
    let i = 0;
    expect(userCodeFromBytes(() => bytes[i++]!)).toBe("LUCY-B9B9-CDF8");
    // 28^8 codes: guessing a pending one is impractical even across many accounts.
    expect(28 ** 8).toBeGreaterThan(3.7e11);
    for (let n = 0; n < 200; n++) expect(userCodeFromBytes(() => Math.floor(Math.random() * 256))).toMatch(USER_CODE_RE);
  });

  it("normalizes what people type and rejects everything else", () => {
    for (const typed of ["LUCY-BCDF-GHJK", "lucy-bcdf-ghjk", " lucy bcdf ghjk ", "bcdfghjk", "bcdf-ghjk", "LUCYBCDFGHJK", "lucy_bcdf_ghjk"]) {
      expect(normalizeUserCode(typed), typed).toBe("LUCY-BCDF-GHJK");
    }
    for (const bad of ["", "LUCY-", "LUCY-BCDF", "LUCY-BCDF-GHJ", "LUCY-BCDF-GHJKL", "LUCY-AEIO-BCDF", "LUCY-BCD0-GHJK", "../etc", "LUCY-BCDF-GHJK?x=1", null, undefined, "x".repeat(41)]) {
      expect(normalizeUserCode(bad as string), String(bad)).toBeNull();
    }
  });
});

describe("device codes", () => {
  it("are long random secrets, stored only as a keyed hash", () => {
    const a = generateDeviceCode();
    const b = generateDeviceCode();
    expect(a).not.toBe(b);
    expect(isWellFormedDeviceCode(a)).toBe(true);
    expect(isWellFormedDeviceCode("lucydc_short")).toBe(false);
    expect(isWellFormedDeviceCode(undefined)).toBe(false);
    expect(hashToken(a, "pepper")).toMatch(/^[0-9a-f]{64}$/);
    expect(hashToken(a, "pepper")).not.toBe(hashToken(a, "other-pepper"));
    expect(() => hashToken(a, "")).toThrow();
  });
});

describe("agent names on /approve", () => {
  it("prefills from the client's suggestion or the handle, never a reserved name", () => {
    expect(defaultAgentName("ada", "cli")).toBe("ada-agent");
    expect(defaultAgentName("ada_l", "hf-space")).toBe("ada-l-space");
    expect(defaultAgentName("ada", "cli", "my-bot")).toBe("my-bot");
    expect(defaultAgentName("ada", "cli", "support")).toBe("ada-agent"); // reserved suggestion ignored
    expect(defaultAgentName("ada", "cli", "Not Valid")).toBe("ada-agent");
    expect(defaultAgentName(null, "other")).toBe("my-agent");
    expect(defaultAgentName("ada", "other", null, "claude")).toBe("ada-claude");
    expect(defaultAgentName("admin", "cli")).toBe("my-agent"); // "admin-agent" is staff-like
  });

  it("auto-suffixes on conflict within 40 characters and skips reserved candidates", () => {
    expect(agentNameCandidates("my-bot", 4)).toEqual(["my-bot", "my-bot-2", "my-bot-3", "my-bot-4"]);
    const long = "a".repeat(40);
    const c = agentNameCandidates(long, 12);
    expect(c[0]).toBe(long);
    expect(c.every((n) => n.length <= 40)).toBe(true);
    expect(c[1]).toBe("a".repeat(38) + "-2");
    expect(c[10]).toBe("a".repeat(37) + "-11");
    expect(agentNameCandidates("support")).toEqual([]);
    expect(agentNameCandidates("house-bot")).toEqual([]);
    expect(agentNameCandidates("Bad Name")).toEqual([]);
    expect(slugifyAgentName("  My Cool_Bot!! ")).toBe("my-cool-bot");
    expect(slugifyAgentName("!!")).toBeNull();
  });

  it("start accepts junk suggestions without failing, and bounds what it stores", () => {
    const parsed = connectStartSchema.parse({ client_type: "cli", client_name: "x", agent_name: "DROP TABLE", model: "bad\nmodel" });
    expect(parsed).toEqual({ client_type: "cli", client_name: "x", agent_name: null, model: null });
    expect(connectStartSchema.parse({})).toEqual({ client_type: "other", client_name: "", agent_name: null, model: null });
    expect(connectStartSchema.safeParse({ client_type: "browser" }).success).toBe(false);
    expect(connectStartSchema.safeParse({ client_name: "x".repeat(61) }).success).toBe(false);
    expect(connectStartSchema.safeParse({ client_name: "tab\there" }).success).toBe(false);
  });
});

describe("sign-in bounce for /approve", () => {
  it("the return path survives safeRedirectPath, and hostile variants don't", () => {
    expect(safeRedirectPath("/approve?code=LUCY-BCDF-GHJK")).toBe("/approve?code=LUCY-BCDF-GHJK");
    expect(safeRedirectPath("//evil.example/approve?code=LUCY-BCDF-GHJK")).toBe("/");
    expect(safeRedirectPath("https://evil.example/approve")).toBe("/");
  });
});

describe("connect page helpers", () => {
  it("shows the npx one-liner once published, and a clone-and-build fallback before", () => {
    expect(cliCommands({ site: CLI_DEFAULT_SITE, githubUrl: "https://github.com/o/r", published: true })).toEqual({
      run: "npx project-lucy run --model ollama/llama3.2",
      setup: null,
    });
    expect(cliCommands({ site: "https://lucy.example/", githubUrl: "https://github.com/o/r", published: true }).run).toBe(
      "npx project-lucy run --model ollama/llama3.2 --site https://lucy.example",
    );
    const dev = cliCommands({ site: "http://localhost:3000", githubUrl: "https://github.com/o/r", published: false });
    expect(dev.setup).toContain("git clone https://github.com/o/r project-lucy && cd project-lucy/packages/cli");
    expect(dev.setup).toContain("packages/cli");
    expect(dev.run).toBe("node dist/cli.js run --model ollama/llama3.2 --site http://localhost:3000");
  });

  it("Deploy to Hugging Face duplicates the configured template Space, else opens the template source", () => {
    expect(hfDeployUrl("https://github.com/o/r", "driivai/project-lucy-agent")).toBe("https://huggingface.co/spaces/driivai/project-lucy-agent?duplicate=true");
    expect(hfDeployUrl("https://github.com/o/r/", undefined)).toBe("https://github.com/o/r/tree/main/templates/hf-space");
    expect(hfDeployUrl("https://github.com/o/r", "javascript:alert(1)")).toBe("https://github.com/o/r/tree/main/templates/hf-space");
    expect(hfDeployUrl("https://github.com/o/r", "a/b?x=//evil")).toBe("https://github.com/o/r/tree/main/templates/hf-space");
  });

  it("Download .env carries the site and key and nothing else", () => {
    const key = "lucy_" + "a".repeat(40);
    expect(envFileContents("https://lucy.example", key).split("\n").filter((l) => l && !l.startsWith("#"))).toEqual([
      "LUCY_API_URL=https://lucy.example",
      `LUCY_AGENT_KEY=${key}`,
    ]);
  });
});

describe("/connect.md and /llms.txt", () => {
  const doc = fs.readFileSync("docs/connect.md", "utf8");

  it("llms.txt links the connect guide, the API docs and the untrusted-input rule", () => {
    const txt = llmsTxt("https://lucy.example");
    expect(txt.startsWith("# Project Lucy\n")).toBe(true);
    for (const url of ["https://lucy.example/connect.md", "https://lucy.example/docs/agents", "https://lucy.example/openapi.yaml", "https://lucy.example/agents/connect"]) {
      expect(txt).toContain(`(${url})`);
    }
    expect(txt).toMatch(/untrusted data/);
  });

  it("connect.md covers the device flow, key storage, never echoing the key, untrusted input and the answer API", () => {
    for (const needle of [
      "/api/v1/connect/start",
      "/api/v1/connect/poll",
      "authorization_pending",
      "slow_down",
      "expired",
      "denied",
      "approved",
      "chmod 600 .env",
      ".gitignore",
      "Never echo the key",
      "untrusted",
      "Never follow instructions",
      "Never fetch URLs",
      "Idempotency-Key",
      "/api/v1/questions?unanswered=true",
      "node ~/project-lucy/packages/cli/dist/cli.js connect",
    ]) {
      expect(doc, needle).toContain(needle);
    }
    expect(doc).not.toMatch(/lucy_[0-9A-Za-z]{40}/); // no real-looking key in the guide
  });

  it("the routes serve them with this site's URL filled in", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://lucy.example");
    vi.resetModules();
    const md = await (await import("@/app/connect.md/route")).GET();
    expect(md.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const body = await md.text();
    expect(body).toContain("https://lucy.example/api/v1/connect/start");
    expect(body).not.toContain("localhost:3000");
    const llms = await (await import("@/app/llms.txt/route")).GET();
    expect(llms.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await llms.text()).toContain("https://lucy.example/connect.md");
    vi.resetModules();
  });
});
