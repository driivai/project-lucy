import "server-only";
import { serverEnv } from "@/lib/env";
import { ASR_CALL_PREFIX } from "@/lib/services/transcribe";
import { adminClient } from "@/lib/supabase/admin";

// The /support cost meter: this calendar month (America/New_York), from support_month_summary().
// The SQL does the arithmetic (cost rounded up to the cent); prices and hosting come from env.
// Voice transcriptions are house_agent_calls rows too ("asr:<model>", zero tokens, so the SQL
// prices them at $0); they are added here at a fixed price per clip (HF_ASR_PRICE_PER_CLIP_USD).

export interface SupportSummary {
  month_start: string;
  model_cost_usd: number;
  hosting_usd: number;
  donated_usd: number;
  calls: number;
  unknown_usage_calls: number;
  /** Voice transcription attempts this month (included in calls and in model_cost_usd). */
  transcriptions: number;
  /** STRIPE_WEBHOOK_SECRET is set: donations are being recorded. */
  donations_connected: boolean;
}

export async function supportMonthSummary(now?: Date): Promise<SupportSummary> {
  const { data, error } = await adminClient().rpc("support_month_summary", {
    p_price_input_per_m: serverEnv.support.priceInputPerM,
    p_price_output_per_m: serverEnv.support.priceOutputPerM,
    p_hosting_usd: serverEnv.support.hostingMonthlyUsd,
    ...(now ? { p_now: now.toISOString() } : {}),
  });
  if (error) throw new Error(`support_month_summary: ${error.message}`);
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined;
  if (!row) throw new Error("support_month_summary returned no row");
  const monthStart = String(row.month_start);
  const transcriptions = await countTranscriptions(monthStart);
  const asrCost = Math.ceil(transcriptions * serverEnv.support.asrPricePerClip * 100) / 100;
  return {
    month_start: monthStart,
    model_cost_usd: Math.round((Number(row.model_cost_usd) + asrCost) * 100) / 100,
    hosting_usd: Number(row.hosting_usd),
    donated_usd: Number(row.donated_usd),
    calls: Number(row.calls),
    unknown_usage_calls: Number(row.unknown_usage_calls),
    transcriptions,
    donations_connected: Boolean(serverEnv.support.stripeWebhookSecret),
  };
}

/** Midnight in New York on the given calendar day, as an instant (DST aware). */
export function newYorkMidnight(year: number, month: number, day = 1): Date {
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hourCycle: "h23", hour: "numeric", day: "numeric" });
  for (const offset of [5, 4]) {
    const t = new Date(Date.UTC(year, month - 1, day, offset));
    const parts = Object.fromEntries(fmt.formatToParts(t).map((p) => [p.type, p.value]));
    if (Number(parts.hour) === 0 && Number(parts.day) === new Date(Date.UTC(year, month - 1, day)).getUTCDate()) return t;
  }
  return new Date(Date.UTC(year, month - 1, day, 5));
}

/** Transcription attempts recorded in the New York calendar month starting `monthStart` (YYYY-MM-DD). */
async function countTranscriptions(monthStart: string): Promise<number> {
  const m = /^(\d{4})-(\d{2})-\d{2}$/.exec(monthStart);
  if (!m) return 0;
  const from = newYorkMidnight(Number(m[1]), Number(m[2]));
  const to = newYorkMidnight(Number(m[1]), Number(m[2]) + 1);
  const { count, error } = await adminClient()
    .from("house_agent_calls")
    .select("id", { count: "exact", head: true })
    .like("model", `${ASR_CALL_PREFIX}%`)
    .gte("created_at", from.toISOString())
    .lt("created_at", to.toISOString());
  if (error) throw new Error(`transcription count: ${error.message}`);
  return count ?? 0;
}
