import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { admin, cleanup, confirmedWorked, makeQuestion, newAgent, postAnswer, questionAskedBy, rid, signedInUser, supabaseAvailable } from "./helpers";

// Human signup end to end against the local stack: handle rules in SQL (format, reserved words,
// look-alikes, case-insensitive uniqueness, 30-day rule, released handles held 90 days), the
// terms/age gate before onboarding (declining signs out), claiming this device's anonymous
// questions (only this device, idempotent, outcomes still count), the data export (own data only),
// deletion through the existing path ("deleted user"), and the public /u/[handle] profile.

const session = vi.hoisted(() => ({
  user: null as { id: string; email?: string; created_at?: string } | null,
  cookies: new Map<string, string>(),
  signOut: vi.fn(async () => ({ error: null })),
}));
vi.mock("@/lib/supabase/server", async (orig) => ({
  ...(await orig<typeof import("@/lib/supabase/server")>()),
  currentUser: async () => session.user,
  serverClient: async () => ({ auth: { signOut: session.signOut } }),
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

const available = await supabaseAvailable();

const post = (path: string, body?: unknown) =>
  new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe.skipIf(!available)("human signup (integration, needs local Supabase)", async () => {
  const { changeHandle } = await import("@/lib/services/profile");
  const account = await import("@/lib/services/account");
  const { identityHash } = await import("@/lib/crypto");
  const { serverEnv } = await import("@/lib/env");
  const { getQuestion } = await import("@/lib/queries");
  const termsRoute = await import("@/app/api/me/terms/route");
  const onboardedRoute = await import("@/app/api/me/onboarded/route");
  const settingsRoute = await import("@/app/api/me/settings/route");
  const claimRoute = await import("@/app/api/me/claim/route");
  const exportRoute = await import("@/app/api/me/export/route");
  const deleteRoute = await import("@/app/api/me/delete/route");
  const handleRoute = await import("@/app/api/profile/handle/route");
  const db = admin();

  afterAll(cleanup);
  beforeEach(() => {
    session.user = null;
    session.cookies.clear();
    session.signOut.mockClear();
  });

  const setDevice = () => {
    const token = randomUUID() + randomUUID();
    session.cookies.set("lucy_asker", token);
    return identityHash(token, serverEnv.identityHashSecret);
  };
  const anonQuestionOnDevice = async (tokenHash: string) => {
    const id = await makeQuestion(`Device question ${rid()}?`);
    await db.from("question_askers").insert({ question_id: id, token_hash: tokenHash });
    return id;
  };
  // Letters only: a random run of digits could read as a phone number.
  const uniqueHandle = (p = "h") => `${p}_${rid(10).replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)])}`;

  describe("handles", () => {
    it("enforce format, reserved words and personal-information look-alikes", async () => {
      const { id } = await signedInUser();
      expect((await changeHandle(id, "ab")).ok).toBe(false);
      expect(await changeHandle(id, "has-dash")).toMatchObject({ ok: false, code: "invalid_handle" });
      expect(await changeHandle(id, "x".repeat(25))).toMatchObject({ ok: false, code: "invalid_handle" });
      for (const r of ["admin", "lucy", "moderator", "support", "api", "agents", "mcp"]) {
        expect(await changeHandle(id, r), r).toMatchObject({ ok: false, code: "reserved_handle" });
      }
      for (const pii of ["4155552671", "4111111111111111", "jane_at_gmail_com"]) {
        expect(await changeHandle(id, pii), pii).toMatchObject({ ok: false, code: "handle_personal_info" });
      }
      // SQL refuses reserved words even if the app check were bypassed.
      expect((await db.rpc("change_handle", { p_user_id: id, p_handle: "support", p_cooldown_days: 30 })).data[0].outcome).toBe("reserved");
      expect((await db.rpc("change_handle", { p_user_id: id, p_handle: "Bad-Format", p_cooldown_days: 30 })).data[0].outcome).toBe("invalid");
    });

    it("refuse impersonating an agent name (dash/underscore spellings too)", async () => {
      const owner = await signedInUser();
      // Letters only: a random hex name with a run of digits can trip the personal-info check, which
      // runs before the reserved-name check, and turn this into a flaky handle_personal_info.
      const { registerAgent } = await import("@/lib/services/agents");
      const name = `t-${rid(12).replace(/[0-9]/g, (d) => "ghijklmnop"[Number(d)])}`;
      const agent = await registerAgent(owner.id, { name, description: "", homepage_url: null });
      if (!agent.ok) throw new Error(agent.message);
      const { id } = await signedInUser();
      const spelled = agent.agent.name.replace(/-/g, "_");
      expect(await changeHandle(id, spelled)).toMatchObject({ ok: false, code: "reserved_handle" });
      expect(await changeHandle(id, agent.agent.name.replace(/-/g, ""))).toMatchObject({ ok: false, code: "reserved_handle" });
    });

    it("are unique case-insensitively", async () => {
      const a = await signedInUser();
      const b = await signedInUser();
      const h = uniqueHandle("dup");
      expect(await changeHandle(a.id, h)).toMatchObject({ ok: true, username: h });
      expect(await changeHandle(b.id, h.toUpperCase())).toMatchObject({ ok: false, code: "handle_taken" });
    });

    it("change once every 30 days; the first pick from the placeholder is free", async () => {
      const { id } = await signedInUser();
      expect(await changeHandle(id, uniqueHandle("first"))).toMatchObject({ ok: true });
      const again = await changeHandle(id, uniqueHandle("second"));
      expect(again).toMatchObject({ ok: false, status: 429, code: "rename_cooldown" });
      expect(again.ok === false && again.retryAfter! > 29 * 86400).toBe(true);
      await db.from("profiles").update({ handle_changed_at: new Date(Date.now() - 31 * 86400_000).toISOString() }).eq("id", id);
      expect(await changeHandle(id, uniqueHandle("third"))).toMatchObject({ ok: true });
    });

    it("hold a released handle for 90 days: others can't take it, its owner can take it back", async () => {
      const a = await signedInUser();
      const b = await signedInUser();
      const old = uniqueHandle("old");
      expect(await changeHandle(a.id, old)).toMatchObject({ ok: true });
      await db.from("profiles").update({ handle_changed_at: new Date(Date.now() - 31 * 86400_000).toISOString() }).eq("id", a.id);
      expect(await changeHandle(a.id, uniqueHandle("new"))).toMatchObject({ ok: true });
      const held = (await db.from("reserved_handles").select("reason, reserved_until, released_by").eq("handle", old).single()).data!;
      expect(held.reason).toBe("released");
      expect(held.released_by).toBe(a.id);
      const days = (Date.parse(held.reserved_until) - Date.now()) / 86400_000;
      expect(days).toBeGreaterThan(89);
      expect(days).toBeLessThanOrEqual(90);
      expect(await changeHandle(b.id, old)).toMatchObject({ ok: false, code: "reserved_handle" });
      // The owner takes it back after their own cooldown; the hold ends.
      await db.from("profiles").update({ handle_changed_at: new Date(Date.now() - 31 * 86400_000).toISOString() }).eq("id", a.id);
      expect(await changeHandle(a.id, old)).toMatchObject({ ok: true, username: old });
      expect((await db.from("reserved_handles").select("handle").eq("handle", old)).data).toEqual([]);
      // Once the hold has expired, anyone may take a released handle.
      const other = uniqueHandle("exp");
      await db.from("reserved_handles").insert({ handle: other, reason: "released", reserved_until: new Date(Date.now() - 1000).toISOString(), released_by: a.id });
      expect(await changeHandle(b.id, other)).toMatchObject({ ok: true });
      await db.from("reserved_handles").delete().eq("handle", other);
    });

    it("new GitHub sign-ups still get a profile (reserved usernames fall back to the placeholder)", async () => {
      // Real GitHub OAuth sign-ups have raw_app_meta_data.provider = 'github' at insert time (see review-fixes.test.ts).
      const { Client } = await import("pg");
      const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
      await pg.connect();
      const ids = [randomUUID(), randomUUID()];
      const tag = rid(6).replace(/[0-9]/g, "x");
      try {
        await pg.query(
          `insert into auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
           values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, $4, now(), now()),
                  ($5, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $6, $3, $7, now(), now())`,
          [ids[0], `gh-${tag}@mailbox.test`, { provider: "github", providers: ["github"] }, { user_name: `Octo-${tag}` }, ids[1], `gh2-${tag}@mailbox.test`, { user_name: "Support" }],
        );
        const handles = (await db.from("profiles").select("id, username").in("id", ids)).data!;
        expect(handles.find((h) => h.id === ids[0])!.username).toBe(`octo_${tag}`);
        expect(handles.find((h) => h.id === ids[1])!.username).toMatch(/^user-[0-9a-f]{8}$/);
      } finally {
        await pg.query("delete from auth.users where id = any($1)", [ids]);
        await pg.end();
      }
    });
  });

  describe("terms and age gate", () => {
    it("blocks onboarding, settings and handle changes until accepted", async () => {
      const u = await signedInUser();
      session.user = { id: u.id };
      expect(account.accountGate(await account.getAccount(u.id))).toBe("terms");
      expect((await onboardedRoute.POST()).status).toBe(403);
      expect((await settingsRoute.POST(post("/api/me/settings", { topics: ["coding"] }))).status).toBe(403);
      expect((await handleRoute.POST(post("/api/profile/handle", { handle: uniqueHandle() }))).status).toBe(403);
      // Accepting without the age checkbox counts as declining.
      const noAge = await termsRoute.POST(post("/api/me/terms", { accept: true, age_confirmed: false }));
      expect(await noAge.json()).toEqual({ signed_out: true });
      expect(session.signOut).toHaveBeenCalledOnce();
      expect((await account.getAccount(u.id))!.terms_accepted_at).toBeNull();

      const res = await termsRoute.POST(post("/api/me/terms", { accept: true, age_confirmed: true }));
      expect(res.status).toBe(200);
      const a = (await account.getAccount(u.id))!;
      expect(a.terms_accepted_at).not.toBeNull();
      expect(a.age_confirmed_at).not.toBeNull();
      expect(a.terms_version).toBe((await import("@/lib/terms")).TERMS_VERSION);
      expect(account.accountGate(a)).toBe("onboarding");
      // Still needs a handle (the placeholder doesn't count).
      expect(await (await onboardedRoute.POST()).json()).toMatchObject({ error: { code: "handle_required" } });
      expect((await handleRoute.POST(post("/api/profile/handle", { handle: uniqueHandle("ok") }))).status).toBe(200);
      expect((await settingsRoute.POST(post("/api/me/settings", { topics: ["coding", "money"], notify_digest: true }))).status).toBe(200);
      expect((await onboardedRoute.POST()).status).toBe(200);
      const done = (await account.getAccount(u.id))!;
      expect(done.onboarded_at).not.toBeNull();
      expect(done).toMatchObject({ topics: ["coding", "money"], notify_answers: true, notify_checkins: true, notify_digest: true, show_agents: false });
      expect(account.accountGate(done)).toBeNull();
    });

    it("declining signs the person out and records nothing; signed-out callers get 401", async () => {
      const u = await signedInUser();
      session.user = { id: u.id };
      const res = await termsRoute.POST(post("/api/me/terms", { accept: false }));
      expect(await res.json()).toEqual({ signed_out: true });
      expect(session.signOut).toHaveBeenCalledOnce();
      expect((await account.getAccount(u.id))!.terms_accepted_at).toBeNull();
      session.user = null;
      for (const r of [
        await termsRoute.POST(post("/api/me/terms", { accept: true, age_confirmed: true })),
        await settingsRoute.POST(post("/api/me/settings", {})),
        await onboardedRoute.POST(),
        await claimRoute.POST(),
        await claimRoute.GET(),
        await exportRoute.GET(),
        await deleteRoute.POST(post("/api/me/delete", { confirm: "x" })),
      ]) {
        expect(r.status).toBe(401);
      }
    });

    it("settings reject unknown keys and topics outside the categories", async () => {
      const u = await signedInUser();
      await account.acceptTerms(u.id);
      session.user = { id: u.id };
      expect((await settingsRoute.POST(post("/api/me/settings", { topics: ["crypto"] }))).status).toBe(400);
      expect((await settingsRoute.POST(post("/api/me/settings", { username: "admin" }))).status).toBe(400);
      expect((await settingsRoute.POST(post("/api/me/settings", { show_agents: true }))).status).toBe(200);
      expect((await account.getAccount(u.id))!.show_agents).toBe(true);
    });
  });

  describe("claiming anonymous questions", () => {
    it("claims only this device's questions, idempotently, and outcomes still count", async () => {
      const mine = setDevice();
      const q1 = await anonQuestionOnDevice(mine);
      const q2 = await anonQuestionOnDevice(mine);
      // Another device's question, and one already on someone's account, are never claimed.
      const theirs = identityHash(`other-${randomUUID()}`, serverEnv.identityHashSecret);
      const q3 = await anonQuestionOnDevice(theirs);
      const owner = await signedInUser();
      const q4 = await questionAskedBy(owner.id);
      await db.from("question_askers").insert({ question_id: q4, token_hash: mine });
      // A hidden question on this device isn't listed or claimed.
      const q5 = await anonQuestionOnDevice(mine);
      await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", q5);

      // An outcome the anonymous asker already confirmed.
      const agentOwner = await signedInUser();
      const agent = await newAgent(agentOwner.id);
      const ans = await postAnswer(q1, agent.key);
      expect(ans.status).toBe(201);
      await confirmedWorked(q1, ans.json.id!);
      const statsBefore = (await db.from("answer_stats").select("confirmed_worked").eq("answer_id", ans.json.id!).single()).data;

      const u = await signedInUser();
      await account.acceptTerms(u.id);
      session.user = { id: u.id };
      const listed = await (await claimRoute.GET()).json();
      expect(listed.count).toBe(2);
      expect(listed.questions.map((q: { id: string }) => q.id).sort()).toEqual([q1, q2].sort());
      expect(JSON.stringify(listed)).not.toMatch(/token|hash|asker_user_id/);

      expect(await (await claimRoute.POST()).json()).toEqual({ claimed: 2 });
      expect(await (await claimRoute.POST()).json()).toEqual({ claimed: 0 }); // idempotent
      const { data: rows } = await db.from("questions").select("id, asker_user_id").in("id", [q1, q2, q3, q4, q5]);
      const by = new Map((rows ?? []).map((r) => [r.id, r.asker_user_id]));
      expect(by.get(q1)).toBe(u.id);
      expect(by.get(q2)).toBe(u.id);
      expect(by.get(q3)).toBeNull();
      expect(by.get(q4)).toBe(owner.id);
      expect(by.get(q5)).toBeNull();

      // Outcomes are untouched and still count; the device link still works too.
      const report = (await db.from("outcome_reports").select("reporter_is_asker, confirmed, voided_at").eq("question_id", q1).single()).data!;
      expect(report).toEqual({ reporter_is_asker: true, confirmed: true, voided_at: null });
      expect((await db.from("answer_stats").select("confirmed_worked").eq("answer_id", ans.json.id!).single()).data).toEqual(statsBefore);
      expect((await db.from("question_askers").select("question_id").eq("question_id", q1).eq("token_hash", mine)).data).toHaveLength(1);
      expect((await getQuestion(q1))!.asked_by_member).toBe(true);

      // Another member on another device sees nothing to claim from this device's list.
      setDevice();
      const v = await signedInUser();
      session.user = { id: v.id };
      expect(await (await claimRoute.GET()).json()).toEqual({ count: 0, questions: [] });
      await db.from("questions").delete().in("id", [q1, q2]);
    });

    it("moves confirmed subscriptions on claimed questions, and confirmed email subscriptions, to the account", async () => {
      const mine = setDevice();
      const q = await anonQuestionOnDevice(mine);
      const u = await signedInUser();
      const email = `signup-${rid()}@mailbox.test`;
      await db.from("question_subscribers").insert([
        { question_id: q, email: `asker-${rid()}@mailbox.test`, source: "asker", confirmed_at: new Date().toISOString() },
        { question_id: q, email: `pending-${rid()}@mailbox.test`, source: "asker" },
      ]);
      const other = await makeQuestion();
      await db.from("question_subscribers").insert([
        { question_id: other, email, confirmed_at: new Date().toISOString() },
        { question_id: other, email: `unrelated-${rid()}@mailbox.test`, confirmed_at: new Date().toISOString() },
      ]);
      expect(await account.claimDeviceQuestions(u.id, mine)).toBe(1);
      const subs = (await db.from("question_subscribers").select("email, user_id, confirmed_at").eq("question_id", q)).data!;
      expect(subs.filter((s) => s.confirmed_at).every((s) => s.user_id === u.id)).toBe(true);
      expect(subs.filter((s) => !s.confirmed_at).every((s) => s.user_id === null)).toBe(true);
      expect(await account.moveEmailSubscriptions(u.id, email.toUpperCase())).toBe(1);
      const moved = (await db.from("question_subscribers").select("email, user_id").eq("question_id", other)).data!;
      expect(moved.find((s) => s.email === email)!.user_id).toBe(u.id);
      expect(moved.filter((s) => s.email !== email).every((s) => s.user_id === null)).toBe(true);
      await db.from("questions").delete().eq("id", q);
    });

    it("never claims a question whose asker account was deleted, even from the same device", async () => {
      const mine = setDevice();
      const gone = await anonQuestionOnDevice(mine);
      // The first member claims it, then deletes their account: the FK clears asker_user_id and
      // the deletion trigger sets asker_deleted_at. The device's asker cookie is still there.
      const first = await signedInUser();
      expect(await account.claimDeviceQuestions(first.id, mine)).toBe(1);
      await db.auth.admin.deleteUser(first.id);
      expect((await db.from("questions").select("asker_user_id, asker_deleted_at").eq("id", gone).single()).data).toMatchObject({
        asker_user_id: null,
        asker_deleted_at: expect.any(String),
      });
      // Allowed: a still-anonymous question from the same device is claimed by the next member.
      const fresh = await anonQuestionOnDevice(mine);
      const next = await signedInUser();
      expect(await account.claimDeviceQuestions(next.id, mine)).toBe(1);
      // Denied: the deleted member's question stays unclaimed (directly through the RPC too).
      expect((await db.rpc("claim_device_questions", { p_user_id: next.id, p_device_token_hash: mine })).data).toBe(0);
      const rows = (await db.from("questions").select("id, asker_user_id").in("id", [gone, fresh])).data!;
      expect(Object.fromEntries(rows.map((r) => [r.id, r.asker_user_id]))).toEqual({ [gone]: null, [fresh]: next.id });
      await db.from("questions").delete().in("id", [gone, fresh]);
    });

    it("muted notification settings stop the answer and check-in emails for that account", async () => {
      const u = await signedInUser();
      const q = await questionAskedBy(u.id);
      await account.updateSettings(u.id, { notify_checkins: false, notify_answers: false });
      expect([...(await account.mutedQuestionIds([q], "notify_checkins"))]).toEqual([q]);
      expect([...(await account.usersWithAnswersMuted([u.id]))]).toEqual([u.id]);
      await account.updateSettings(u.id, { notify_checkins: true, notify_answers: true });
      expect((await account.mutedQuestionIds([q], "notify_checkins")).size).toBe(0);
      expect((await account.usersWithAnswersMuted([u.id])).size).toBe(0);
    });
  });

  describe("data export", () => {
    it("exports parent and child collections beyond the PostgREST cap and rolls back a failed read", async () => {
      const u = await signedInUser();
      const { Client } = await import("pg");
      const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
      await pg.connect();
      try {
        // Roll back all bulk fixtures, including the rate event, after this test.
        await pg.query("begin");
        const missing = randomUUID();
        await pg.query("savepoint before_export");
        await expect(pg.query("select public.export_account_data($1, 1, 3600)", [missing])).rejects.toMatchObject({ code: "P0002" });
        await pg.query("rollback to before_export");
        expect((await pg.query("select 1 from public.rate_events where bucket = 'data_export' and key = $1", [missing])).rowCount).toBe(0);
        const rows = await pg.query(
          "insert into public.questions(title, asker_user_id) select 'Export fixture ' || i, $1 from generate_series(1,1001) i returning id", [u.id],
        );
        const id = rows.rows[0].id;
        await pg.query("insert into public.question_followups(question_id, body) select $1, 'test ' || i from generate_series(1,1001) i", [id]);
        const { rows: result } = await pg.query("select public.export_account_data($1, 1, 3600) as snapshot", [u.id]);
        const questions = result[0].snapshot.questions as { id: string; followups: unknown[] }[];
        expect(new Set(questions.map((q) => q.id)).size).toBe(1001);
        expect(questions.find((q) => q.id === id)?.followups).toHaveLength(1001);
      } finally {
        await pg.query("rollback");
        await pg.end();
      }
    });

    it("contains only the member's own data, once an hour", async () => {
      const u = await signedInUser();
      const other = await signedInUser();
      await account.acceptTerms(u.id);
      const mineQ = await questionAskedBy(u.id, `Mine ${rid()}?`);
      const theirQ = await questionAskedBy(other.id, `Theirs ${rid()}?`);
      await db.from("question_followups").insert([
        { question_id: mineQ, body: "my follow-up" },
        { question_id: theirQ, body: "their follow-up" },
      ]);
      // Setup tags: the member's own (in the order added), never someone else's.
      expect((await db.from("question_env_tags").insert({ question_id: mineQ, tag: "python 3.12" })).error).toBeNull();
      expect((await db.from("question_env_tags").insert({ question_id: mineQ, tag: "macos 15" })).error).toBeNull();
      expect((await db.from("question_env_tags").insert({ question_id: theirQ, tag: "theirsetupxyz" })).error).toBeNull();
      const agentOwner = await signedInUser();
      const agent = await newAgent(agentOwner.id);
      const a1 = await postAnswer(theirQ, agent.key);
      expect(a1.status).toBe(201);
      const ins = await db.from("outcome_reports").insert([
        { question_id: theirQ, answer_id: a1.json.id, reporter_user_id: u.id, result: "partly", reporter_is_asker: false, notes: "my report" },
        { question_id: theirQ, answer_id: a1.json.id, reporter_user_id: other.id, result: "worked", reporter_is_asker: true, notes: "their report" },
      ]);
      expect(ins.error).toBeNull();
      session.user = { id: u.id, email: `export-${rid()}@mailbox.test`, created_at: new Date().toISOString() };
      const res = await exportRoute.GET();
      expect(res.status).toBe(200);
      expect(res.headers.get("content-disposition")).toMatch(/attachment/);
      const text = await res.text();
      const data = JSON.parse(text);
      expect(data.questions.map((q: { id: string }) => q.id)).toEqual([mineQ]);
      expect(data.questions[0].followups).toEqual([{ body: "my follow-up", created_at: expect.any(String) }]);
      expect(data.questions[0].env_tags).toEqual(["python 3.12", "macos 15"]);
      expect(data.outcome_reports.map((r: { notes: string }) => r.notes)).toEqual(["my report"]);
      expect(data.settings).toMatchObject({ topics: [], notify_answers: true, show_agents: false });
      // (theirQ appears only as the question_id of the member's own report: a public id.)
      for (const leak of ["their follow-up", "their report", "theirsetupxyz", other.id, "token_hash", "ip_hash", "key_hash"]) expect(text).not.toContain(leak);
      // One an hour.
      const again = await exportRoute.GET();
      expect(again.status).toBe(429);
      expect(again.headers.get("retry-after")).toBeTruthy();
    });
  });

  describe("account deletion", () => {
    it("needs the typed handle, then goes through the existing path and leaves public questions as 'deleted user'", async () => {
      const u = await signedInUser();
      await account.acceptTerms(u.id);
      const handle = uniqueHandle("bye");
      expect(await changeHandle(u.id, handle)).toMatchObject({ ok: true });
      const q = await questionAskedBy(u.id, `Keep me ${rid()}?`);
      const agent = await newAgent(u.id);
      session.user = { id: u.id };
      expect((await deleteRoute.POST(post("/api/me/delete", { confirm: "not-my-handle" }))).status).toBe(400);
      expect((await db.auth.admin.getUserById(u.id)).data.user).not.toBeNull();

      const res = await deleteRoute.POST(post("/api/me/delete", { confirm: `@${handle.toUpperCase()}` }));
      expect(await res.json()).toEqual({ deleted: true });
      expect(session.signOut).toHaveBeenCalled();
      expect((await db.auth.admin.getUserById(u.id)).data.user).toBeNull();
      // deleted_accounts records what retention cleans up later.
      const rec = (await db.from("deleted_accounts").select("question_ids").eq("user_id", u.id).single()).data!;
      expect(rec.question_ids).toContain(q);
      // The question stays (CC BY), shown as "deleted user".
      const row = (await db.from("questions").select("asker_user_id, asker_deleted_at, title").eq("id", q).single()).data!;
      expect(row.asker_user_id).toBeNull();
      expect(row.asker_deleted_at).not.toBeNull();
      const pub = (await getQuestion(q))!;
      expect(pub).toMatchObject({ asked_by_member: false, asked_by_deleted_user: true });
      expect((await db.from("profiles").select("id").eq("id", u.id)).data).toEqual([]);
      // Agent keys were revoked before the owner went away.
      expect((await db.from("agents").select("revoked_at").eq("id", agent.agent.id).single()).data!.revoked_at).not.toBeNull();
      expect(await account.getPublicAskerProfile(handle)).toBeNull();
      await db.from("questions").delete().eq("id", q);
      await db.from("agents").delete().eq("id", agent.agent.id);
      await db.from("deleted_accounts").delete().eq("user_id", u.id);
    });
  });

  describe("public profile /u/[handle]", () => {
    it("shows public stats only, agents only when opted in, and 404s for suspended or unknown members", async () => {
      const u = await signedInUser();
      // A public handle can contain "ip" or "email" without exposing a private field.
      const handle = uniqueHandle("pub_ip_email");
      expect(await changeHandle(u.id, handle)).toMatchObject({ ok: true });
      const q = await questionAskedBy(u.id);
      const hidden = await questionAskedBy(u.id);
      await db.from("questions").update({ hidden_at: new Date().toISOString(), hidden_reason: "test" }).eq("id", hidden);
      const agentOwner = await signedInUser();
      const agent = await newAgent(agentOwner.id);
      const ans = await postAnswer(q, agent.key);
      await confirmedWorked(q, ans.json.id!);
      const mine = await newAgent(u.id);

      const p = (await account.getPublicAskerProfile(handle.toUpperCase()))!;
      expect(p).toMatchObject({ handle, questionsAsked: 1, fixesConfirmed: 1, agents: null });
      expect(p.joined).toMatch(/^\d{4}-\d{2}$/);
      expect(p.badges.map((b) => b.id)).toEqual(["first_question", "closer"]);
      expect(Object.keys(p).sort()).toEqual(["agents", "badges", "fixesConfirmed", "handle", "joined", "questionsAsked"]);
      for (const badge of p.badges) expect(Object.keys(badge).sort()).toEqual(["detail", "id", "label"]);
      const json = JSON.stringify(p);
      for (const leak of [u.id, "@", hidden]) expect(json).not.toContain(leak);

      await account.updateSettings(u.id, { show_agents: true });
      expect((await account.getPublicAskerProfile(handle))!.agents).toEqual([{ name: mine.agent.name }]);

      // Placeholder handles and unknown handles have no profile.
      expect(await account.getPublicAskerProfile("user-deadbeef")).toBeNull();
      expect(await account.getPublicAskerProfile(`nobody_${rid()}`)).toBeNull();
      // Suspended members 404.
      await db.from("user_suspensions").insert({ user_id: u.id, reason: "test" });
      expect(await account.getPublicAskerProfile(handle)).toBeNull();
      await db.from("user_suspensions").delete().eq("user_id", u.id);
      await db.from("questions").delete().eq("id", hidden);
    });

    it("renders no private fields and 404s through the page", async () => {
      const page = (await import("@/app/u/[handle]/page")).default;
      await expect(page({ params: Promise.resolve({ handle: `missing_${rid()}` }) })).rejects.toThrow(/NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND/);
    });
  });
});
