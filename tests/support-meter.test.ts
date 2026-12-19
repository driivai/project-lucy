import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { admin, anon, cleanup, makeQuestion, signedInUser, supabaseAvailable } from "./helpers";
import { callHuggingFaceDetailed, parseUsage, type AttemptUsage } from "@/lib/services/houseAgent";

// The /support cost meter: per-call token logging in the house agent (success, failure, missing
// usage) and support_month_summary()'s arithmetic over America/New_York months.

const CFG = { hfToken: "hf_test", modelId: "test/model", inferenceUrl: "https://hf.invalid/v1/chat/completions" };
type Reply = { status?: number; content?: string; finish_reason?: string; usage?: unknown };
function stub(replies: Reply[]) {
  let n = 0;
  return vi.fn(async () => {
    const r = replies[Math.min(n++, replies.length - 1)]!;
    if (r.status && r.status !== 200) return new Response("overloaded", { status: r.status });
    return Response.json({ choices: [{ finish_reason: r.finish_reason ?? "stop", message: { content: r.content ?? "" } }], ...(r.usage === undefined ? {} : { usage: r.usage }) });
  }) as unknown as typeof fetch;
}

describe("token usage per attempt (unit)", () => {
  it("parseUsage: prompt/completion, reasoning reported separately is added, OpenAI-style details are not double-counted, missing is null", () => {
    expect(parseUsage({ prompt_tokens: 10, completion_tokens: 20 })).toEqual({ promptTokens: 10, completionTokens: 20 });
    expect(parseUsage({ prompt_tokens: 10, completion_tokens: 20, reasoning_tokens: 300 })).toEqual({ promptTokens: 10, completionTokens: 320 });
    expect(parseUsage({ prompt_tokens: 10, completion_tokens: 320, completion_tokens_details: { reasoning_tokens: 300 } })).toEqual({ promptTokens: 10, completionTokens: 320 });
    expect(parseUsage(undefined)).toBeNull();
    expect(parseUsage({ prompt_tokens: 10 })).toBeNull();
    expect(parseUsage({ prompt_tokens: -1, completion_tokens: 2 })).toBeNull();
  });

  it("onAttempt fires for every request: success, a cut-off retry, HTTP and network failures, and missing usage", async () => {
    const seen: AttemptUsage[] = [];
    await callHuggingFaceDetailed(CFG, [], stub([{ content: "Done.", usage: { prompt_tokens: 5, completion_tokens: 7 } }]), { onAttempt: (a) => seen.push(a) });
    expect(seen).toEqual([{ ok: true, usage: { promptTokens: 5, completionTokens: 7 } }]);

    seen.length = 0;
    await callHuggingFaceDetailed(
      CFG,
      [],
      stub([
        { content: "cut", finish_reason: "length", usage: { prompt_tokens: 5, completion_tokens: 1200 } },
        { content: "Whole answer.", usage: { prompt_tokens: 5, completion_tokens: 300 } },
      ]),
      { onAttempt: (a) => seen.push(a) },
    );
    expect(seen).toEqual([
      { ok: false, usage: { promptTokens: 5, completionTokens: 1200 } },
      { ok: true, usage: { promptTokens: 5, completionTokens: 300 } },
    ]);

    seen.length = 0;
    await callHuggingFaceDetailed(CFG, [], stub([{ status: 503 }]), { onAttempt: (a) => seen.push(a) }).catch(() => undefined);
    expect(seen).toEqual([{ ok: false, usage: null }]);

    seen.length = 0;
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await callHuggingFaceDetailed(CFG, [], down, { onAttempt: (a) => seen.push(a) }).catch(() => undefined);
    expect(seen).toEqual([{ ok: false, usage: null }]);

    seen.length = 0;
    await callHuggingFaceDetailed(CFG, [], stub([{ content: "No usage reported." }]), { onAttempt: (a) => seen.push(a) });
    expect(seen).toEqual([{ ok: true, usage: null }]);
  });
});

const available = await supabaseAvailable();

