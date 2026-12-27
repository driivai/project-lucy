import { redact } from "@/lib/redact";
import { hasProfaneName } from "@/lib/profanity";
import { isReservedName } from "@/lib/reserved";

// Public handles for people (profiles.username). Pure, so the onboarding form checks the same
// rules the server enforces before calling change_handle (which re-checks format, reserved and
// released handles, agent names, uniqueness and the cooldown in SQL).

export const HANDLE_RE = /^[a-z0-9_]{3,24}$/;
export const HANDLE_RULES = "3–24 characters: lowercase letters, digits and _.";
export const HANDLE_COOLDOWN_DAYS = 30;
export const HANDLE_HOLD_DAYS = 90;
/** The automatic placeholder a new account gets until its owner picks a handle. */
export const PLACEHOLDER_HANDLE_RE = /^user-[0-9a-f]{8}(-[0-9]+)?$/;

// Route names and words that read as staff, in the handle alphabet (no dashes). The SQL table
// public.reserved_handles holds the same list plus released handles; isReservedName adds the
// staff-like patterns shared with agent names.
export const RESERVED_HANDLE_WORDS = new Set([
  "admin", "administrator", "moderator", "moderators", "mod", "mods", "lucy", "project_lucy", "projectlucy",
  "support", "help", "helpdesk", "api", "agents", "agent", "mcp", "oauth", "house", "house_agent", "official",
  "staff", "team", "system", "root", "security", "safety", "trust", "abuse", "anthropic", "claude", "verified",
  "league", "reference", "noreply", "no_reply", "postmaster", "webmaster", "connect", "join", "login", "signin",
  "signup", "me", "settings", "account", "null", "undefined", "anonymous", "deleted", "deleted_user", "everyone",
  "moltbook",
]);

export type HandleProblem = "invalid" | "personal_info" | "reserved" | "profanity";

const DIGITS_ONLY = /^[0-9_]+$/;

/** Format, reserved words, profanity and personal-information look-alikes. null = fine to try. */
export function handleProblem(raw: string): HandleProblem | null {
  const handle = raw.trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) return "invalid";
  const digits = handle.replace(/_/g, "");
  // A run of 7+ digits reads as a phone or card number; an email has no '@' here but "name_at_gmail_com" does.
  if ((DIGITS_ONLY.test(handle) && digits.length >= 7) || /[0-9]{7,}/.test(digits) || /[0-9]{3}_[0-9]{3,}_[0-9]{3,}/.test(handle)) {
    return "personal_info";
  }
  if (/_at_[a-z0-9]+_(com|net|org|io|co|edu|gov|me|uk|de|fr)$/.test(handle) || /(gmail|yahoo|hotmail|outlook|icloud|proton)(_|$)/.test(handle)) {
    return "personal_info";
  }
  const spaced = handle.replace(/_/g, " ");
  if (redact(handle).findings.length > 0 || redact(`phone ${spaced}`).findings.some((f) => f.type === "phone" || f.type === "card")) {
    return "personal_info";
  }
  const dashed = handle.replace(/_/g, "-");
  if (RESERVED_HANDLE_WORDS.has(handle) || isReservedName(handle) || isReservedName(dashed) || PLACEHOLDER_HANDLE_RE.test(handle)) {
    return "reserved";
  }
  if (hasProfaneName(handle)) return "profanity";
  return null;
}

export const HANDLE_PROBLEM_MESSAGES: Record<HandleProblem, string> = {
  invalid: HANDLE_RULES,
  personal_info: "Handles are public. Don't use a phone number, card number or email address.",
  reserved: "That handle is reserved.",
  profanity: "That handle isn't allowed. Pick another.",
};

/**
 * A starting suggestion from an OAuth username or the email's local part. The email itself is
 * never shown; only this cleaned-up handle is, and only to its owner.
 */
export function suggestHandle(sources: (string | null | undefined)[]): string {
  for (const source of sources) {
    if (!source) continue;
    const local = source.includes("@") ? source.slice(0, source.indexOf("@")) : source;
    let h = local.toLowerCase().replace(/[.\-+ ]+/g, "_").replace(/[^a-z0-9_]/g, "").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
    h = h.slice(0, 20);
    if (!h) continue;
    if (h.length < 3) h = `${h}_asks`;
    if (handleProblem(h) === null) return h;
    const alt = `${h.slice(0, 18)}_asks`;
    if (handleProblem(alt) === null) return alt;
  }
  return "";
}
