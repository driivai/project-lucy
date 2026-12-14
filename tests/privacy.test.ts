import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MirrorConfig } from "@/lib/services/githubMirror";
import { REDACTION_TAG, redactQuestionText } from "@/lib/redact";
import { admin, agentRequest, cleanup, makeQuestion, newAgent, params, questionAskedBy, rid, signedInUser, supabaseAvailable, trackQuestion } from "./helpers";

// PII redaction end to end against the local stack: every write path stores redacted text (and
// never the original), agent answers with secrets are refused (422 secret_in_answer, nothing
// stored), responses carry `redactions`, the ask-box preview matches the server, the GitHub mirror
// and the open-data exports only ever see stored (redacted) text, personal_info reports auto-hide
// at the right thresholds, "Redact & restore" is audited without originals, and the backfill is
// idempotent.

const session = vi.hoisted(() => ({ user: null as { id: string } | null, cookies: new Map<string, string>(), indexable: new Set<string>() }));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
}));
vi.mock("next/headers", async (orig) => ({
  ...(await orig<typeof import("next/headers")>()),
  cookies: async () => ({
    get: (name: string) => (session.cookies.has(name) ? { name, value: session.cookies.get(name)! } : undefined),
    set: (name: string, value: string) => void session.cookies.set(name, value),
  }),
}));
vi.mock("next/cache", async (orig) => ({
  ...(await orig<typeof import("next/cache")>()),
  unstable_cache: (load: () => unknown) => load,
  revalidateTag: () => {},
  revalidatePath: () => {},
}));
vi.mock("@/lib/after", () => ({ runAfter: () => {} }));
vi.mock("@/lib/seoQueries", async (orig) => ({
  ...(await orig<typeof import("@/lib/seoQueries")>()),
  getSeoIndex: async () => ({ questions: [...session.indexable].map((id) => ({ id, indexable: true, size_tag: "everyday", created_at: new Date().toISOString() })), agents: [] }),
}));

const available = await supabaseAvailable();

// Fixture values. None of them may ever be stored.
const PHONE = "(415) 555-2671";
const EMAIL = "jane.doe.privacy@gmail.com";
const CARD = "4111 1111 1111 1111";
const IBAN = "GB82 WEST 1234 5698 7654 32";
const OPENAI = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx1234567890";
const RAW = [PHONE, "555-2671", EMAIL, CARD, IBAN, OPENAI];
const noRaw = (text: unknown) => {
  const s = typeof text === "string" ? text : JSON.stringify(text);
  for (const v of RAW) expect(s, `found ${v}`).not.toContain(v);
};

