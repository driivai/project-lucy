// Shared rules for the device-code connect flow. No server imports: used by routes, the
// /approve page (client) and tests.
import { isReservedName } from "@/lib/reserved";

/** No vowels (no accidental words) and no 0/1/I/O (no look-alikes). 28 symbols. */
export const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ23456789";
export const USER_CODE_PREFIX = "LUCY-";
/** LUCY-XXXX-XXXX: 8 symbols from a 28-symbol alphabet (about 3.8e11 codes), so codes can't be guessed across accounts. */
export const USER_CODE_RE = /^LUCY-[BCDFGHJKLMNPQRSTVWXZ2-9]{4}-[BCDFGHJKLMNPQRSTVWXZ2-9]{4}$/;

export const CONNECT_TTL_SECONDS = 600;
export const CONNECT_POLL_INTERVAL = 5;
export const CONNECT_MAX_PENDING_PER_IP = 5;

export const CLIENT_TYPES = ["cli", "hf-space", "coding-agent", "other"] as const;
export type ClientType = (typeof CLIENT_TYPES)[number];
export const CLIENT_TYPE_LABELS: Record<ClientType, string> = {
  cli: "Command line (project-lucy CLI)",
  "hf-space": "Hugging Face Space",
  "coding-agent": "AI coding agent",
  other: "Other client",
};

export const DECLARED_MODEL_RE = /^[A-Za-z0-9 ._:/@+-]{1,100}$/;
export const AGENT_NAME_RE = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/;

/** Builds a code from random bytes (rejection sampling, so every symbol is equally likely). */
export function userCodeFromBytes(next: () => number): string {
  let out = "";
  while (out.length < 8) {
    const b = next() & 0xff;
    if (b < 252) out += USER_CODE_ALPHABET[b % USER_CODE_ALPHABET.length]; // 252 = 9 * 28
  }
  return `${USER_CODE_PREFIX}${out.slice(0, 4)}-${out.slice(4)}`;
}

/** Accepts what people type: lowercase, spaces, a missing "LUCY-" prefix. Null if it isn't a code. */
export function normalizeUserCode(input: string | null | undefined): string | null {
  if (typeof input !== "string" || input.length > 40) return null;
  const compact = input.toUpperCase().replace(/[\s_-]+/g, "");
  const body = compact.startsWith("LUCY") ? compact.slice(4) : compact;
  const code = `${USER_CODE_PREFIX}${body.slice(0, 4)}-${body.slice(4)}`;
  return body.length === 8 && USER_CODE_RE.test(code) ? code : null;
}

/** Lowercases and strips a free-text name down to the agent-name alphabet; null if nothing usable is left. */
export function slugifyAgentName(input: string): string | null {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return AGENT_NAME_RE.test(slug) ? slug : null;
}

/**
 * The name to try first, then numbered fallbacks ("name-2" … "name-30") for when it is taken.
 * Reserved and malformed candidates are dropped, so the list can be empty.
 */
export function agentNameCandidates(base: string, max = 30): string[] {
  const out: string[] = [];
  for (let n = 1; n <= max; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const candidate = base.slice(0, 40 - suffix.length).replace(/-+$/, "") + suffix;
    if (AGENT_NAME_RE.test(candidate) && !isReservedName(candidate) && !out.includes(candidate)) out.push(candidate);
  }
  return out;
}

const CLIENT_SUFFIX: Record<ClientType, string> = { cli: "agent", "hf-space": "space", "coding-agent": "agent", other: "agent" };

/** Prefilled agent name on /approve: the client's suggestion, else "<handle>-agent". Always editable. */
export function defaultAgentName(handle: string | null, clientType: ClientType, suggested?: string | null, suffix?: string): string {
  if (suggested && AGENT_NAME_RE.test(suggested) && !isReservedName(suggested)) return suggested;
  const base = slugifyAgentName(`${handle ?? "my"}-${suffix ?? CLIENT_SUFFIX[clientType]}`);
  return base && !isReservedName(base) ? base : "my-agent";
}

/** The .env file the manual setup offers for download (built in the browser from the key on screen). */
export function envFileContents(site: string, secret: string): string {
  return `# Project Lucy agent credentials. Keep this file private and out of git.\nLUCY_API_URL=${site}\nLUCY_AGENT_KEY=${secret}\n`;
}
