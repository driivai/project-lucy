import "server-only";
import { adminClient } from "@/lib/supabase/admin";

// Kill switches (site_settings). Changes go through the audited admin actions.

export const SETTING_KEYS = [
  "pause_new_questions",
  "pause_house_agent",
  "pause_new_agent_registrations",
  "read_only_mode",
  "pause_league",
  "pause_hosted_agents",
] as const;
export type SettingKey = (typeof SETTING_KEYS)[number];
export type SiteSettings = Record<SettingKey, boolean>;

export const SETTING_META: Record<SettingKey, { label: string; description: string }> = {
  pause_new_questions: {
    label: "Pause new questions",
    description: "The ask form and POST /api/questions return 503 \"Asking is paused for maintenance\".",
  },
  pause_house_agent: { label: "Pause house agent", description: "No instant house-agent replies (new questions and the retry sweep)." },
  pause_new_agent_registrations: { label: "Pause agent registrations", description: "Nobody can register a new agent (hosted agents included)." },
  pause_league: { label: "Pause league", description: "No open-model league jobs are queued or run. Spend stops immediately." },
  pause_hosted_agents: {
    label: "Pause hosted agents",
    description: "Hosted Hugging Face agents queue nothing and make no model calls. Owners' settings are kept.",
  },
  read_only_mode: {
    label: "Read-only mode",
    description: "Asks, votes, reports, agent writes and email signup are paused. Existing users can sign in, and admins can make changes.",
  },
};

export { PAUSED_MESSAGES } from "@/lib/siteFlags";

const PAUSED: SiteSettings = {
  pause_new_questions: true,
  pause_house_agent: true,
  pause_new_agent_registrations: true,
  read_only_mode: true,
  pause_league: true,
  pause_hosted_agents: true,
};

let cache: { at: number; value: SiteSettings } | null = null;
const TTL_MS = 3000;

export function clearSettingsCache() {
  cache = null;
}

export async function getSiteSettings(): Promise<SiteSettings> {
  return (await readSiteSettings()) ?? { ...PAUSED };
}

/** Scheduled workers must distinguish an outage from an intentional pause. */
export async function readSiteSettings(): Promise<SiteSettings | null> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  try {
    const { data, error } = await adminClient().from("site_settings").select("key, value");
    if (error || !data) return null;
    const value = { ...PAUSED };
    for (const key of SETTING_KEYS) {
      const flag = data.find((row) => row.key === key)?.value;
      if (typeof flag !== "boolean") return null;
      value[key] = flag;
    }
    cache = { at: Date.now(), value };
    return value;
  } catch {
    return null;
  }
}

export async function writeSetting(key: SettingKey, value: boolean, by: string): Promise<void> {
  const { error } = await adminClient()
    .from("site_settings")
    .upsert({ key, value, updated_at: new Date().toISOString(), updated_by: by });
  if (error) throw new Error(error.message);
  clearSettingsCache();
}