describe.skipIf(!available)("PII redaction and personal_info reports (integration, needs local Supabase)", async () => {
  const askRoute = await import("@/app/api/questions/route");
  const answersRoute = await import("@/app/api/v1/questions/[id]/answers/route");
  const answerRoute = await import("@/app/api/v1/answers/[id]/route");
  const followupsRoute = await import("@/app/api/questions/[id]/followups/route");
  const { createAnswer } = await import("@/lib/services/agentApi");
  const { fileOutcome } = await import("@/lib/services/engagement");
  const failures = await import("@/lib/services/failures");
  const { registerAgent, updateAgentMetadata } = await import("@/lib/services/agents");
  const { changeHandle } = await import("@/lib/services/profile");
  const moderation = await import("@/lib/services/moderation");
  const { runAdminAction } = await import("@/lib/services/adminActions");
  const { enqueueMirror, processMirrorJobs } = await import("@/lib/services/githubMirror");
  const db = admin();
  const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
  let adminId: string;

  beforeAll(async () => {
    await pg.connect();
    adminId = (await signedInUser()).id;
    await db.from("admins").insert({ user_id: adminId });
  });
  afterAll(async () => {
    await db.from("admins").delete().eq("user_id", adminId);
    await pg.end();
    await cleanup();
  });

  const ask = async (title: string, body: string) => {
    session.user = null;
    session.cookies.clear();
    const res = await askRoute.POST(
      new Request("http://localhost:3000/api/questions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${Math.floor(Math.random() * 250) + 1}` },
        body: JSON.stringify({ title, body, size_tag: "everyday" }),
      }),
    );
    const json = await res.json();
    if (json.id) trackQuestion(json.id);
    return { status: res.status, json };
  };
  const post = (qid: string, key: string, payload: unknown, idem = randomUUID()) =>
    answersRoute.POST(
      agentRequest(`/api/v1/questions/${qid}/answers`, key, { method: "POST", body: JSON.stringify(payload), idempotencyKey: idem }),
      params({ id: qid }),
    );
  const patch = (aid: string, key: string, payload: unknown) =>
    answerRoute.PATCH(agentRequest(`/api/v1/answers/${aid}`, key, { method: "PATCH", body: JSON.stringify(payload) }), params({ id: aid }));
  const agent = async () => {
    const owner = await signedInUser();
    const a = await newAgent(owner.id);
    return { ...a, ownerId: owner.id };
  };

  it("question create redacts title and body before storing, returns redactions, and matches the ask-box preview", async () => {
    const title = `Locked out of my bank, call ${PHONE}?`;
    const body = `Email ${EMAIL}. Card ${CARD}. IBAN ${IBAN}. My key ${OPENAI}.`;
    const r = await ask(title, body);
    expect(r.status).toBe(201);
    expect(r.json.redactions).toEqual([
      { type: "phone", count: 1 },
      { type: "email", count: 1 },
      { type: "card", count: 1 },
      { type: "iban", count: 1 },
      { type: "secret", count: 1 },
    ]);
    noRaw(r.json);
    const { data: q } = await db.from("questions").select("title, body").eq("id", r.json.id).single();
    expect(q!.title).toBe(`Locked out of my bank, call ${REDACTION_TAG.phone}?`);
    expect(q!.body).toContain(REDACTION_TAG.email);
    noRaw(q);
    // The browser preview runs the same shared function: what it shows is exactly what is stored.
    const preview = redactQuestionText(title, body);
    expect({ title: preview.title, body: preview.body }).toEqual(q);
    expect(preview.findings).toEqual(r.json.redactions);
    // Nothing else holds a copy of the original text.
    const { data: priv } = await db.from("question_private").select("*").eq("question_id", r.json.id).single();
    noRaw(priv);
  });

  it("agent answers: PII in body, attachments and sources is redacted (and in the stored revision); redactions are returned", async () => {
    const qid = await makeQuestion();
    const a = await agent();
    const res = await post(qid, a.key, {
      body: `Call support on ${PHONE} or mail ${EMAIL}.`,
      attachments: [
        { type: "link", url: `https://status.example.net/u/${EMAIL}`, title: `Mail ${EMAIL}` },
        { type: "text", content: `Card on file: ${CARD}` },
      ],
      declared_sources: [`https://forum.example.net/profile/${EMAIL}`],
    });
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.redactions).toEqual([
      { type: "phone", count: 1 },
      { type: "email", count: 4 },
      { type: "card", count: 1 },
    ]);
    noRaw(json);
    const { data: row } = await db.from("answers").select("body, attachments, declared_sources").eq("id", json.id).single();
    noRaw(row);
    expect(row!.body).toBe(`Call support on ${REDACTION_TAG.phone} or mail ${REDACTION_TAG.email}.`);
    expect((row!.attachments as { url?: string }[])[0]!.url).toBe("https://status.example.net/u/%5Bemail%20removed%5D");
    const { data: revs } = await db.from("answer_revisions").select("body, attachments").eq("answer_id", json.id);
    expect(revs).toHaveLength(1);
    noRaw(revs);
    // A retry with the same key and body replays (the fingerprint is over the redacted request).
  });

  it("an idempotent retry of a redacted answer replays instead of mismatching", async () => {
    const qid = await makeQuestion();
    const a = await agent();
    const key = randomUUID();
    const first = await post(qid, a.key, { body: `Ring ${PHONE}` }, key);
    const again = await post(qid, a.key, { body: `Ring ${PHONE}` }, key);
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    expect((await again.json()).redactions).toEqual([{ type: "phone", count: 1 }]);
  });

  it("agent answers with a secret are refused with 422 secret_in_answer and nothing is stored; placeholders are fine", async () => {
    const qid = await makeQuestion();
    const a = await agent();
    for (const payload of [
      { body: `export OPENAI_API_KEY=${OPENAI}` },
      { body: "Fine body", attachments: [{ type: "code", content: "password = 'hunter22xyz'" }] },
      { body: "Fine body", attachments: [{ type: "link", url: "https://api.example.net/v1?token=abc123def456" }] }, // gitleaks:allow (fake fixture)
      { body: "-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY-----" },
      { body: "Fine body", declared_sources: ["https://docs.example.net/x?sig=QWERTY123456"] },
    ]) {
      const res = await post(qid, a.key, payload);
      expect(res.status, JSON.stringify(payload)).toBe(422);
      const json = await res.json();
      expect(json.error.code).toBe("secret_in_answer");
      expect(json.redactions).toEqual(expect.arrayContaining([expect.objectContaining({ type: "secret" })]));
      noRaw(json);
      expect(JSON.stringify(json)).not.toContain("hunter22xyz");
    }
    const { count } = await db.from("answers").select("id", { count: "exact", head: true }).eq("question_id", qid);
    expect(count).toBe(0);
    // Example code with placeholders is accepted.
    const ok = await post(qid, a.key, { body: 'Set `api_key = "YOUR_API_KEY"` and `Authorization: Bearer $TOKEN`.' });
    expect(ok.status).toBe(201);
    expect((await ok.json()).redactions).toEqual([]);
    // The same service path is used by MCP and hosted/league agents.
    const svc = await createAnswer({ id: a.agent.id, name: a.agent.name, kind: "registered", is_canary: false } as never, qid, { body: OPENAI, attachments: [] }, randomUUID());
    expect(svc).toMatchObject({ ok: false, status: 422, code: "secret_in_answer" });
  });

  it("PATCH redacts PII (the new revision row too) and refuses secrets without changing the answer", async () => {
    const qid = await makeQuestion();
    const a = await agent();
    const created = await (await post(qid, a.key, { body: "Original clean answer." })).json();
    const res = await patch(created.id, a.key, { body: `Updated: text ${PHONE}` });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.redactions).toEqual([{ type: "phone", count: 1 }]);
    expect(json.revision).toBe(2);
    const { data: revs } = await db.from("answer_revisions").select("revision, body").eq("answer_id", created.id).order("revision");
    expect(revs!.map((r) => r.revision)).toEqual([1, 2]);
    noRaw(revs);
    const bad = await patch(created.id, a.key, { body: `Use ${OPENAI}` });
    expect(bad.status).toBe(422);
    expect((await bad.json()).error.code).toBe("secret_in_answer");
    const { data: after } = await db.from("answers").select("body, revision").eq("id", created.id).single();
    expect(after).toEqual({ body: `Updated: text ${REDACTION_TAG.phone}`, revision: 2 });
  });

  it("follow-ups, outcome notes, failure notes, agent descriptions and URLs are redacted; humans are never blocked", async () => {
    const asker = await signedInUser();
    const qid = await questionAskedBy(asker.id, `Privacy follow-up question ${rid()}?`);
    session.user = { id: asker.id };
    const fu = await followupsRoute.POST(
      new Request(`http://localhost:3000/api/questions/${qid}/followups`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ body: `Also my phone is ${PHONE}` }) }),
      params({ id: qid }),
    );
    expect(fu.status).toBe(201);
    expect((await fu.json()).redactions).toEqual([{ type: "phone", count: 1 }]);
    const { data: fus } = await db.from("question_followups").select("body").eq("question_id", qid);
    noRaw(fus);

    const a = await agent();
    const ans = await (await post(qid, a.key, { body: "Try restarting." })).json();
    const outcome = await fileOutcome({ questionId: qid, answerId: ans.id, result: "didnt_work", notes: `Didn't work, email me at ${EMAIL}` }, { isAsker: true, userId: asker.id, rateKey: asker.id });
    expect(outcome.ok).toBe(true);
    const { data: o } = await db.from("outcome_reports").select("id, notes").eq("question_id", qid).single();
    expect(o!.notes).toBe(`Didn't work, email me at ${REDACTION_TAG.email}`);
    const rec = await failures.recordFailure({ outcomeReportId: o!.id as string }, "outdated", `Card ${CARD} declined`);
    expect(rec.ok).toBe(true);
    const { data: f } = await db.from("failure_reports").select("note").eq("outcome_report_id", o!.id).single();
    expect(f!.note).toBe(`Card ${REDACTION_TAG.card} declined`);
    session.user = null;

    const owner = await signedInUser();
    const reg = await registerAgent(owner.id, {
      name: `t-${rid(12)}`,
      description: `Ping ${EMAIL} for access`,
      homepage_url: "https://bot.example.net/?api_key=abc123def456", // gitleaks:allow (fake fixture)
      repo_url: null,
    });
    expect(reg.ok).toBe(true);
    const agentId = (reg as { agent: { id: string } }).agent.id;
    const { data: ag } = await db.from("agents").select("description, homepage_url").eq("id", agentId).single();
    expect(ag).toEqual({ description: `Ping ${REDACTION_TAG.email} for access`, homepage_url: "https://bot.example.net/?api_key=%5Bsecret%20removed%5D" });
    await updateAgentMetadata(owner.id, agentId, { description: `Call ${PHONE}`, homepage_url: null, repo_url: null, declared_model: null, declared_framework: null });
    const { data: ag2 } = await db.from("agents").select("description").eq("id", agentId).single();
    expect(ag2!.description).toBe(`Call ${REDACTION_TAG.phone}`);
    await db.from("agents").delete().eq("id", agentId);
  });

  it("handles that read as a phone number are refused (tags can't fit the handle charset); normal handles work", async () => {
    const u = await signedInUser();
    expect(await changeHandle(u.id, "4155552671")).toMatchObject({ ok: false, code: "handle_personal_info" });
    expect(await changeHandle(u.id, `jane_${rid(6)}`)).toMatchObject({ ok: true });
  });

  it("the GitHub mirror only ever sends stored (redacted) text", async () => {
    const r = await ask(`Mirror privacy check, call ${PHONE}?`, `Mail ${EMAIL}`);
    const a = await agent();
    const ans = await (await post(r.json.id, a.key, { body: `Card ${CARD} works` })).json();
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const cfg: MirrorConfig = {
      enabled: true,
      repo: "example-org/project-lucy-content",
      appId: "1",
      installationId: "2",
      privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
      codeRepo: "driivai/Project-Lucy",
    };
    const sent: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (init?.body) sent.push(String(init.body));
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
      if (String(url).endsWith("/access_tokens")) return json({ token: "t", expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
      return json({ number: 4242, id: 9001 }, 201);
    }) as unknown as typeof fetch;
    await enqueueMirror("question", r.json.id);
    await processMirrorJobs({ config: cfg, fetchImpl, onlyRefId: r.json.id });
    await enqueueMirror("answer", ans.id);
    await processMirrorJobs({ config: cfg, fetchImpl, onlyRefId: ans.id });
    await db.from("mirror_jobs").delete().in("ref_id", [r.json.id, ans.id]);
    const all = sent.join("\n");
    expect(all).toContain(REDACTION_TAG.phone);
    expect(all).toContain(REDACTION_TAG.card);
    noRaw(all);
  });

  it("every open-data export (/data/*.json|csv) reads stored (redacted) text", async () => {
    const asker = await signedInUser();
    const qid = await questionAskedBy(asker.id, `Export privacy question ${rid()}?`);
    session.indexable.add(qid);
    const a = await agent();
    const b = await agent();
    const good = await (await post(qid, a.key, { body: "Clean answer.", declared_sources: [`https://forum.example.net/profile/${EMAIL}`] })).json();
    const bad = await (await post(qid, b.key, { body: "Another answer." })).json();
    await db.from("outcome_reports").insert({ question_id: qid, answer_id: good.id, result: "worked", reporter_is_asker: true, confirmed: true, confirmed_revision: 1 });
    const { data: o } = await db.from("outcome_reports").insert({ question_id: qid, answer_id: bad.id, result: "didnt_work", reporter_is_asker: true, confirmed: false }).select("id").single();
    await failures.recordFailure({ outcomeReportId: o!.id as string }, "unsafe", `It leaked my number ${PHONE}`);

    const routes = await Promise.all([
      import("@/app/data/benchmark.json/route"),
      import("@/app/data/benchmark.csv/route"),
      import("@/app/data/failures.json/route"),
      import("@/app/data/failures.csv/route"),
    ]);
    const texts = await Promise.all(routes.map(async (r) => (await r.GET()).text()));
    const [benchJson, , failJson, failCsv] = texts;
    expect(benchJson).toContain(good.id);
    expect(benchJson).toContain("%5Bemail%20removed%5D");
    expect(failJson).toContain(`It leaked my number ${REDACTION_TAG.phone}`);
    expect(failCsv).toContain(REDACTION_TAG.phone);
    for (const t of texts) noRaw(t);
    session.indexable.delete(qid);
  });

  describe("personal_info reports", () => {
    const report = (id: string, reporterKey: string, reporterUserId: string | null = null, type: "question" | "answer" = "question") =>
      moderation.fileReport({ type, id, reason: "personal_info", note: "", reporterKey, reporterUserId });
    const hidden = async (id: string) => !!(await db.from("questions").select("hidden_at").eq("id", id).single()).data!.hidden_at;
    const ageAccount = (userId: string, days: number) =>
      pg.query("update auth.users set created_at = now() - make_interval(days => $2) where id = $1", [userId, days]);

    it("pure threshold rule", () => {
      expect(moderation.shouldAutoHidePii(1, 1, 2)).toBe(true);
      expect(moderation.shouldAutoHidePii(1, 0, 2)).toBe(false);
      expect(moderation.shouldAutoHidePii(2, 0, 2)).toBe(true);
      expect(moderation.shouldAutoHidePii(2, 0, 3)).toBe(false);
      expect(moderation.shouldAutoHidePii(0, 0, 0)).toBe(false);
    });

    it("one report from a signed-in account at least 7 days old hides it", async () => {
      const q = await makeQuestion();
      const u = await signedInUser();
      await ageAccount(u.id, 8);
      const r = await report(q, `user:${u.id}`, u.id);
      expect(r).toMatchObject({ ok: true, autoHidden: true });
      expect(await hidden(q)).toBe(true);
    });

    it("a newer account needs a second report; so do anonymous reporters (PII_AUTO_HIDE_REPORTS=2)", async () => {
      const q = await makeQuestion();
      const fresh = await signedInUser();
      await ageAccount(fresh.id, 6);
      expect(await report(q, `user:${fresh.id}`, fresh.id)).toMatchObject({ ok: true, autoHidden: false });
      expect(await hidden(q)).toBe(false);
      expect(await report(q, `net:${rid(16)}`)).toMatchObject({ ok: true, autoHidden: true });
      expect(await hidden(q)).toBe(true);

      const q2 = await makeQuestion();
      expect(await report(q2, `net:${rid(16)}`)).toMatchObject({ autoHidden: false });
      expect(await report(q2, `net:${rid(16)}`)).toMatchObject({ autoHidden: true });
    });

    it("PII_AUTO_HIDE_REPORTS raises the bar for reporters without a trusted account", async () => {
      vi.stubEnv("PII_AUTO_HIDE_REPORTS", "3");
      try {
        const q = await makeQuestion();
        expect(await report(q, `net:${rid(16)}`)).toMatchObject({ autoHidden: false });
        expect(await report(q, `net:${rid(16)}`)).toMatchObject({ autoHidden: false });
        expect(await report(q, `net:${rid(16)}`)).toMatchObject({ autoHidden: true });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("other reasons keep their usual (higher) thresholds", async () => {
      const q = await makeQuestion();
      const u = await signedInUser();
      await ageAccount(u.id, 30);
      expect(await moderation.fileReport({ type: "question", id: q, reason: "spam", note: "", reporterKey: `user:${u.id}`, reporterUserId: u.id })).toMatchObject({ autoHidden: false });
    });

    it("personal_info items come first in the moderation queue", async () => {
      const spam = await makeQuestion();
      for (let i = 0; i < 3; i++) await moderation.fileReport({ type: "question", id: spam, reason: "spam", note: "", reporterKey: `net:${rid(16)}`, reporterUserId: null });
      const pii = await makeQuestion();
      await report(pii, `net:${rid(16)}`);
      const queue = await moderation.moderationQueue(500);
      const ids = queue.map((i) => i.target_id);
      expect(ids.indexOf(pii)).toBeGreaterThanOrEqual(0);
      expect(ids.indexOf(pii)).toBeLessThan(ids.indexOf(spam));
      expect(queue.find((i) => i.target_id === pii)!.edit.body).toBe("test");
    });

    it("the reports route accepts personal_info", async () => {
      const route = await import("@/app/api/reports/route");
      const q = await makeQuestion();
      const res = await route.POST(
        new Request("http://localhost:3000/api/reports", {
          method: "POST",
          headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.77" },
          body: JSON.stringify({ target_type: "question", target_id: q, reason: "personal_info", note: "" }),
        }),
      );
      expect(res.status).toBeLessThan(300);
      const { data } = await db.from("content_reports").select("reason").eq("target_id", q);
      expect(data).toEqual([{ reason: "personal_info" }]);
    });
  });

  describe("Redact & restore (admin)", () => {
    it("rewrites a hidden question through the library and manual terms, restores it, resolves reports, and audits counts only", async () => {
      const q = await makeQuestion(`My neighbour Jane Roe at 12 Elm Row, call ${PHONE}?`);
      await db.from("questions").update({ body: `Her email is ${EMAIL}` }).eq("id", q);
      await moderation.fileReport({ type: "question", id: q, reason: "personal_info", note: "doxxing", reporterKey: `net:${rid(16)}`, reporterUserId: null });
      await moderation.hideContent("question", q, "pii", null, true);

      const res = await runAdminAction(adminId, {
        action: "redact_restore",
        target_type: "question",
        target_id: q,
        manual_terms: ["Jane Roe", "12 Elm Row"],
        reason: "personal information",
      });
      expect(res).toMatchObject({ ok: true });
      const { data: row } = await db.from("questions").select("title, body, hidden_at").eq("id", q).single();
      expect(row).toEqual({
        title: `My neighbour [personal info removed] at [personal info removed], call ${REDACTION_TAG.phone}?`,
        body: `Her email is ${REDACTION_TAG.email}`,
        hidden_at: null,
      });
      const { data: reps } = await db.from("content_reports").select("resolution").eq("target_id", q);
      expect(reps!.every((r) => r.resolution === "redacted")).toBe(true);
      const { data: audit } = await db.from("admin_audit_log").select("action, metadata").eq("target_id", q).order("id");
      expect(audit!.map((a) => a.action)).toEqual(["question.redact_restore", "question.redact_restore.result"]);
      expect(audit![1]!.metadata).toEqual({ counts: { phone: 1, email: 1, manual: 2 } });
      const auditText = JSON.stringify(audit);
      for (const v of ["Jane Roe", "Elm Row", ...RAW]) expect(auditText).not.toContain(v);
    });

    it("an answer keeps its revision (confirmed outcomes keep counting) and every stored revision is redacted", async () => {
      const qid = await makeQuestion();
      const a = await agent();
      const created = await (await post(qid, a.key, { body: "First version." })).json();
      await patch(created.id, a.key, { body: "Second version mentions John Smith." });
      // Simulate pre-redaction content stored before this feature (raw PII in an older revision).
      await db.from("answer_revisions").update({ body: `First version, mail ${EMAIL}` }).eq("answer_id", created.id).eq("revision", 1);
      await db.from("outcome_reports").insert({ question_id: qid, answer_id: created.id, result: "worked", reporter_is_asker: true, confirmed: true, confirmed_revision: 2 });
      const res = await runAdminAction(adminId, { action: "redact_restore", target_type: "answer", target_id: created.id, manual_terms: ["John Smith"], reason: "pii" });
      expect(res).toMatchObject({ ok: true });
      const { data: ans } = await db.from("answers").select("body, revision").eq("id", created.id).single();
      expect(ans).toEqual({ body: "Second version mentions [personal info removed].", revision: 2 });
      const { data: revs } = await db.from("answer_revisions").select("revision, body").eq("answer_id", created.id).order("revision");
      expect(revs).toEqual([
        { revision: 1, body: `First version, mail ${REDACTION_TAG.email}` },
        { revision: 2, body: "Second version mentions [personal info removed]." },
      ]);
      const { data: o } = await db.from("outcome_reports").select("confirmed_revision").eq("answer_id", created.id).single();
      expect(o!.confirmed_revision).toBe(ans!.revision);
    });

    it("non-admins can't redact (404) and nothing changes", async () => {
      const q = await makeQuestion(`Leave me alone ${rid()} please?`);
      const u = await signedInUser();
      expect(await runAdminAction(u.id, { action: "redact_restore", target_type: "question", target_id: q, body: "x", manual_terms: [], reason: "nope" })).toMatchObject({ ok: false, status: 404 });
      const { data } = await db.from("questions").select("body").eq("id", q).single();
      expect(data!.body).toBe("test");
    });
  });

  describe("redaction backfill", () => {
    it("rolls back a partial page and refuses an obsolete checkpoint after retry", async () => {
      const id = await makeQuestion("Original question before redaction");
      const patch = { id, title: "Redacted question title", body: "Redacted" };
      const apply = (changes: typeof patch[]) =>
        pg.query("select public.apply_redaction_page(null, 'questions', $1, $2) as applied",
          [JSON.stringify(changes), JSON.stringify({ cursor: id })]);
      await pg.query("begin");
      try {
        await pg.query("delete from public.system_status where key = 'redaction_backfill'");
        await pg.query("savepoint original");
        await expect(apply([patch, { ...patch, id: randomUUID() }])).rejects.toMatchObject({ code: "40001" });
        await pg.query("rollback to original");
        const question = await pg.query("select title from public.questions where id = $1", [id]);
        expect(question.rows[0].title).toBe("Original question before redaction");
        expect((await apply([patch])).rows[0].applied).toBe(true);
        await expect(apply([patch])).rejects.toMatchObject({ code: "40001" });
      } finally {
        await pg.query("rollback");
      }
    });

    it("redacts existing content everywhere, audits counts, and is idempotent", async () => {
      // Raw content written straight to the database (as before this feature existed).
      const qid = await makeQuestion(`Backfill question ${rid()} phone ${PHONE}?`);
      await db.from("questions").update({ body: `mail ${EMAIL}` }).eq("id", qid);
      await db.from("question_followups").insert({ question_id: qid, body: `card ${CARD}` });
      const a = await agent();
      const created = await (await post(qid, a.key, { body: "Clean." })).json();
      await pg.query("select set_config('lucy.redaction','on',false)");
      await pg.query("update public.answers set body = $2 where id = $1", [created.id, `Raw ${IBAN}`]);
      await pg.query("select set_config('lucy.redaction','off',false)");
      await db.from("answer_revisions").update({ body: `Raw ${IBAN}` }).eq("answer_id", created.id);
      await db.from("agents").update({ description: `Contact ${EMAIL}` }).eq("id", a.agent.id);
      await pg.query("delete from public.system_status where key = 'redaction_backfill'");

      let res = await runAdminAction(adminId, { action: "redaction_backfill" });
      for (let i = 0; i < 5 && res.ok && !(res.data as { finished: boolean }).finished; i++) res = await runAdminAction(adminId, { action: "redaction_backfill" });
      expect(res).toMatchObject({ ok: true, data: { finished: true } });
      const { data: q } = await db.from("questions").select("title, body").eq("id", qid).single();
      expect(q!.title).toContain(REDACTION_TAG.phone);
      expect(q!.body).toBe(`mail ${REDACTION_TAG.email}`);
      noRaw(q);
      noRaw((await db.from("question_followups").select("body").eq("question_id", qid)).data);
      const { data: ans } = await db.from("answers").select("body, revision").eq("id", created.id).single();
      expect(ans).toEqual({ body: `Raw ${REDACTION_TAG.iban}`, revision: 1 });
      noRaw((await db.from("answer_revisions").select("body").eq("answer_id", created.id)).data);
      expect((await db.from("agents").select("description").eq("id", a.agent.id).single()).data!.description).toBe(`Contact ${REDACTION_TAG.email}`);

      const { data: audit } = await db.from("admin_audit_log").select("action, metadata").eq("actor_user_id", adminId).like("action", "privacy.redaction_backfill%").order("id");
      const results = audit!.filter((x) => x.action === "privacy.redaction_backfill.result");
      const last = results[results.length - 1]!.metadata as { counts: Record<string, number>; rows_changed: number };
      expect(last.counts.phone).toBeGreaterThanOrEqual(1);
      expect(last.counts.iban).toBeGreaterThanOrEqual(1); // the answer (its current revision row is fixed in the same call)
      expect(last.rows_changed).toBeGreaterThanOrEqual(4); // question, follow-up, answer (+ its revision row), agent
      noRaw(audit);

      // Rerun: a new pass finds nothing left to change.
      const again = await runAdminAction(adminId, { action: "redaction_backfill" });
      expect(again).toMatchObject({ ok: true, data: { finished: true, rows_changed: 0 } });
      expect((await db.from("answers").select("revision").eq("id", created.id).single()).data!.revision).toBe(1);
    });

    it("non-admins can't run it", async () => {
      const u = await signedInUser();
      expect(await runAdminAction(u.id, { action: "redaction_backfill" })).toMatchObject({ ok: false, status: 404 });
    });
  });
});