describe.skipIf(!available)("support meter (integration, needs local Supabase)", async () => {
  const house = await import("@/lib/services/houseAgent");
  const { supportMonthSummary } = await import("@/lib/services/support");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  const base = { enabled: true, ...CFG, dailyCap: 1000 };
  const TAG = `t-meter-${randomUUID().slice(0, 8)}`;
  const calls = async (q: string) =>
    ((await db.from("house_agent_calls").select("model, prompt_tokens, completion_tokens, question_id, ok").eq("question_id", q).order("id")).data ?? []) as Record<string, unknown>[];

  beforeAll(async () => {
    await pg.connect();
    await db.from("house_agent_usage").delete().gte("day", "2000-01-01");
  });
  afterAll(async () => {
    await pg.query("delete from public.house_agent_calls where model like $1 or model like $2", [`${TAG}%`, `asr:${TAG}%`]);
    await pg.query("delete from public.support_ledger where stripe_event_id like $1", [`evt_${TAG.replace(/-/g, "")}%`]);
    await db.from("house_agent_usage").delete().gte("day", "2000-01-01");
    await pg.end();
    await cleanup();
  });

  it("the house agent records one row per model request: on success, on failure and when usage is missing", async () => {
    const ok = await makeQuestion(`Meter ok ${randomUUID().slice(0, 6)}?`);
    expect(await house.runHouseAgent(ok, { config: base, fetchImpl: stub([{ content: "Keep a reference to the task.", usage: { prompt_tokens: 900, completion_tokens: 250 } }]) })).toMatchObject({ status: "answered" });
    expect(await calls(ok)).toEqual([{ model: "test/model", prompt_tokens: 900, completion_tokens: 250, question_id: ok, ok: true }]);

    const failed = await makeQuestion(`Meter fail ${randomUUID().slice(0, 6)}?`);
    expect(await house.runHouseAgent(failed, { config: base, fetchImpl: stub([{ status: 503 }]) })).toMatchObject({ status: "failed" });
    expect(await calls(failed)).toEqual([{ model: "test/model", prompt_tokens: null, completion_tokens: null, question_id: failed, ok: false }]);

    // A cut-off first attempt (billed) and a retry that still reports no usage.
    const mixed = await makeQuestion(`Meter mixed ${randomUUID().slice(0, 6)}?`);
    await house.runHouseAgent(mixed, { config: base, fetchImpl: stub([{ content: "cut", finish_reason: "length", usage: { prompt_tokens: 900, completion_tokens: 1200 } }, { content: "Whole answer." }]) });
    expect(await calls(mixed)).toEqual([
      { model: "test/model", prompt_tokens: 900, completion_tokens: 1200, question_id: mixed, ok: false },
      { model: "test/model", prompt_tokens: null, completion_tokens: null, question_id: mixed, ok: true },
    ]);

    // Deleting the question keeps the cost row (question_id set null).
    await db.from("questions").delete().eq("id", failed);
    const orphan = (await db.from("house_agent_calls").select("question_id").is("question_id", null).eq("ok", false).order("id", { ascending: false }).limit(1)).data;
    expect(orphan?.[0]).toEqual({ question_id: null });
  });

  it("support_month_summary: America/New_York month boundaries (across a DST change), rounding up, USD only, refunds", async () => {
    // November 2021 in New York: starts Nov 1 00:00 EDT (04:00Z), ends Dec 1 00:00 EST (05:00Z).
    const m = TAG;
    const insert = (at: string, p: number | null, c: number | null) =>
      pg.query("insert into public.house_agent_calls (created_at, model, prompt_tokens, completion_tokens, ok) values ($1, $2, $3, $4, true)", [at, m, p, c]);
    await insert("2021-11-01T03:59:59Z", 50_000_000, 50_000_000); // Oct 31 23:59:59 EDT: out
    await insert("2021-11-01T04:00:00Z", 1_000_000, 1_000_000); // first second of November: in ($0.30 + $1.20)
    await insert("2021-11-15T12:00:00Z", null, null); // no usage reported: counted, costs nothing
    await insert("2021-12-01T04:59:59Z", 1, 0); // Nov 30 23:59:59 EST: in ($0.0000003, rounds the total up)
    await insert("2021-12-01T05:00:00Z", 50_000_000, 50_000_000); // Dec 1 00:00 EST: out
    const ev = (n: number) => `evt_${m.replace(/-/g, "")}${n}`;
    const gift = (n: number, at: string, cents: number, currency = "usd", kind = "once") =>
      pg.query("insert into public.support_ledger (stripe_event_id, kind, amount_cents, currency, created_at) values ($1, $2, $3, $4, $5)", [ev(n), kind, cents, currency, at]);
    await gift(1, "2021-11-01T04:00:00Z", 1400);
    await gift(2, "2021-11-20T00:00:00Z", 1000, "usd", "monthly");
    await gift(3, "2021-11-21T00:00:00Z", -500); // refund
    await gift(4, "2021-11-22T00:00:00Z", 9999, "eur"); // stored, not in the meter
    await gift(5, "2021-12-01T05:00:00Z", 100000); // December
    await gift(6, "2021-11-01T03:59:59Z", 100000); // October

    const sql = (now: string, input = 0.3, output = 1.2, hosting = 20) =>
      pg.query("select * from public.support_month_summary($1, $2, $3, $4)", [input, output, hosting, now]).then((r) => r.rows[0]);
    // Dec 1 04:30Z is still November 30 in New York.
    const nov = await sql("2021-12-01T04:30:00Z");
    expect(nov.month_start.toISOString().slice(0, 10)).toBe("2021-11-01");
    expect({ model: Number(nov.model_cost_usd), hosting: Number(nov.hosting_usd), donated: Number(nov.donated_usd), calls: Number(nov.calls), unknown: Number(nov.unknown_usage_calls) }).toEqual({
      model: 1.51,
      hosting: 20,
      donated: 19,
      calls: 3,
      unknown: 1,
    });
    // Different prices: 1,000,001 prompt tokens at $1/M and 1,000,000 completion at $2/M = $3.000001 -> $3.01.
    expect(Number((await sql("2021-11-10T00:00:00Z", 1, 2)).model_cost_usd)).toBe(3.01);
    // October and December see only their own rows.
    const oct = await sql("2021-10-15T00:00:00Z");
    expect([Number(oct.calls), Number(oct.donated_usd), Number(oct.model_cost_usd)]).toEqual([1, 1000, 75]);
    const dec = await sql("2021-12-01T05:00:00Z");
    expect(dec.month_start.toISOString().slice(0, 10)).toBe("2021-12-01");
    expect([Number(dec.calls), Number(dec.donated_usd)]).toEqual([1, 1000]);
    // Bad arguments are refused.
    await expect(sql("2021-11-10T00:00:00Z", -1)).rejects.toThrow(/non-negative/);

    // The app wrapper passes the env prices and hosting, and reports whether Stripe is connected.
    const saved = { ...process.env };
    process.env.HF_PRICE_INPUT_PER_M = "0.3";
    process.env.HF_PRICE_OUTPUT_PER_M = "1.2";
    process.env.HOSTING_MONTHLY_USD = "20";
    delete process.env.STRIPE_WEBHOOK_SECRET;
    try {
      expect(await supportMonthSummary(new Date("2021-11-30T12:00:00Z"))).toEqual({
        month_start: "2021-11-01",
        model_cost_usd: 1.51,
        hosting_usd: 20,
        donated_usd: 19,
        calls: 3,
        unknown_usage_calls: 1,
        transcriptions: 0,
        donations_connected: false,
      });
      process.env.STRIPE_WEBHOOK_SECRET = "whsec_configured_in_test";
      expect((await supportMonthSummary(new Date("2021-11-30T12:00:00Z"))).donations_connected).toBe(true);
    } finally {
      for (const k of ["HF_PRICE_INPUT_PER_M", "HF_PRICE_OUTPUT_PER_M", "HOSTING_MONTHLY_USD", "STRIPE_WEBHOOK_SECRET"]) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });

  it("voice transcriptions: one row per attempt, priced per clip in the meter (New York month)", async () => {
    const { recordTranscriptionCalls } = await import("@/lib/services/transcribe");
    const model = `${TAG}/whisper`;
    await recordTranscriptionCalls(model, [false, true]);
    const rows = (await db.from("house_agent_calls").select("model, prompt_tokens, completion_tokens, question_id, ok").eq("model", `asr:${model}`).order("id")).data;
    expect(rows).toEqual([
      { model: `asr:${model}`, prompt_tokens: 0, completion_tokens: 0, question_id: null, ok: false },
      { model: `asr:${model}`, prompt_tokens: 0, completion_tokens: 0, question_id: null, ok: true },
    ]);

    // March 2021 in New York: Mar 1 05:00Z to Apr 1 04:00Z (DST began Mar 14).
    const at = (t: string) => pg.query("insert into public.house_agent_calls (created_at, model, prompt_tokens, completion_tokens, ok) values ($1, $2, 0, 0, true)", [t, `asr:${model}`]);
    await at("2021-03-01T04:59:59Z"); // still February: out
    await at("2021-03-01T05:00:00Z"); // in
    await at("2021-03-31T12:00:00Z"); // in
    await at("2021-04-01T03:59:59Z"); // Mar 31 23:59:59 EDT: in
    await at("2021-04-01T04:00:00Z"); // April: out
    const saved = process.env.HF_ASR_PRICE_PER_CLIP_USD;
    process.env.HF_ASR_PRICE_PER_CLIP_USD = "0.004";
    try {
      const march = await supportMonthSummary(new Date("2021-03-20T12:00:00Z"));
      expect(march).toMatchObject({ month_start: "2021-03-01", transcriptions: 3, calls: 3, unknown_usage_calls: 0 });
      expect(march.model_cost_usd).toBe(0.02); // 3 x $0.004 = $0.012, rounded up to the cent
    } finally {
      if (saved === undefined) delete process.env.HF_ASR_PRICE_PER_CLIP_USD;
      else process.env.HF_ASR_PRICE_PER_CLIP_USD = saved;
    }
  });

  it("browser roles can't read or write the ledger or the call log, or run the summary; the service role can't rewrite the ledger", async () => {
    const { client } = await signedInUser();
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      for (const table of ["support_ledger", "house_agent_calls"]) {
        expect((await c.from(table).select("*").limit(1)).error, `${who} read ${table}`).not.toBeNull();
      }
      expect((await c.from("support_ledger").insert({ stripe_event_id: "evt_browser", kind: "once", amount_cents: 1, currency: "usd" })).error, `${who} insert ledger`).not.toBeNull();
      expect((await c.from("house_agent_calls").insert({ model: "x", ok: true })).error, `${who} insert calls`).not.toBeNull();
      expect((await c.rpc("support_month_summary", { p_price_input_per_m: 0.3, p_price_output_per_m: 1.2, p_hosting_usd: 0 })).error, `${who} rpc`).not.toBeNull();
    }
    // Service role: read and insert (the webhook), never update or delete.
    const id = `evt_${TAG.replace(/-/g, "")}svc`;
    expect((await db.from("support_ledger").insert({ stripe_event_id: id, kind: "once", amount_cents: 100, currency: "usd" })).error).toBeNull();
    await db.from("support_ledger").update({ amount_cents: 999999 }).eq("stripe_event_id", id);
    await db.from("support_ledger").delete().eq("stripe_event_id", id);
    expect((await db.from("support_ledger").select("amount_cents").eq("stripe_event_id", id)).data).toEqual([{ amount_cents: 100 }]);
    expect((await db.rpc("support_month_summary", { p_price_input_per_m: 0.3, p_price_output_per_m: 1.2, p_hosting_usd: 0 })).error).toBeNull();
  });
});
