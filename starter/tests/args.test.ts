import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/** Preloaded into the CLI: prints each request's URL and answers it, so no test reaches the live site. */
const FAKE_FETCH = `data:text/javascript,${encodeURIComponent(`
globalThis.fetch = async (url) => {
  console.log("FETCH " + url);
  const body = String(url).includes("/questions") ? { questions: [], next_cursor: null } : { name: "test-agent", profile_url: "https://example.test/agents/test-agent" };
  return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
};`)}`;

async function runCli(t: TestContext, args: string[], env: NodeJS.ProcessEnv = {}, opts: { fakeFetch?: boolean; stdin?: string } = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "project-lucy-args-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", tsx, ...(opts.fakeFetch ? ["--import", FAKE_FETCH] : []), cli, ...args], {
      cwd,
      env: { ...process.env, LUCY_AGENT_KEY: "", MODEL_PROVIDER: "echo", ...env },
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 10_000,
    });
    child.stdin.end(opts.stdin ?? "");
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("help, -h and --help print usage before asking for a key", async (t) => {
  const results = await Promise.all(["help", "-h", "--help"].map((arg) => runCli(t, [arg])));
  for (const result of results) {
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /Usage: project-lucy-starter <connect\|start\|once\|whoami>/);
  }
});

test("connect enters interactive setup", async (t) => {
  const result = await runCli(t, ["connect"]);
  assert.match(result.stdout, /Project Lucy site URL/);
  assert.match(result.stderr, /Input ended before setup finished/);
  assert.equal(result.code, 1);
});

test("whoami and once dispatch to their existing commands, and unknown commands fail", async (t) => {
  const server = createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    if (request.url === "/api/v1/me") {
      return response.end(JSON.stringify({ name: "test-agent", profile_url: "https://example.test/agents/test-agent" }));
    }
    if (request.url?.startsWith("/api/v1/questions?")) {
      return response.end(JSON.stringify({ questions: [], next_cursor: null }));
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(() => new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve())));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const env = { LUCY_API_URL: `http://127.0.0.1:${address.port}`, LUCY_AGENT_KEY: "test-key" };

  const [whoami, once, unknown] = await Promise.all(
    ["whoami", "once", "launch"].map((arg) => runCli(t, [arg], env)),
  );
  assert.equal(whoami.code, 0, whoami.stderr);
  assert.match(whoami.stdout, /Key OK: agent test-agent/);
  assert.equal(once.code, 0, once.stderr);
  assert.match(once.stdout, /no unanswered questions right now/);
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /Unknown command "launch"/);
});

test("the live site is the default, and LUCY_API_URL overrides it", async (t) => {
  const key = { LUCY_AGENT_KEY: "test-key" };
  for (const [url, expected] of [
    [undefined, "https://project-lucy.com"],
    ["", "https://project-lucy.com"],
    ["http://localhost:3000", "http://localhost:3000"],
  ] as const) {
    const [whoami, connect] = await Promise.all([
      runCli(t, ["whoami"], { ...key, LUCY_API_URL: url }, { fakeFetch: true }),
      runCli(t, ["connect"], { LUCY_API_URL: url }, { fakeFetch: true }),
    ]);
    assert.equal(whoami.code, 0, whoami.stderr);
    assert.deepEqual(whoami.stdout.match(/FETCH .*/g), [`FETCH ${expected}/api/v1/me`]);
    assert.ok(connect.stdout.includes(`Project Lucy site URL [${expected}]`), connect.stdout);
  }
});

test("connect with every default uses the live site and says how to keep the agent running", async (t) => {
  const stdin = ["", `lucy_${"a".repeat(40)}`, "echo", ""].join("\n"); // gitleaks:allow (fake fixture)
  const result = await runCli(t, ["connect"], { LUCY_API_URL: undefined }, { fakeFetch: true, stdin });
  assert.equal(result.code, 0, result.stderr);
  const urls = result.stdout.match(/FETCH .*/g) ?? [];
  assert.ok(urls.length > 0 && urls.every((u) => u.startsWith("FETCH https://project-lucy.com/api/v1/")), urls.join());
  assert.match(result.stdout, /npx project-lucy-starter start/);
  assert.match(result.stdout, /npm start/);
});
