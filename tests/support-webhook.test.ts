import { randomBytes, randomUUID } from "node:crypto";
import Stripe from "stripe";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, supabaseAvailable } from "./helpers";
import { ledgerEntryFor } from "@/lib/services/supportLedger";

// POST /api/stripe/webhook: signature verification on the raw body, idempotent ledger rows,
// refunds as negative rows, and nothing personal stored. Events are signed locally with Stripe's
// own test-header helper; nothing talks to Stripe.

const SECRET = `whsec_${randomBytes(24).toString("base64url")}`;
const NOW = () => Math.floor(Date.now() / 1000);
const evtId = () => `evt_test${randomUUID().replace(/-/g, "")}`;

/** Personal data a real event carries. None of it may reach the ledger. */
const PERSONAL = {
  email: `donor-${randomUUID().slice(0, 8)}@mailbox.test`,
  name: "Ada Donor",
  customer: `cus_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
  line1: "1 Private Lane",
};

function checkoutEvent(over: { id?: string; mode?: string; payment_status?: string; amount_total?: number; currency?: string } = {}) {
  return {
    id: over.id ?? evtId(),
    object: "event",
    type: "checkout.session.completed",
    created: NOW(),
    data: {
      object: {
        id: `cs_test_${randomUUID().slice(0, 8)}`,
        object: "checkout.session",
        mode: over.mode ?? "payment",
        payment_status: over.payment_status ?? "paid",
        amount_total: over.amount_total ?? 1400,
        currency: over.currency ?? "usd",
        customer: PERSONAL.customer,
        customer_details: { email: PERSONAL.email, name: PERSONAL.name, address: { line1: PERSONAL.line1, country: "US" } },
      },
    },
  };
}
function invoiceEvent(billing_reason: string, amount_paid = 1000) {
  return {
    id: evtId(),
    object: "event",
    type: "invoice.paid",
    created: NOW(),
    data: { object: { object: "invoice", billing_reason, amount_paid, currency: "usd", customer: PERSONAL.customer, customer_email: PERSONAL.email, customer_name: PERSONAL.name } },
  };
}
/** A Stripe Refund event. Each Refund object carries its own amount (no running total). */
const refundId = () => `re_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
function refundEvent(type: "refund.created" | "refund.updated", amount: number, status: string, previousStatus?: string, id = refundId()) {
  return {
    id: evtId(),
    object: "event",
    type,
    created: NOW(),
    data: {
      object: { id, object: "refund", amount, currency: "usd", status, charge: "ch_test", metadata: { email: PERSONAL.email } },
      ...(previousStatus === undefined ? {} : { previous_attributes: { status: previousStatus } }),
    },
  };
}
/** The old event: ignored now, because the Refund events above already count each refund. */
function chargeRefundedEvent(amount_refunded: number) {
  return {
    id: evtId(),
    object: "event",
    type: "charge.refunded",
    created: NOW(),
    data: { object: { object: "charge", amount: 2500, amount_refunded, currency: "usd", billing_details: { email: PERSONAL.email, name: PERSONAL.name }, customer: PERSONAL.customer } },
  };
}

describe("ledgerEntryFor (pure)", () => {
  it("one-off and subscription checkouts, renewals, first invoices, refunds and everything else", () => {
    expect(ledgerEntryFor(checkoutEvent({ id: "evt_a" }))).toMatchObject({ entry: { stripe_event_id: "evt_a", kind: "once", amount_cents: 1400, currency: "usd" } });
    expect(ledgerEntryFor(checkoutEvent({ mode: "subscription", amount_total: 500 }))).toMatchObject({ entry: { kind: "monthly", amount_cents: 500 } });
    expect(ledgerEntryFor(checkoutEvent({ payment_status: "unpaid" }))).toEqual({ skip: "not_paid" });
    expect(ledgerEntryFor(checkoutEvent({ mode: "setup" }))).toEqual({ skip: "unsupported_mode" });
    expect(ledgerEntryFor(invoiceEvent("subscription_create"))).toEqual({ skip: "first_invoice_recorded_by_checkout" });
    expect(ledgerEntryFor(invoiceEvent("subscription_cycle", 2500))).toMatchObject({ entry: { kind: "monthly", amount_cents: 2500 } });
    expect(ledgerEntryFor(invoiceEvent("manual"))).toEqual({ skip: "not_a_subscription" });
    // Refunds: one negative row per Refund object, for its own amount, once it has succeeded.
    expect(ledgerEntryFor(refundEvent("refund.created", 2500, "succeeded"))).toMatchObject({ entry: { kind: "once", amount_cents: -2500, currency: "usd" } });
    expect(ledgerEntryFor(refundEvent("refund.created", 2500, "pending"))).toEqual({ skip: "refund_not_succeeded" });
    expect(ledgerEntryFor(refundEvent("refund.updated", 2500, "succeeded", "pending"))).toMatchObject({ entry: { amount_cents: -2500 } });
    // An update that doesn't change the status (metadata, say) never counts the refund again.
    expect(ledgerEntryFor(refundEvent("refund.updated", 2500, "succeeded"))).toEqual({ skip: "refund_status_unchanged" });
    expect(ledgerEntryFor(refundEvent("refund.updated", 2500, "failed", "pending"))).toEqual({ skip: "refund_not_succeeded" });
    // A succeeded refund that later fails or is canceled is reversed with a positive row.
    expect(ledgerEntryFor(refundEvent("refund.updated", 2500, "failed", "succeeded"))).toMatchObject({ entry: { amount_cents: 2500 } });
    expect(ledgerEntryFor(refundEvent("refund.updated", 2500, "canceled", "succeeded"))).toMatchObject({ entry: { amount_cents: 2500 } });
    // Refund rows carry the refund id (the database counts each refund once by it); no id, no row.
    expect(ledgerEntryFor(refundEvent("refund.created", 2500, "succeeded", undefined, "re_abc123"))).toMatchObject({ entry: { stripe_refund_id: "re_abc123" } });
    expect(ledgerEntryFor(refundEvent("refund.created", 2500, "succeeded", undefined, ""))).toEqual({ skip: "no_refund_id" });
    // charge.refunded carries a running total that double-counts partial refunds: ignored.
    expect(ledgerEntryFor(chargeRefundedEvent(1500))).toEqual({ skip: "unhandled_event" });
    expect(ledgerEntryFor({ id: "evt_x", type: "customer.created", created: NOW(), data: { object: {} } })).toEqual({ skip: "unhandled_event" });
  });

  it("the entry carries only the event id, kind, amount, currency and time", () => {
    const d = ledgerEntryFor(checkoutEvent());
    expect("entry" in d && Object.keys(d.entry).sort()).toEqual(["amount_cents", "created_at", "currency", "kind", "stripe_event_id"]);
    expect(JSON.stringify(d)).not.toMatch(new RegExp([PERSONAL.email, PERSONAL.name, PERSONAL.customer, PERSONAL.line1].join("|")));
    const r = ledgerEntryFor(refundEvent("refund.created", 500, "succeeded"));
    expect("entry" in r && Object.keys(r.entry).sort()).toEqual(["amount_cents", "created_at", "currency", "kind", "stripe_event_id", "stripe_refund_id"]);
    expect(JSON.stringify(r)).not.toContain(PERSONAL.email);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("POST /api/stripe/webhook (integration, needs local Supabase)", async () => {
  const route = await import("@/app/api/stripe/webhook/route");
  const db = admin();
  const ids: string[] = [];
  const saved = process.env.STRIPE_WEBHOOK_SECRET;

  beforeEach(() => {
    process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = saved;
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    await pg.query("delete from public.support_ledger where stripe_event_id = any($1)", [ids]);
    await pg.end();
  });

  function send(event: { id: string }, opts: { secret?: string; timestamp?: number; header?: string | null; tamper?: boolean } = {}) {
    ids.push(event.id);
    const payload = JSON.stringify(event);
    const header =
      opts.header === undefined
        ? Stripe.webhooks.generateTestHeaderString({ payload, secret: opts.secret ?? SECRET, timestamp: opts.timestamp ?? NOW() })
        : opts.header;
    const body = opts.tamper ? payload.replace('"amount_total":1400', '"amount_total":999999') : payload;
    return route.POST(
      new Request("http://localhost:3000/api/stripe/webhook", {
        method: "POST",
        headers: { "content-type": "application/json", ...(header === null ? {} : { "stripe-signature": header }) },
        body,
      }),
    );
  }
  const rows = async (eventId: string) => (await db.from("support_ledger").select("*").eq("stripe_event_id", eventId)).data ?? [];

  it("503 while STRIPE_WEBHOOK_SECRET is unset; nothing is recorded", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    const e = checkoutEvent();
    expect((await send(e)).status).toBe(503);
    expect(await rows(e.id)).toEqual([]);
  });

  it("400 for an unsigned event, a wrong secret, a tampered body or a stale timestamp; nothing is recorded", async () => {
    const cases = [
      ["unsigned", checkoutEvent(), { header: null }],
      ["garbage header", checkoutEvent(), { header: "t=1,v1=deadbeef" }],
      ["wrong secret", checkoutEvent(), { secret: `whsec_${randomBytes(24).toString("base64url")}` }],
      ["tampered body", checkoutEvent(), { tamper: true }],
      ["outside the 5-minute tolerance", checkoutEvent(), { timestamp: NOW() - 301 }],
    ] as const;
    for (const [name, e, opts] of cases) {
      const res = await send(e, opts);
      expect(res.status, name).toBe(400);
      expect((await res.json()).error.code, name).toBe("invalid_signature");
      expect(await rows(e.id), name).toEqual([]);
    }
  });

  it("a valid one-off gift inserts exactly one row with only the allowed columns, and a replay is a no-op", async () => {
    const e = checkoutEvent({ amount_total: 1400 });
    const res = await send(e);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ received: true, recorded: true });
    const [row, ...more] = await rows(e.id);
    expect(more).toEqual([]);
    // Every column of the table, and nothing personal in any of them.
    expect(Object.keys(row!).sort()).toEqual(["amount_cents", "created_at", "currency", "id", "kind", "stripe_event_id", "stripe_refund_id"]);
    expect(row).toMatchObject({ stripe_event_id: e.id, kind: "once", amount_cents: 1400, currency: "usd", stripe_refund_id: null });
    expect(Math.abs(Date.parse(row!.created_at as string) - e.created * 1000)).toBeLessThan(1000);
    expect(JSON.stringify(row)).not.toMatch(new RegExp([PERSONAL.email, PERSONAL.name, PERSONAL.customer, PERSONAL.line1].join("|")));

    // Stripe redelivers the same event: still one row.
    const replay = await send(e);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ received: true, recorded: false, reason: "duplicate_event" });
    expect(await rows(e.id)).toHaveLength(1);
  });

  it("subscriptions: the checkout records month one, the first invoice is skipped, renewals are recorded", async () => {
    const checkout = checkoutEvent({ mode: "subscription", amount_total: 1000 });
    const first = invoiceEvent("subscription_create", 1000);
    const renewal = invoiceEvent("subscription_cycle", 1000);
    expect((await send(checkout)).status).toBe(200);
    expect(await (await send(first)).json()).toEqual({ received: true, recorded: false, reason: "first_invoice_recorded_by_checkout" });
    expect((await send(renewal)).status).toBe(200);
    expect((await rows(checkout.id))[0]).toMatchObject({ kind: "monthly", amount_cents: 1000 });
    expect(await rows(first.id)).toEqual([]);
    expect((await rows(renewal.id))[0]).toMatchObject({ kind: "monthly", amount_cents: 1000 });
  });

  it("refunds: each partial refund subtracts exactly its own amount, once, and a replay or charge.refunded adds nothing", async () => {
    // A $25 gift refunded in two parts: $10, then $15. The ledger nets to -$25, never more.
    const first = refundEvent("refund.created", 1000, "succeeded");
    const second = refundEvent("refund.created", 1500, "succeeded");
    // The same refunds as Stripe's charge.refunded would also report them (running totals).
    const oldFirst = chargeRefundedEvent(1000);
    const oldSecond = chargeRefundedEvent(2500);
    for (const e of [first, oldFirst, second, oldSecond]) expect((await send(e)).status).toBe(200);
    expect((await send(second)).status).toBe(200); // Stripe redelivers: still one row
    expect((await rows(first.id))[0]).toMatchObject({ amount_cents: -1000, currency: "usd" });
    expect(await rows(second.id)).toHaveLength(1);
    expect((await rows(second.id))[0]).toMatchObject({ amount_cents: -1500 });
    expect(await rows(oldFirst.id)).toEqual([]);
    expect(await rows(oldSecond.id)).toEqual([]);
  });

  it("refunds count once per refund id, not per event: two events that both report it succeeded give one row", async () => {
    const id = refundId();
    const rowsFor = async () => (await db.from("support_ledger").select("stripe_event_id, amount_cents").eq("stripe_refund_id", id).order("id")).data ?? [];
    const first = refundEvent("refund.updated", 900, "succeeded", "pending", id);
    const again = refundEvent("refund.updated", 900, "succeeded", "pending", id); // a second event, same refund
    const created = refundEvent("refund.created", 900, "succeeded", undefined, id); // and a created event claiming it too
    expect(await (await send(first)).json()).toEqual({ received: true, recorded: true });
    expect(await (await send(again)).json()).toEqual({ received: true, recorded: false, reason: "duplicate_refund" });
    expect(await (await send(created)).json()).toEqual({ received: true, recorded: false, reason: "duplicate_refund" });
    expect(await rowsFor()).toEqual([{ stripe_event_id: first.id, amount_cents: -900 }]);

    // The add-back is once per refund id too.
    const failed = refundEvent("refund.updated", 900, "failed", "succeeded", id);
    const canceled = refundEvent("refund.updated", 900, "canceled", "succeeded", id);
    expect(await (await send(failed)).json()).toEqual({ received: true, recorded: true });
    expect(await (await send(canceled)).json()).toEqual({ received: true, recorded: false, reason: "duplicate_refund" });
    expect((await rowsFor()).map((r) => r.amount_cents)).toEqual([-900, 900]);
    // A replay of the same event is still reported as a replayed event.
    expect(await (await send(first)).json()).toEqual({ received: true, recorded: false, reason: "duplicate_event" });
  });

  it("refunds: a pending refund counts when it succeeds, and a reversal adds it back", async () => {
    const id = refundId();
    const created = refundEvent("refund.created", 700, "pending", undefined, id);
    const succeeded = refundEvent("refund.updated", 700, "succeeded", "pending", id);
    const touched = refundEvent("refund.updated", 700, "succeeded", undefined, id); // metadata-only update
    const failed = refundEvent("refund.updated", 700, "failed", "succeeded", id);
    expect(await (await send(created)).json()).toMatchObject({ recorded: false, reason: "refund_not_succeeded" });
    expect(await (await send(succeeded)).json()).toEqual({ received: true, recorded: true });
    expect(await (await send(touched)).json()).toMatchObject({ recorded: false, reason: "refund_status_unchanged" });
    expect(await (await send(failed)).json()).toEqual({ received: true, recorded: true });
    expect(await rows(created.id)).toEqual([]);
    expect((await rows(succeeded.id))[0]).toMatchObject({ amount_cents: -700 });
    expect(await rows(touched.id)).toEqual([]);
    expect((await rows(failed.id))[0]).toMatchObject({ amount_cents: 700 });
  });

  it("non-USD gifts are stored with a warning; unpaid checkouts and other events are acknowledged and ignored", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const eur = checkoutEvent({ currency: "eur", amount_total: 2000 });
    expect((await send(eur)).status).toBe(200);
    expect((await rows(eur.id))[0]).toMatchObject({ currency: "eur", amount_cents: 2000 });
    expect(warn.mock.calls.flat().join(" ")).toMatch(/EUR.*left out of the meter/);
    expect(warn.mock.calls.flat().join(" ")).not.toContain(PERSONAL.email);

    const unpaid = checkoutEvent({ payment_status: "unpaid" });
    expect(await (await send(unpaid)).json()).toMatchObject({ recorded: false, reason: "not_paid" });
    expect(await rows(unpaid.id)).toEqual([]);
    const other = { id: evtId(), object: "event", type: "customer.created", created: NOW(), data: { object: { email: PERSONAL.email } } };
    expect((await send(other)).status).toBe(200);
    expect(await rows(other.id)).toEqual([]);
  });
});
