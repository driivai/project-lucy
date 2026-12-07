import "server-only";
import Stripe from "stripe";
import { adminClient } from "@/lib/supabase/admin";

// Donations ledger, fed only by verified Stripe webhooks (POST /api/stripe/webhook). Stripe hosts
// checkout through Payment Links; we never see card data. Each row holds ONLY the Stripe event id
// (idempotency), once/monthly, the amount in cents (negative for refunds), the currency and the
// time. No email, name, customer id, address or anything else about the donor is read into a row.

export interface LedgerEntry {
  stripe_event_id: string;
  kind: "once" | "monthly";
  amount_cents: number;
  currency: string;
  created_at: string;
}

export type LedgerDecision = { entry: LedgerEntry } | { skip: string };

/** The only events we act on. Anything else is acknowledged and ignored. */
export const HANDLED_EVENTS = ["checkout.session.completed", "invoice.paid", "refund.created", "refund.updated"] as const;

// Narrow views of the Stripe objects: only the fields we read (and nothing personal).
interface CheckoutSessionView {
  mode?: string | null;
  payment_status?: string | null;
  amount_total?: number | null;
  currency?: string | null;
}
interface InvoiceView {
  billing_reason?: string | null;
  amount_paid?: number | null;
  currency?: string | null;
}
interface RefundView {
  amount?: number | null;
  currency?: string | null;
  status?: string | null;
}

const isCurrency = (c: unknown): c is string => typeof c === "string" && /^[a-zA-Z]{3}$/.test(c);
const cents = (n: unknown): number | null => (typeof n === "number" && Number.isInteger(n) ? n : null);

/**
 * Decides what (if anything) a verified event adds to the ledger. Pure: no I/O.
 * - checkout.session.completed, paid: a one-off gift (mode payment) or the first month of a
 *   subscription (mode subscription).
 * - invoice.paid: a subscription renewal. The first invoice (billing_reason subscription_create)
 *   is skipped because its checkout.session.completed already recorded that payment.
 * - refund.created / refund.updated: one row per Refund object, counted once, when it reaches
 *   status "succeeded": refund.created already succeeded, or refund.updated whose previous status
 *   was something else (a pending refund that completed). Each Refund carries its own amount, so
 *   partial refunds are exact without reading a charge's running total. If a succeeded refund later
 *   fails or is canceled, a positive row reverses it. charge.refunded is not handled: it would count
 *   the same refunds a second time.
 */
export function ledgerEntryFor(event: { id: string; type: string; created: number; data: { object: unknown; previous_attributes?: unknown } }): LedgerDecision {
  const created_at = new Date(event.created * 1000).toISOString();
  const base = { stripe_event_id: event.id, created_at };
  switch (event.type) {
    case "checkout.session.completed": {
      const s = event.data.object as CheckoutSessionView;
      if (s.payment_status !== "paid") return { skip: "not_paid" };
      if (s.mode !== "payment" && s.mode !== "subscription") return { skip: "unsupported_mode" };
      const amount = cents(s.amount_total);
      if (!amount || amount <= 0 || !isCurrency(s.currency)) return { skip: "no_amount" };
      return { entry: { ...base, kind: s.mode === "payment" ? "once" : "monthly", amount_cents: amount, currency: s.currency.toLowerCase() } };
    }
    case "invoice.paid": {
      const inv = event.data.object as InvoiceView;
      if (inv.billing_reason === "subscription_create") return { skip: "first_invoice_recorded_by_checkout" };
      if (!inv.billing_reason?.startsWith("subscription")) return { skip: "not_a_subscription" };
      const amount = cents(inv.amount_paid);
      if (!amount || amount <= 0 || !isCurrency(inv.currency)) return { skip: "no_amount" };
      return { entry: { ...base, kind: "monthly", amount_cents: amount, currency: inv.currency.toLowerCase() } };
    }
    case "refund.created":
    case "refund.updated": {
      const r = event.data.object as RefundView;
      const prevStatus = (event.data.previous_attributes as { status?: unknown } | undefined)?.status;
      const amount = cents(r.amount);
      if (!amount || amount <= 0 || !isCurrency(r.currency)) return { skip: "no_amount" };
      const currency = r.currency.toLowerCase();
      // A Refund doesn't say whether its charge came from a subscription; the meter doesn't need it.
      if (event.type === "refund.created") {
        return r.status === "succeeded" ? { entry: { ...base, kind: "once", amount_cents: -amount, currency } } : { skip: "refund_not_succeeded" };
      }
      if (prevStatus === undefined) return { skip: "refund_status_unchanged" };
      if (r.status === "succeeded" && prevStatus !== "succeeded") return { entry: { ...base, kind: "once", amount_cents: -amount, currency } };
      if (prevStatus === "succeeded" && (r.status === "failed" || r.status === "canceled")) return { entry: { ...base, kind: "once", amount_cents: amount, currency } };
      return { skip: "refund_not_succeeded" };
    }
    default:
      return { skip: "unhandled_event" };
  }
}

/** Verifies the signature against the raw body (Stripe's default 5-minute tolerance). Throws if invalid. */
export function verifyStripeEvent(rawBody: Buffer, signature: string | null, secret: string): Stripe.Event {
  if (!signature) throw new Error("missing Stripe-Signature header");
  return Stripe.webhooks.constructEvent(rawBody, signature, secret);
}

/** Records a ledger entry once. A replayed event id is a no-op (returns false). */
export async function recordLedgerEntry(entry: LedgerEntry): Promise<boolean> {
  if (entry.currency !== "usd") {
    console.warn(`support: donation ${entry.stripe_event_id} is in ${entry.currency.toUpperCase()}; stored, but left out of the meter (USD only)`);
  }
  const { data, error } = await adminClient()
    .from("support_ledger")
    .upsert(
      {
        stripe_event_id: entry.stripe_event_id,
        kind: entry.kind,
        amount_cents: entry.amount_cents,
        currency: entry.currency,
        created_at: entry.created_at,
      },
      { onConflict: "stripe_event_id", ignoreDuplicates: true },
    )
    .select("id");
  if (error) throw new Error(`support_ledger: ${error.message}`);
  return (data ?? []).length > 0;
}
