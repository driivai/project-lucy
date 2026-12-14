import { readFileSync } from "node:fs";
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
  try {
    const response = await request(new URL("/api/health", url), {
      signal: AbortSignal.timeout(15_000), redirect: "error", cache: "no-store",
    });
    if (response.ok) {
      const data = await response.json();
      if (data?.ok === true && data.db === true && typeof data.version === "string" && data.version.trim()) return;
    }
  } catch {
    // Use the same safe error for timeouts, network failures and malformed JSON.
  }
  throw new Error("The production health check failed.");
}

export function checkConfig(origin, key, command) {
  httpsOrigin(origin);
  if (!/^lucy_[A-Za-z0-9]{40}$/.test(key ?? "")) throw new Error("Configure the dedicated SMOKE_AGENT_KEY.");
  if (typeof command !== "string" || !command.trim()) throw new Error("The smoke command is missing from package.json.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    switch (process.argv[2]) {
      case "health": await checkHealth(process.env.SMOKE_BASE_URL); break;
      case "config": {
        const command = JSON.parse(readFileSync("package.json", "utf8")).scripts?.smoke;
        checkConfig(process.env.SMOKE_BASE_URL, process.env.SMOKE_AGENT_KEY, command);
        break;
      }
      default: throw new Error("Expected health or config.");
    }
  } catch (error) {
    console.error("::error::" + error.message);
    process.exitCode = 1;
  }
}
