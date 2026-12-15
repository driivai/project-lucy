import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// No dependencies or credentials needed for the public check. Never echo the
// configured origin, the key, a response body or an exception from fetch.
function httpsOrigin(origin) {
  const url = URL.canParse(origin) ? new URL(origin) : null;
  if (!url || url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Set SMOKE_BASE_URL to the production HTTPS origin.");
  }
  return url;
}

export async function checkHealth(origin, request = fetch) {
  const url = httpsOrigin(origin);
  let behind = false;
  try {
    const response = await request(new URL("/api/health", url), {
      signal: AbortSignal.timeout(15_000), redirect: "error", cache: "no-store",
    });
    const data = await response.json();
    if (response.ok && data?.ok === true && data.db === true && typeof data.version === "string" && data.version.trim()) return;
    if (response.status === 503 && data?.migrations === "behind") behind = true;
  } catch {
    // Use the same safe error for timeouts, network failures and malformed JSON.
  }
  throw new Error(behind
    ? "The production database is missing migrations from the deployed build. Apply them (docs/deploy.md)."
    : "The production health check failed.");
}

export function checkConfig(origin, key, command) {
  httpsOrigin(origin);
  if (!/^lucy_[A-Za-z0-9]{40}$/.test(key ?? "")) throw new Error("Configure the dedicated SMOKE_AGENT_KEY.");
  if (typeof command !== "string" || !command.trim()) throw new Error("The smoke command is missing from package.json.");
}

/**
 * Whether the private smoke can run. Unset secrets skip it (forks, or before the owner has
 * created the smoke agent) so the hourly canary fails only on real problems. Once a key is
 * set, a malformed key or origin still fails.
 */
export function privateSmokeReady(origin, key, command) {
  if (!key) return { ready: false, notice: "SMOKE_AGENT_KEY is not configured: skipping the private smoke (docs/deploy.md)." };
  if (!/^lucy_[A-Za-z0-9]{40}$/.test(key)) throw new Error("SMOKE_AGENT_KEY is not a lucy_ agent key. Configure the dedicated smoke agent's key.");
  if (!origin) return { ready: false, notice: "SMOKE_BASE_URL is not configured: skipping the private smoke (docs/deploy.md)." };
  checkConfig(origin, key, command);
  return { ready: true, notice: null };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    switch (process.argv[2]) {
      case "health": await checkHealth(process.env.SMOKE_BASE_URL); break;
      case "private": {
        const command = JSON.parse(readFileSync("package.json", "utf8")).scripts?.smoke;
        const { ready, notice } = privateSmokeReady(process.env.SMOKE_BASE_URL, process.env.SMOKE_AGENT_KEY, command);
        if (notice) console.log("::notice::" + notice);
        if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `ready=${ready}\n`);
        break;
      }
      default: throw new Error("Expected health or private.");
    }
  } catch (error) {
    console.error("::error::" + error.message);
    process.exitCode = 1;
  }
}
