import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/env";
import { apiError } from "@/lib/http";
import { ledgerEntryFor, recordLedgerEntry, verifyStripeEvent } from "@/lib/services/supportLedger";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// POST /api/stripe/webhook: donations from Stripe Payment Links (see docs/deploy.md).
// - STRIPE_WEBHOOK_SECRET unset: 503 (the /support meter says donations aren't connected yet).
// - The Stripe-Signature header is verified against the exact raw body with the official library
//   (constructEvent, Stripe's default 5-minute tolerance). Unsigned, forged or stale: 400.
// - Verified events we don't record still get 200, so Stripe stops retrying them. A database
//   error answers 500 and Stripe retries; a replayed event id is a no-op, and so is a second event
//   for a refund already recorded (one row per refund id and direction).
// Nothing from the payload is logged except event ids and currencies.
export async function POST(req: Request) {
  const secret = serverEnv.support.stripeWebhookSecret;
  if (!secret) return apiError(503, "not_configured", "Donations are not connected yet.");

  const raw = Buffer.from(await req.arrayBuffer());
  let event;
  try {
    event = verifyStripeEvent(raw, req.headers.get("stripe-signature"), secret);
  } catch {
    return apiError(400, "invalid_signature", "Invalid or missing Stripe signature.");
  }

  const decision = ledgerEntryFor(event);
  if ("skip" in decision) return NextResponse.json({ received: true, recorded: false, reason: decision.skip });
  try {
    const result = await recordLedgerEntry(decision.entry);
    return NextResponse.json(result === "inserted" ? { received: true, recorded: true } : { received: true, recorded: false, reason: result });
  } catch (err) {
    console.error(`stripe webhook: could not record ${event.id}: ${err instanceof Error ? err.message : "error"}`);
    return apiError(500, "internal_error", "Could not record the event.");
  }
}
