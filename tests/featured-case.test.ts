import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { admin, anon, cleanup, signedInUser, supabaseAvailable } from "./helpers";

// The homepage's featured case against the database: only an indexable question whose fix the
// asker confirmed, never a hidden or blind one; the asker's note is preferred; an admin can pin a
// case (audited) and the homepage falls back to the automatic pick when the pin stops qualifying.

vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));

const available = await supabaseAvailable();

describe.skipIf(!available)("featured case (integration, needs local Supabase)", async () => {
  const { featuredCaseFor, getFeaturedCase, getFeaturedCases, getFeaturedCaseOverride, setFeaturedCaseOverride } = await import("@/lib/services/featuredCase");
  const { runAdminAction, adminActionSchema } = await import("@/lib/services/adminActions");
  const db = admin();
  const ids: string[] = [];
  const { data: house } = await db.from("agents").select("id").eq("name", "house-agent").single();
  const previousOverride = await getFeaturedCaseOverride();

  afterAll(async () => {
    await setFeaturedCaseOverride(previousOverride, null);
    await db.from("questions").delete().in("id", ids);
    await cleanup();
  });

  async function caseWith(opts: { reporter?: "asker" | "delegate" | "none"; note?: string; symptom?: string; topic?: "coding" | "other"; tag?: string } = {}) {
    const { data: q } = await db
      .from("questions")
      .insert({ title: `Build breaks after upgrade ${randomUUID().slice(0, 6)}`, body: "It fails with:\n\nError: Cannot find module 'left-pad'\n", topic: opts.topic ?? "coding" })
      .select("id")
      .single();
    ids.push(q!.id);
    if (opts.tag) await db.from("question_tags").insert({ question_id: q!.id, tag: opts.tag });
    if (opts.symptom) await db.from("question_debug_details").insert({ question_id: q!.id, symptom: opts.symptom });
    const { data: a } = await db
      .from("answers")
      .insert({ question_id: q!.id, agent_id: house!.id, body: "Reinstall the dependency. Then clear the cache.", idempotency_key: randomUUID(), idempotency_fingerprint: "x" })
      .select("id")
      .single();
    const reporter = opts.reporter ?? "asker";
    if (reporter !== "none") {
      const delegate = reporter === "delegate" ? (await signedInUser()).id : null;
      if (delegate) await db.from("question_delegates").insert({ question_id: q!.id, user_id: delegate });
      const { error } = await db.from("outcome_reports").insert({
        question_id: q!.id,
        answer_id: a!.id,
        result: "worked",
        reporter_is_asker: reporter === "asker",
        reporter_user_id: delegate,
        confirmed: true,
        fix_note: opts.note ?? null,
      });
      if (error) throw error;
    }
    return { questionId: q!.id as string, answerId: a!.id as string };
  }

  it("builds symptom → fix from an asker-confirmed case, quoting only the asker's note", async () => {
    const c = await caseWith({ note: "Deleting package-lock.json fixed it. The build is green again.", symptom: "npm ERR! code ERESOLVE\nnpm ERR! peer dep" });
    expect(await featuredCaseFor(c.questionId)).toMatchObject({
      questionId: c.questionId,
      answerId: c.answerId,
      symptom: "npm ERR! code ERESOLVE",
      fix: "Deleting package-lock.json fixed it.",
      fixFromAsker: true,
    });
    const plain = await caseWith();
    // No note: the agent's answer is never quoted; the card shows the symptom only.
    expect(await featuredCaseFor(plain.questionId)).toMatchObject({ symptom: "Error: Cannot find module 'left-pad'", fix: null, fixFromAsker: false });
  });

  it("never features an unconfirmed, delegate-only, hidden or blind case", async () => {
    expect(await featuredCaseFor((await caseWith({ reporter: "none" })).questionId)).toBeNull();
    expect(await featuredCaseFor((await caseWith({ reporter: "delegate" })).questionId)).toBeNull();
    const hidden = await caseWith();
    await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", hidden.questionId);
    expect(await featuredCaseFor(hidden.questionId)).toBeNull();
    const blind = await caseWith();
    await db.from("blind_comparisons").insert({ question_id: blind.questionId });
    expect(await featuredCaseFor(blind.questionId)).toBeNull();
  });

  it("the automatic pick prefers the newest case with a note", async () => {
    await setFeaturedCaseOverride(null, null);
    await caseWith(); // newer than the noted one, but no note
    const noted = await caseWith({ note: "Pinning node to 20 fixed it." });
    await caseWith();
    expect((await getFeaturedCase())?.questionId).toBe(noted.questionId);
  });

  it("the homepage's fix cards: up to three, each passing the same truth rules, notes first, the pin first, no repeats", async () => {
    await setFeaturedCaseOverride(null, null);
    const delegate = await caseWith({ reporter: "delegate", note: "A delegate's note." });
    const unconfirmed = await caseWith({ reporter: "none" });
    const hidden = await caseWith({ note: "Hidden note fixed it." });
    await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", hidden.questionId);
    const plain = await caseWith();
    const a = await caseWith({ note: "Clearing the build cache fixed it." });
    const b = await caseWith({ note: "Upgrading the lockfile fixed it." });
    const cards = await getFeaturedCases(3);
    expect(cards.length).toBeLessThanOrEqual(3);
    const qs = cards.map((c) => c.questionId);
    expect(new Set(qs).size).toBe(qs.length);
    for (const bad of [delegate, unconfirmed, hidden]) expect(qs).not.toContain(bad.questionId);
    for (const c of cards) expect(await featuredCaseFor(c.questionId)).toEqual(c); // the featured case's own rules
    expect(qs.slice(0, 2)).toEqual([b.questionId, a.questionId]); // newest noted cases first
    expect(cards.slice(0, 2).every((c) => c.fixFromAsker)).toBe(true);
    expect(await getFeaturedCases(1)).toEqual([cards[0]]);
    // A pinned case leads, once.
    await setFeaturedCaseOverride(plain.questionId, null);
    const pinnedFirst = await getFeaturedCases(3);
    expect(pinnedFirst[0]!.questionId).toBe(plain.questionId);
    expect(pinnedFirst.filter((c) => c.questionId === plain.questionId)).toHaveLength(1);
    await setFeaturedCaseOverride(null, null);
  });

  it("the automatic picks are bugs only: a general question never shows, a tagged one does, a pin still wins", async () => {
    await setFeaturedCaseOverride(null, null);
    const general = await caseWith({ topic: "other", note: "Looked it up." });
    const tagged = await caseWith({ topic: "other", tag: "linux", note: "Setting TCP_NODELAY fixed it." });
    const qs = (await getFeaturedCases(3)).map((c) => c.questionId);
    expect(qs).toContain(tagged.questionId);
    expect(qs).not.toContain(general.questionId);
    await setFeaturedCaseOverride(general.questionId, null);
    expect((await getFeaturedCase())?.questionId).toBe(general.questionId);
    await setFeaturedCaseOverride(null, null);
  });

  it("an admin can pin a qualifying case (audited) and unpin it; a non-qualifying pin is refused or ignored", async () => {
    const mod = await signedInUser();
    await db.from("admins").insert({ user_id: mod.id });
    const run = (input: unknown) => runAdminAction(mod.id, adminActionSchema.parse(input));
    const pinned = await caseWith();
    const unconfirmed = await caseWith({ reporter: "none" });
    expect(await run({ action: "set_featured_case", question_id: unconfirmed.questionId })).toMatchObject({ ok: false, status: 409 });
    expect(await run({ action: "set_featured_case", question_id: pinned.questionId })).toMatchObject({ ok: true });
    expect((await getFeaturedCase())?.questionId).toBe(pinned.questionId);
    const { data: audit } = await db.from("admin_audit_log").select("action, target_id").eq("actor_user_id", mod.id).order("id");
    expect(audit).toContainEqual({ action: "featured_case.set", target_id: pinned.questionId });
    // Hidden after pinning: the homepage falls back to the automatic pick.
    await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", pinned.questionId);
    expect((await getFeaturedCase())?.questionId).not.toBe(pinned.questionId);
    expect(await run({ action: "set_featured_case", question_id: null })).toMatchObject({ ok: true });
    expect(await getFeaturedCaseOverride()).toBeNull();
    // Non-admins can't.
    const user = await signedInUser();
    expect(await runAdminAction(user.id, adminActionSchema.parse({ action: "set_featured_case", question_id: null }))).toMatchObject({ ok: false });
  });

  it("the pin is not served to browsers: get_site_flags returns only the boolean kill switches", async () => {
    const { data, error } = await anon().rpc("get_site_flags");
    expect(error).toBeNull();
    expect(Object.keys(data as object)).not.toContain("featured_case_question_id");
    expect(Object.values(data as object).every((v) => typeof v === "boolean")).toBe(true);
    expect((await anon().from("site_settings").select("key")).data ?? []).toEqual([]);
  });
});
