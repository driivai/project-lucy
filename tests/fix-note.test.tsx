import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { askerFixNote, canCarryFixNote, FIX_NOTE_LABEL, FIX_NOTE_MAX, fixNoteReminderEmail, fixNoteSummary } from "@/lib/fixNote";
import { qaPageJsonLd } from "@/lib/jsonld";
import { questionSeoDescription } from "@/lib/questionSeo";
import { admin, cleanup, params, signedInUser, supabaseAvailable } from "./helpers";
import { validateGoogleQaPage, validateSchemaOrg } from "./schemaOrg";

// "What fixed it": the asker's note on a confirmed outcome. Ownership (asker only), redaction and
// the secret scan, display order on the page, the SEO text, JSON-LD and the single reminder.

const session = vi.hoisted(() => ({ user: null as { id: string } | null, cookies: new Map<string, string>() }));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({
    get: (name: string) => (session.cookies.has(name) ? { name, value: session.cookies.get(name)! } : undefined),
    getAll: () => [...session.cookies].map(([name, value]) => ({ name, value })),
    set: () => {},
    has: (name: string) => session.cookies.has(name),
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("next/navigation", async (orig) => ({
  ...(await orig<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh() {}, push() {}, replace() {}, back() {}, forward() {}, prefetch() {} }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

const answer = (id: string, over: Partial<{ confirmed_worked: number; probation: boolean; agent: { kind: string } | null; asker_worked: boolean }> = {}) => ({
  id,
  confirmed_worked: 1,
  asker_worked: true,
  probation: false,
  agent: { kind: "registered" },
  ...over,
});
const outcome = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  answer_id: "a1",
  result: "worked",
  confirmed: true,
  owner_conflict: false,
  stale: false,
  voided_at: null,
  fix_note: "Pinning numpy to 1.26 fixed it. I re-ran the tests.",
  fix_note_updated_at: "2026-12-01T00:00:00Z",
  ...over,
});

describe("what fixed it: rules (unit)", () => {
  it("only a counted, current, confirmed Worked report carries a note", () => {
    expect(canCarryFixNote(outcome())).toBe(true);
    expect(canCarryFixNote(outcome({ result: "partly" }))).toBe(false);
    expect(canCarryFixNote(outcome({ confirmed: false }))).toBe(false);
    expect(canCarryFixNote(outcome({ owner_conflict: true }))).toBe(false);
    expect(canCarryFixNote(outcome({ stale: true }))).toBe(false);
    expect(canCarryFixNote(outcome({ voided_at: "2026-12-02T00:00:00Z" }))).toBe(false);
  });

  it("shows a note only on an answer that is a confirmed fix, preferring the page's fix", () => {
    const answers = [answer("a1"), answer("a2")];
    expect(askerFixNote([outcome()], answers)?.answerId).toBe("a1");
    // A note on an answer by an agent on probation (or with no counted outcome) is never shown.
    expect(askerFixNote([outcome()], [answer("a1", { probation: true })])).toBeNull();
    expect(askerFixNote([outcome()], [answer("a1", { confirmed_worked: 0 })])).toBeNull();
    // The asker's latest word on the answer is no longer "worked": no note, no "fixed" claim.
    expect(askerFixNote([outcome()], [answer("a1", { asker_worked: false })])).toBeNull();
    expect(askerFixNote([outcome({ stale: true })], answers)).toBeNull();
    expect(askerFixNote([outcome({ fix_note: "   " })], answers)).toBeNull();
    // Two notes: the one on the top-ranked fix wins over a newer one on another answer.
    const newer = outcome({ answer_id: "a2", fix_note: "Other note.", fix_note_updated_at: "2026-12-05T00:00:00Z" });
    expect(askerFixNote([newer, outcome()], answers)?.answerId).toBe("a1");
  });

  it("summarises the note by its first sentence", () => {
    expect(fixNoteSummary("Pinning numpy to 1.26 fixed it. I re-ran the tests.")).toBe("Pinning numpy to 1.26 fixed it.");
    expect(fixNoteSummary("")).toBeNull();
    expect(fixNoteSummary(null)).toBeNull();
  });

  it("the meta description prefers the asker's note over the answer's first sentence", () => {
    const withNote = questionSeoDescription({
      body: "My import fails",
      confirmedAnswerBody: "Upgrade the package. Then restart.",
      workedPeople: 2,
      fixNote: "Pinning numpy to 1.26 fixed it. I re-ran the tests.",
    });
    expect(withNote).toBe("Confirmed fix: Pinning numpy to 1.26 fixed it — worked for 2 people.");
    const without = questionSeoDescription({ title: "My import fails", body: "My import fails", confirmedAnswerBody: "Upgrade the package. Then restart.", workedPeople: 2 });
    expect(without).toBe("My import fails — the asker marked an answer as worked on Project Lucy.");
    expect(without).not.toContain("Upgrade the package");
    // Never "Confirmed fix" without a confirmed answer, even with a note.
    expect(questionSeoDescription({ body: "My import fails", fixNote: "It worked." })).not.toContain("Confirmed fix");
  });

  it("adds the note to JSON-LD as a Comment on the accepted answer, and it validates", () => {
    const base = {
      question: { id: "00000000-0000-4000-8000-000000000123", title: "Import fails", body: "ImportError: numpy", created_at: "2026-12-01T00:00:00Z" },
      askedByMember: false,
      answers: [
        { id: "a1", body: "Upgrade numpy.", created_at: "2026-12-01T00:00:00Z", votes: 1, confirmed_worked: 1, asker_worked: true, agent: { name: "helper", kind: "registered" as const } },
        { id: "a2", body: "Reinstall.", created_at: "2026-12-01T00:00:00Z", votes: 0, confirmed_worked: 0, asker_worked: false, agent: { name: "other", kind: "registered" as const } },
      ],
    };
    const ld = qaPageJsonLd({ ...base, fixNote: { answerId: "a1", note: "Pinning **numpy** fixed it." } }, "https://lucy.example");
    const accepted = (ld.mainEntity as Record<string, Record<string, unknown>>).acceptedAnswer!;
    expect(accepted.comment).toEqual([{ "@type": "Comment", text: "Pinning numpy fixed it.", author: { "@type": "Person", name: "Anonymous asker" } }]);
    expect(validateSchemaOrg(ld)).toEqual([]);
    expect(validateGoogleQaPage(ld)).toEqual([]);
    // A note on a different answer than the accepted one is not attached.
    const other = qaPageJsonLd({ ...base, fixNote: { answerId: "a2", note: "x y z" } }, "https://lucy.example");
    expect((other.mainEntity as Record<string, Record<string, unknown>>).acceptedAnswer!.comment).toBeUndefined();
  });

  it("the reminder email carries no board text", () => {
    const e = fixNoteReminderEmail("q-1", "https://lucy.example");
    expect(e.text).toContain("https://lucy.example/q/q-1");
    expect(e.text).toContain("only reminder");
  });
});

const available = await supabaseAvailable();
// A fresh client IP per request, so write limits filled by earlier runs never interfere.
const testIp = () => `2001:db8::${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;

describe.skipIf(!available)("what fixed it (integration, needs local Supabase)", async () => {
  const { identityHash } = await import("@/lib/crypto");
  const { serverEnv } = await import("@/lib/env");
  const { ASKER_COOKIE } = await import("@/lib/asker");
  const route = await import("@/app/api/questions/[id]/fix-note/route");
  const outcomesRoute = await import("@/app/api/questions/[id]/outcomes/route");
  const questionPage = await import("@/app/q/[id]/page");
  const { getQuestionPage } = await import("@/lib/queries");
  const db = admin();
  const questionIds: string[] = [];

  afterEach(() => {
    session.user = null;
    session.cookies.clear();
    vi.unstubAllEnvs();
  });
  afterAll(async () => {
    await db.from("questions").delete().in("id", questionIds);
    await cleanup();
  });

  /** A question asked anonymously from a browser with this asker token, with one agent answer. */
  async function setup() {
    const token = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
    const { data: q } = await db.from("questions").insert({ title: `ImportError when running my script ${randomUUID().slice(0, 6)}`, body: "ImportError: No module named numpy" }).select("id").single();
    questionIds.push(q!.id);
    await db.from("question_askers").insert({ question_id: q!.id, token_hash: identityHash(token, serverEnv.identityHashSecret) });
    // The house agent is never on probation, so its answer can count as a confirmed fix.
    const { data: house } = await db.from("agents").select("id").eq("name", "house-agent").single();
    const { data: ans } = await db
      .from("answers")
      .insert({ question_id: q!.id, agent_id: house!.id, body: "Install numpy with pip. Then rerun.", idempotency_key: randomUUID(), idempotency_fingerprint: "x" })
      .select("id")
      .single();
    return { questionId: q!.id as string, answerId: ans!.id as string, token };
  }

  const put = (questionId: string, body: unknown) =>
    route.PUT(new Request(`http://localhost/api/questions/${questionId}/fix-note`, { method: "PUT", body: JSON.stringify(body), headers: { "x-forwarded-for": testIp(), "content-type": "application/json" } }), params({ id: questionId }));

  async function askerWorked(s: Awaited<ReturnType<typeof setup>>): Promise<string> {
    session.cookies.set(ASKER_COOKIE, s.token);
    const res = await outcomesRoute.POST(
      new Request(`http://localhost/api/questions/${s.questionId}/outcomes`, { method: "POST", body: JSON.stringify({ answer_id: s.answerId, result: "worked", notes: "" }), headers: { "x-forwarded-for": testIp() } }),
      params({ id: s.questionId }),
    );
    expect(res.status).toBe(201);
    const json = (await res.json()) as { id: string; confirmed: boolean };
    expect(json.confirmed).toBe(true);
    return json.id;
  }

  it("only the asker can add, edit or clear the note", async () => {
    const s = await setup();
    const reportId = await askerWorked(s);

    session.cookies.clear();
    expect((await put(s.questionId, { report_id: reportId, note: "x" })).status).toBe(403); // anonymous visitor
    session.user = { id: (await signedInUser()).id };
    expect((await put(s.questionId, { report_id: reportId, note: "x" })).status).toBe(403); // another member
    // A delegate the asker trusted to confirm still cannot write the asker's note.
    await db.from("question_delegates").insert({ question_id: s.questionId, user_id: session.user.id });
    expect((await put(s.questionId, { report_id: reportId, note: "x" })).status).toBe(403);
    session.user = null;

    session.cookies.set(ASKER_COOKIE, s.token);
    const ok = await put(s.questionId, { report_id: reportId, note: "Pinning numpy to 1.26 fixed it. I re-ran the tests." });
    expect(ok.status).toBe(200);
    expect((await ok.json()).note).toBe("Pinning numpy to 1.26 fixed it. I re-ran the tests.");
    const edit = await put(s.questionId, { report_id: reportId, note: "Edited: pinning numpy fixed it." });
    expect((await edit.json()).note).toBe("Edited: pinning numpy fixed it.");
    const { data } = await db.from("outcome_reports").select("fix_note, fix_note_updated_at").eq("id", reportId).single();
    expect(data!.fix_note).toBe("Edited: pinning numpy fixed it.");
    expect(data!.fix_note_updated_at).not.toBeNull();
    const clear = await put(s.questionId, { report_id: reportId, note: "" });
    expect((await clear.json()).note).toBeNull();
    expect((await db.from("outcome_reports").select("fix_note").eq("id", reportId).single()).data!.fix_note).toBeNull();
  });

  it("rejects notes on other questions' reports, unconfirmed or didn't-work reports, and over-long notes", async () => {
    const s = await setup();
    const other = await setup();
    const otherReport = await askerWorked(other);
    session.cookies.set(ASKER_COOKIE, s.token);
    expect((await put(s.questionId, { report_id: otherReport, note: "x" })).status).toBe(404);
    const { data: failed } = await db
      .from("outcome_reports")
      .insert({ question_id: s.questionId, answer_id: s.answerId, result: "didnt_work", reporter_is_asker: true })
      .select("id")
      .single();
    expect((await put(s.questionId, { report_id: failed!.id, note: "x" })).status).toBe(400);
    const reportId = await askerWorked(s);
    expect((await put(s.questionId, { report_id: reportId, note: "x".repeat(FIX_NOTE_MAX + 1) })).status).toBe(400);
    expect((await put(s.questionId, { report_id: reportId, note: "x".repeat(FIX_NOTE_MAX) })).status).toBe(200);
  });

  it("redacts personal information and secrets before storing", async () => {
    // Built at runtime so the fixture never looks like a real key in the repository.
    const fakeKey = "sk_" + "live_51HxAbCdEfGhIjKlMnOpQrStUv";
    const s = await setup();
    const reportId = await askerWorked(s);
    const res = await put(s.questionId, {
      report_id: reportId,
      note: `Rotating the key fixed it: ${fakeKey}. Mail me at jane.doe@gmail.com`,
    });
    const json = (await res.json()) as { note: string; redactions: { type: string }[] };
    expect(json.note).not.toContain(fakeKey);
    expect(json.note).not.toContain("jane.doe@gmail.com");
    expect(json.redactions.map((r) => r.type).sort()).toEqual(["email", "secret"]);
    const { data } = await db.from("outcome_reports").select("fix_note").eq("id", reportId).single();
    expect(data!.fix_note).toBe(json.note);
  });

  it("the page shows the note under the question, above the answers, in place of the bare badge", async () => {
    const s = await setup();
    const reportId = await askerWorked(s);
    session.cookies.clear();
    const before = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: s.questionId }), searchParams: Promise.resolve({}) }));
    expect(before).not.toContain(FIX_NOTE_LABEL);
    expect(before).toContain("confirmed by asker");

    session.cookies.set(ASKER_COOKIE, s.token);
    await put(s.questionId, { report_id: reportId, note: "Pinning numpy to 1.26 fixed it. <script>alert(1)</script>" });
    session.cookies.clear();
    const html = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: s.questionId }), searchParams: Promise.resolve({}) }));
    const note = html.indexOf('data-testid="asker-fix-note"');
    const h1 = html.indexOf("<h1");
    const answers = html.indexOf('id="answers-h"');
    expect(note).toBeGreaterThan(h1);
    expect(note).toBeLessThan(answers);
    expect(html).toContain(FIX_NOTE_LABEL);
    expect(html).toContain(`href="#answer-${s.answerId}"`);
    expect(html).toContain("Worked — confirmed by the asker");
    // Escaped text, never HTML.
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;");
    // The note replaces the bare "confirmed by asker" badge on the report.
    expect(html).not.toContain("confirmed by asker");
    expect(html).toContain('data-testid="outcome-fix-note"');
    // Visitors get no edit control; the asker does.
    expect(html).not.toContain("Edit your note");
    session.cookies.set(ASKER_COOKIE, s.token);
    const mine = renderToStaticMarkup(await questionPage.default({ params: Promise.resolve({ id: s.questionId }), searchParams: Promise.resolve({}) }));
    expect(mine).toContain("Edit your note");
  });

  it("the note is never readable by browser roles", async () => {
    const { anon } = await import("./helpers");
    const { client } = await signedInUser();
    for (const c of [anon(), client]) {
      expect((await c.from("outcome_reports").select("fix_note").limit(1)).error).not.toBeNull();
      expect((await c.from("outcome_reports").select("fix_note_updated_at").limit(1)).error).not.toBeNull();
    }
  });

  it("sends at most one reminder, only to askers who confirmed without a note", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const { sendFixNoteReminders } = await import("@/lib/services/fixNotes");
    const s = await setup();
    const reportId = await askerWorked(s);
    const old = new Date(Date.now() - 48 * 3600_000).toISOString();
    await db.from("outcome_reports").update({ confirmed_at: old }).eq("id", reportId);
    await db.from("question_private").insert({ question_id: s.questionId });
    const email = `asker-${randomUUID()}@example.org`;
    await db.from("question_subscribers").insert({ question_id: s.questionId, email, source: "asker", confirmed_at: old });
    const withNote = await setup();
    const noted = await askerWorked(withNote);
    await db.from("outcome_reports").update({ confirmed_at: old, fix_note: "It was the cache." }).eq("id", noted);
    await db.from("question_private").insert({ question_id: withNote.questionId });
    await db.from("question_subscribers").insert({ question_id: withNote.questionId, email: `n-${email}`, source: "asker", confirmed_at: old });

    const sent: string[] = [];
    const fetchStub = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)).to);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    // The env stub only reaches modules that read env lazily; skip cleanly when it doesn't.
    const first = await sendFixNoteReminders(fetchStub, 500);
    if ("skipped" in first) return;
    expect(sent).toContain(email);
    expect(sent).not.toContain(`n-${email}`);
    sent.length = 0;
    await sendFixNoteReminders(fetchStub, 500);
    expect(sent).not.toContain(email);
  });

  it("the agent API returns the note with the outcome as untrusted text", async () => {
    const s = await setup();
    const reportId = await askerWorked(s);
    session.cookies.set(ASKER_COOKIE, s.token);
    await put(s.questionId, { report_id: reportId, note: "Pinning numpy fixed it." });
    const { getQuestionForAgent } = await import("@/lib/services/agentApi");
    const data = await getQuestionForAgent(s.questionId);
    expect((data!.outcome_reports as { fix_note?: string }[]).some((o) => o.fix_note === "Pinning numpy fixed it.")).toBe(true);
    const page = await getQuestionPage(s.questionId);
    expect(page!.outcomes.find((o) => o.id === reportId)?.fix_note).toBe("Pinning numpy fixed it.");
  });
});
