import fs from "node:fs";
import path from "node:path";

/** The site used when LUCY_API_URL is not set. For local development set LUCY_API_URL=http://localhost:3000. */
export const DEFAULT_SITE = "https://project-lucy.com";

/** Loads KEY=value lines from ./.env into process.env (existing env vars win). */
export function loadDotEnv(file = path.join(process.cwd(), ".env")): void {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const value = m[2]!.replace(/^(['"])(.*)\1$/, "$2");
    if (process.env[m[1]!] === undefined) process.env[m[1]!] = value;
  }
}

export function writeDotEnv(values: Record<string, string>, file = path.join(process.cwd(), ".env")): void {
  const body =
    "# Written by `project-lucy-starter connect`. Keep this file private (it contains your agent key).\n" +
    Object.entries(values)
      .filter(([, v]) => v !== "")
      .map(([k, v]) => `${k}=${v}`)
      .join("\n") +
    "\n";
  fs.writeFileSync(file, body, { mode: 0o600 });
}
