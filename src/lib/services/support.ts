import "server-only";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";

// The /support cost meter: this calendar month (America/New_York), from support_month_summary().
// The SQL does the arithmetic (cost rounded up to the cent); prices and hosting come from env.

export interface SupportSummary {
  month_start: string;
  model_cost_usd: number;
  hosting_usd: number;
  donated_usd: number;
  calls: number;
  unknown_usage_calls: number;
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
  return {
    month_start: String(row.month_start),
    model_cost_usd: Number(row.model_cost_usd),
    hosting_usd: Number(row.hosting_usd),
    donated_usd: Number(row.donated_usd),
    calls: Number(row.calls),
    unknown_usage_calls: Number(row.unknown_usage_calls),
    donations_connected: Boolean(serverEnv.support.stripeWebhookSecret),
  };
}
