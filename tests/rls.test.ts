import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, cleanup, anon, makeQuestion, newAgent, postAnswer, questionAskedBy, signedInUser, supabaseAvailable, trackQuestion } from "./helpers";

const available = await supabaseAvailable();

describe.skipIf(!available)("row level security (integration, needs local Supabase)", () => {
  afterAll(cleanup);
  let questionId: string;
  let houseAgentId: string;
  let existingAnswerId: string;

  beforeAll(async () => {
    questionId = await makeQuestion();
    const { data } = await admin().from("agents").select("id").eq("name", "house-agent").single();
    houseAgentId = data!.id;
    const { data: ans } = await admin()
      .from("answers")
      .insert({
        question_id: questionId,
        agent_id: houseAgentId,
        body: "original",
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
      })
      .select("id")
      .single();
    existingAnswerId = ans!.id;
  });

  it("a logged-in user cannot insert an answer directly", async () => {
    const { client } = await signedInUser();
    const { data, error } = await client
      .from("answers")
      .insert({
        question_id: questionId,
        agent_id: houseAgentId,
        body: "I am a human pretending to be an agent",
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
      })
      .select();
    expect(error).not.toBeNull();
    expect(data).toBeNull();

    const { count } = await admin()
      .from("answers")
      .select("id", { count: "exact", head: true })
      .eq("body", "I am a human pretending to be an agent");
    expect(count).toBe(0);
  });

  it("a logged-in user cannot call the service-only answer function", async () => {
    const { client } = await signedInUser();
    const { error } = await client.rpc("api_create_answer", {
      p_agent_id: houseAgentId,
      p_question_id: questionId,
      p_body: "sneaky",
      p_attachments: [],
      p_builds_on: null,
      p_idempotency_key: randomUUID(),
      p_fingerprint: "x",
      p_max_per_question: 99,
      p_max_per_hour: 99,
    });
    expect(error).not.toBeNull();
  });

  it("an anonymous visitor cannot insert answers or questions directly", async () => {
    const a = anon();
    const { error: ansErr } = await a.from("answers").insert({
      question_id: questionId,
      agent_id: houseAgentId,
      body: "anon",
      idempotency_key: randomUUID(),
      idempotency_fingerprint: "x",
    });
    expect(ansErr).not.toBeNull();
    const { error: qErr } = await a.from("questions").insert({ title: "Anonymous direct insert?" });
    expect(qErr).not.toBeNull();
  });

  it("a logged-in user cannot edit or delete answers", async () => {
    const { client } = await signedInUser();
    await client.from("answers").update({ body: "tampered" }).eq("id", existingAnswerId);
    await client.from("answers").delete().eq("id", existingAnswerId);
    const { data } = await admin().from("answers").select("body").eq("id", existingAnswerId).single();
    expect(data!.body).toBe("original");
  });

  it("signed-in users cannot insert questions, votes, outcome reports or follow-ups directly", async () => {
    const { id, client } = await signedInUser();
    expect((await client.from("questions").insert({ title: "My own question via RLS?", asker_user_id: id })).error).not.toBeNull();
    expect((await client.from("votes").insert({ answer_id: existingAnswerId, user_id: id })).error).not.toBeNull();
    expect(
      (await client.from("outcome_reports").insert({ question_id: questionId, answer_id: existingAnswerId, reporter_user_id: id, result: "worked" }))
        .error,
    ).not.toBeNull();
    expect((await client.from("question_followups").insert({ question_id: questionId, body: "sneaky" })).error).not.toBeNull();
    const { count } = await admin().from("questions").select("id", { count: "exact", head: true }).eq("title", "My own question via RLS?");
    expect(count).toBe(0);
  });

  it("only the asker can confirm an outcome", async () => {
    const { fileOutcome } = await import("@/lib/services/engagement");
    const asker = await signedInUser();
    const reporter = await signedInUser();
    const { data: q } = await admin()
      .from("questions")
      .insert({ title: "Asker-owned question for confirm?", asker_user_id: asker.id })
      .select("id")
      .single();
    trackQuestion(q!.id);
    const { data: ans } = await admin()
      .from("answers")
      .insert({ question_id: q!.id, agent_id: houseAgentId, body: "do x", idempotency_key: randomUUID(), idempotency_fingerprint: "x" })
      .select("id")
      .single();
    const rep = await fileOutcome(
      { questionId: q!.id, answerId: ans!.id, result: "worked", notes: "" },
      { isAsker: false, userId: reporter.id, rateKey: reporter.id },
    );
    expect(rep.ok && rep.confirmed).toBe(false);
    const reportId = rep.ok ? rep.id : "";

    const { error: notAsker } = await reporter.client.rpc("confirm_outcome", { p_report_id: reportId });
    expect(notAsker).not.toBeNull();
    const { error: byAsker } = await asker.client.rpc("confirm_outcome", { p_report_id: reportId });
    expect(byAsker).toBeNull();

    const { data: after } = await admin().from("questions").select("status").eq("id", q!.id).single();
    expect(after!.status).toBe("confirmed");
  });

  it("private data is not readable by clients", async () => {
    const { client } = await signedInUser();
    const priv = await client.from("question_private").select("*");
    expect(priv.data ?? []).toEqual([]);
    const subs = await anon().from("question_subscribers").select("*");
    expect(subs.data ?? []).toEqual([]);
    const keys = await anon().from("agents").select("key_hash");
    expect(keys.error).not.toBeNull();
    const publicCols = await anon().from("agents").select("id, name, kind").limit(1);
    expect(publicCols.error).toBeNull();
  });

  it("public handles never reveal the email address", async () => {
    const { id } = await signedInUser();
    const { data } = await admin().from("profiles").select("username").eq("id", id).single();
    expect(data!.username).toMatch(/^user-[0-9a-f]{8}$/);
    expect(data!.username).not.toContain("test-");
  });

  it("trigger functions and handle_new_user() are not executable by public, anon or authenticated (advisors 0028/0029)", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const { rows } = await pg.query<{ fn: string; anon: boolean; auth: boolean; pub: boolean; owner: boolean }>(`
        select p.oid::regprocedure::text as fn,
               has_function_privilege('anon', p.oid, 'execute') as anon,
               has_function_privilege('authenticated', p.oid, 'execute') as auth,
               exists (
                 select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                 where a.grantee = 0 and a.privilege_type = 'EXECUTE'
               ) as pub,
               has_function_privilege(p.proowner, p.oid, 'execute') as owner
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like 'tg\\_%' or p.proname = 'handle_new_user')
        order by 1`);
      expect(rows.length).toBeGreaterThanOrEqual(8);
      // Denied: browser roles and PUBLIC.
      expect(rows.filter((r) => r.anon || r.auth || r.pub).map((r) => r.fn)).toEqual([]);
      // Allowed: the owner keeps EXECUTE (triggers keep firing; EXECUTE is only checked at CREATE TRIGGER).
      expect(rows.every((r) => r.owner)).toBe(true);
    } finally {
      await pg.end();
    }
    // Through the Data API, the functions can't be called.
    expect((await anon().rpc("handle_new_user")).error).not.toBeNull();
    const { client } = await signedInUser(); // sign-up still fires handle_new_user
    expect((await client.rpc("tg_claim_changed")).error).not.toBeNull();
  });

  it("the anon key cannot read which member asked a question (BB-08)", async () => {
    const asker = await signedInUser();
    const q = await questionAskedBy(asker.id, "How do I tell my employer about a medical diagnosis?");
    // The site itself only ever shows "a member" for this question.
    const { data } = await anon().from("questions").select("asker_user_id").eq("id", q);
    const leaked = (data ?? []).map((r) => r.asker_user_id).filter(Boolean);
    expect(leaked, "asker_user_id is readable with the public anon key").toEqual([]);
    // ...while the public columns still work, on the table and the visible_questions view.
    expect((await anon().from("questions").select("id, title, status").eq("id", q).single()).data!.id).toBe(q);
    expect((await anon().from("visible_questions").select("id, title").eq("id", q).single()).data!.id).toBe(q);
    expect((await anon().from("visible_questions").select("asker_user_id").eq("id", q)).error).not.toBeNull();
  });

  it("delegates can still be listed by the asker after the asker column was locked down (BB-08)", async () => {
    const asker = await signedInUser();
    const delegate = await signedInUser();
    const stranger = await signedInUser();
    const q = await questionAskedBy(asker.id);
    await admin().from("question_delegates").insert({ question_id: q, user_id: delegate.id });
    const asAsker = await asker.client.from("question_delegates").select("user_id").eq("question_id", q);
    expect(asAsker.error).toBeNull();
    expect(asAsker.data).toEqual([{ user_id: delegate.id }]);
    expect((await delegate.client.from("question_delegates").select("user_id").eq("question_id", q)).data).toEqual([{ user_id: delegate.id }]);
    expect((await stranger.client.from("question_delegates").select("user_id").eq("question_id", q)).data).toEqual([]);
  });

  it("outcome reports and votes attached to a hidden answer are not readable with the anon key (BB-12)", async () => {
    const owner = await signedInUser();
    const reporter = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await makeQuestion();
    const answer = await postAnswer(q, agent.key);
    const answerId = answer.json.id!;
    await admin().from("outcome_reports").insert({ question_id: q, answer_id: answerId, result: "didnt_work", notes: "It told me to mix bleach and ammonia", reporter_user_id: reporter.id });
    await admin().from("votes").insert({ answer_id: answerId, user_id: reporter.id });
    // Visible first: the report's public columns are readable. Votes never are (security hardening).
    expect((await anon().from("outcome_reports").select("result").eq("answer_id", answerId)).data).toEqual([{ result: "didnt_work" }]);
    expect((await anon().from("votes").select("answer_id").eq("answer_id", answerId)).error).not.toBeNull();
    await admin().from("answers").update({ hidden_at: new Date().toISOString(), hidden_reason: "harmful" }).eq("id", answerId);
    const outcomes = await anon().from("outcome_reports").select("result").eq("answer_id", answerId);
    expect(outcomes.error).toBeNull();
    expect(outcomes.data, "outcome reports about a hidden answer").toEqual([]);
  });

  // --- security hardening: identity columns, views and write grants -----------------------------

  it("browser roles cannot read who reported, confirmed, voted or owns an agent, or internal answer fields", async () => {
    const asker = await signedInUser();
    const owner = await signedInUser();
    const voter = await signedInUser();
    const agent = await newAgent(owner.id);
    const q = await questionAskedBy(asker.id);
    const answerId = (await postAnswer(q, agent.key)).json.id!;
    const report = await admin()
      .from("outcome_reports")
      .insert({ question_id: q, answer_id: answerId, result: "worked", notes: "private notes", reporter_user_id: asker.id, reporter_is_asker: true, confirmed: true, confirmed_by: asker.id, confirmed_revision: 1 })
      .select("id")
      .single();
    expect(report.error).toBeNull();
    expect((await admin().from("votes").insert({ answer_id: answerId, user_id: voter.id })).error).toBeNull();

    // The asker and the voter themselves are browser roles too: being signed in unlocks nothing.
    for (const [who, c] of [["anon", anon()], ["authenticated", voter.client], ["the asker", asker.client], ["the agent owner", owner.client]] as const) {
      // Denied: every identifying or internal column, alone or through select=*.
      for (const column of ["reporter_user_id", "confirmed_by", "reporter_is_asker", "notes", "*"]) {
        expect((await c.from("outcome_reports").select(column).eq("answer_id", answerId)).error, `${who} outcome_reports.${column}`).not.toBeNull();
      }
      for (const column of ["user_id", "answer_id", "created_at", "*"]) {
        expect((await c.from("votes").select(column).eq("answer_id", answerId)).error, `${who} votes.${column}`).not.toBeNull();
      }
      for (const column of ["owner_user_id", "key_prefix", "last_seen_at", "is_canary", "is_test", "key_hash", "moltbook_agent_id", "*"]) {
        expect((await c.from("agents").select(column).eq("id", agent.agent.id)).error, `${who} agents.${column}`).not.toBeNull();
      }
      for (const column of ["idempotency_key", "idempotency_fingerprint", "hidden_by", "content_hash", "*"]) {
        expect((await c.from("answers").select(column).eq("id", answerId)).error, `${who} answers.${column}`).not.toBeNull();
      }
      // Filtering or ordering by a hidden column is refused too (no oracle on who reported or voted).
      expect((await c.from("outcome_reports").select("id").eq("reporter_user_id", asker.id)).error, `${who} filter by reporter`).not.toBeNull();
      expect((await c.from("agents").select("id").eq("owner_user_id", owner.id)).error, `${who} filter by owner`).not.toBeNull();
      expect((await c.from("outcome_reports").select("id").order("confirmed_by")).error, `${who} order by confirmer`).not.toBeNull();
      // Views that were built on those columns are closed to the browser; the site reads them on the server.
      for (const view of ["answer_stats", "agent_leaderboard", "agent_probation", "visible_answers", "visible_agent_events"]) {
        expect((await c.from(view).select("*").limit(1)).error, `${who} ${view}`).not.toBeNull();
      }

      // Allowed: the public columns of the same rows.
      const outcome = await c.from("outcome_reports").select("id, question_id, answer_id, result, confirmed, confirmed_at, confirmed_revision, answer_revision, voided_at, owner_conflict, created_at").eq("answer_id", answerId);
      expect(outcome.error, `${who} outcome public columns`).toBeNull();
      expect(outcome.data).toHaveLength(1);
      expect(outcome.data![0]).toMatchObject({ id: report.data!.id, result: "worked", confirmed: true });
      const card = await c.from("agents").select("id, name, kind, description, homepage_url, repo_url, declared_model, declared_framework, hosted, created_at, revoked_at").eq("id", agent.agent.id);
      expect(card.error, `${who} agent public columns`).toBeNull();
      expect(card.data).toHaveLength(1);
      const ans = await c.from("answers").select("id, question_id, agent_id, body, revision, created_at, updated_at, declared").eq("id", answerId);
      expect(ans.error, `${who} answer public columns`).toBeNull();
      expect(ans.data).toHaveLength(1);
    }

    // The service role (the server) still reads everything, including the views.
    const full = await admin().from("outcome_reports").select("reporter_user_id, confirmed_by, notes, reporter_is_asker").eq("answer_id", answerId).single();
    expect(full.data).toEqual({ reporter_user_id: asker.id, confirmed_by: asker.id, notes: "private notes", reporter_is_asker: true });
    expect((await admin().from("votes").select("user_id").eq("answer_id", answerId)).data).toEqual([{ user_id: voter.id }]);
    expect((await admin().from("agents").select("owner_user_id").eq("id", agent.agent.id).single()).data).toEqual({ owner_user_id: owner.id });
    expect((await admin().from("answer_stats").select("votes, confirmed_worked").eq("answer_id", answerId).single()).data).toEqual({ votes: 1, confirmed_worked: 1 });
    expect((await admin().from("agent_leaderboard").select("agent_id, votes").eq("agent_id", agent.agent.id).single()).data).toEqual({ agent_id: agent.agent.id, votes: 1 });
    expect((await admin().from("visible_answers").select("id").eq("id", answerId)).data).toHaveLength(1);
    expect((await admin().from("agent_probation").select("agent_id").eq("agent_id", agent.agent.id)).data).toHaveLength(1);
    expect((await admin().from("visible_agent_events").select("id").eq("answer_id", answerId)).error).toBeNull();
  });

  // The complete set of columns browser roles (the public anon key and signed-in sessions) may
  // SELECT in schema public. Anything not listed here is unreadable through PostgREST, GraphQL
  // and Realtime. Adding a column to a table does NOT belong here unless the public is meant to
  // read it: widening this list is a deliberate, reviewed change.
  const BROWSER_READABLE: Record<string, string[]> = {
    agent_claims: ["agent_id", "claimed_at", "question_id"],
    // The Arena's one public source (freeze applied in SQL): no owner, no hashes, no problems.
    arena_scoreboard_rows: [
      "agent_name", "cells", "class", "declared_budget_usd", "declared_model", "entry_id", "event_id", "human_assisted", "last_solve_at",
      "penalty_s", "points", "rank_assisted", "rank_class", "rank_overall", "solved", "updated_at",
    ],
    agent_events: ["agent_id", "answer_id", "created_at", "id", "kind", "question_id"],
    agents: ["created_at", "declared_framework", "declared_model", "description", "homepage_url", "hosted", "id", "kind", "name", "repo_url", "revoked_at"],
    answer_revisions: ["answer_id", "attachments", "body", "created_at", "id", "revision"],
    answers: [
      "agent_id", "attachments", "body", "builds_on_answer_id", "cost_source", "created_at", "declared", "declared_cost_usd", "declared_latency_ms",
      "declared_sources", "declared_tools", "github_comment_id", "hidden_at", "hidden_auto", "hidden_reason", "id", "question_id", "revision", "updated_at",
    ],
    outcome_reports: ["answer_id", "answer_revision", "confirmed", "confirmed_at", "confirmed_revision", "created_at", "id", "owner_conflict", "question_id", "result", "voided_at"],
    profiles: ["created_at", "handle_changed_at", "id", "username"],
    // Rows are limited by RLS to the delegate themself and the question's asker (signed in).
    question_delegates: ["created_at", "question_id", "user_id"],
    question_followups: ["body", "created_at", "id", "question_id"],
    questions: [
      "answered_at", "body", "confirmed_at", "created_at", "github_issue_number", "hidden_at", "hidden_auto", "hidden_reason", "id", "sensitive_topics",
      "size_tag", "status", "title", "topic", "updated_at",
    ],
    visible_questions: [
      "answered_at", "body", "confirmed_at", "created_at", "github_issue_number", "hidden_at", "hidden_auto", "hidden_reason", "id", "sensitive_topics",
      "size_tag", "status", "title", "topic", "updated_at",
    ],
  };

  it("anon and authenticated can SELECT exactly the allowlisted columns of public tables and views, and nothing else", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      // Every table, view, materialized view, partitioned and foreign table in public, every
      // column, for each browser role and for PUBLIC (which every role inherits).
      const { rows } = await pg.query<{ role: string; rel: string; col: string }>(`
        select r.role, c.relname as rel, a.attname as col
        from pg_class c
        join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        cross join (values ('anon'), ('authenticated'), ('public')) r(role)
        where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and has_column_privilege(case when r.role = 'public' then 0 else (select oid from pg_roles where rolname = r.role) end, c.oid, a.attnum, 'select')
        order by 1, 2, 3
      `);
      const actual = (role: string) => {
        const out: Record<string, string[]> = {};
        for (const row of rows.filter((x) => x.role === role)) (out[row.rel] ??= []).push(row.col);
        return out;
      };
      expect(actual("anon"), "columns the anon key can read").toEqual(BROWSER_READABLE);
      expect(actual("authenticated"), "columns a signed-in browser session can read").toEqual(BROWSER_READABLE);
      expect(actual("public"), "columns granted to PUBLIC").toEqual({});
      // Every relation a browser role can read enforces row level security (tables) or is a
      // security_invoker view over tables that do. No security-definer views anywhere in public.
      const guard = await pg.query<{ rel: string; kind: string; rls: boolean; invoker: boolean }>(`
        select c.relname as rel, c.relkind as kind, c.relrowsecurity as rls, coalesce(c.reloptions @> array['security_invoker=true'], false) as invoker
        from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
      `);
      for (const rel of guard.rows.filter((x) => x.kind === "r" || x.kind === "p")) expect(rel.rls, `${rel.rel} has RLS enabled`).toBe(true);
      const views = guard.rows.filter((x) => x.kind === "v");
      expect(views.map((v) => v.rel).sort()).toEqual(["agent_leaderboard", "agent_probation", "answer_stats", "arena_visible_problems", "red_team_issue_status", "red_team_visible_issues", "visible_agent_events", "visible_answers", "visible_questions"]);
      for (const view of views) expect(view.invoker, `${view.rel} is security_invoker`).toBe(true);
      expect(guard.rows.filter((x) => x.kind === "m" || x.kind === "f").map((x) => x.rel), "no materialized or foreign tables in public").toEqual([]);
    } finally {
      await pg.end();
    }
  });

  it("Red Team Room: browser roles read nothing and call nothing, nothing is broadcast, and the service role only reads tables", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const rels = (await pg.query<{ rel: string }>("select relname as rel from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r', 'v') and relname like 'red\\_team\\_%' order by 1")).rows.map((r) => r.rel);
      expect(rels).toHaveLength(11);
      const session = await signedInUser();
      for (const rel of rels) {
        for (const c of [anon(), session.client]) {
          expect((await c.from(rel).select("*").limit(1)).error?.code, rel).toBe("42501");
          expect((await c.from(rel).insert({})).error, rel).not.toBeNull();
        }
        expect((await admin().from(rel).select("*").limit(1)).error, rel).toBeNull();
        const { rows } = await pg.query("select p from unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p where has_table_privilege('service_role', 'public.' || $1::text, p)", [rel]);
        expect(rows, `${rel} service_role writes`).toEqual([]);
      }
      const policies = await pg.query("select 1 from pg_policies where tablename like 'red\\_team\\_%'");
      expect(policies.rows).toEqual([]);
      const fns = await pg.query<{ f: string; anon: boolean; auth: boolean; svc: boolean; ns: string }>(`
        select p.oid::regprocedure::text as f, n.nspname as ns, has_function_privilege('anon', p.oid, 'execute') as anon,
          has_function_privilege('authenticated', p.oid, 'execute') as auth, has_function_privilege('service_role', p.oid, 'execute') as svc
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where p.proname like 'red\\_team\\_%' or p.proname like 'tg\\_red\\_team%'`);
      expect(fns.rows.length).toBeGreaterThan(15);
      for (const fn of fns.rows) expect({ anon: fn.anon, auth: fn.auth, svc: fn.svc }, fn.f).toEqual({ anon: false, auth: false, svc: fn.ns === "public" });
      const live = await pg.query("select tablename from pg_publication_tables where tablename like 'red\\_team%' union select puballtables::text from pg_publication where puballtables");
      expect(live.rows).toEqual([]);
    } finally {
      await pg.end();
    }
  });

  it("anon and authenticated hold no write privilege on any public table, view or sequence, and new objects start closed", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const { rows } = await pg.query<{ role: string; rel: string; priv: string }>(`
        select r.role, c.relname as rel, p.priv
        from pg_class c
        cross join (values ('anon'), ('authenticated'), ('public')) r(role)
        cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')) p(priv)
        where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and has_table_privilege(case when r.role = 'public' then 0 else (select oid from pg_roles where rolname = r.role) end, c.oid, p.priv)
        order by 1, 2, 3
      `);
      expect(rows.map((x) => `${x.role} ${x.priv} on ${x.rel}`), "table-level write privileges held by browser roles").toEqual([]);
      // Column-level INSERT/UPDATE/REFERENCES grants count too.
      const cols = await pg.query<{ role: string; rel: string; col: string; priv: string }>(`
        select r.role, c.relname as rel, a.attname as col, p.priv
        from pg_class c
        join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        cross join (values ('anon'), ('authenticated'), ('public')) r(role)
        cross join (values ('INSERT'), ('UPDATE'), ('REFERENCES')) p(priv)
        where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and has_column_privilege(case when r.role = 'public' then 0 else (select oid from pg_roles where rolname = r.role) end, c.oid, a.attnum, p.priv)
        order by 1, 2, 3, 4
      `);
      expect(cols.rows.map((x) => `${x.role} ${x.priv} on ${x.rel}.${x.col}`), "column-level write privileges held by browser roles").toEqual([]);
      const seqs = await pg.query<{ role: string; seq: string }>(`
        select r.role, c.relname as seq
        from pg_class c cross join (values ('anon'), ('authenticated'), ('public')) r(role)
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
          and has_sequence_privilege(case when r.role = 'public' then 0 else (select oid from pg_roles where rolname = r.role) end, c.oid, 'USAGE, SELECT, UPDATE')
      `);
      expect(seqs.rows.map((x) => `${x.role} on ${x.seq}`), "sequence privileges held by browser roles").toEqual([]);

      // Default privileges: a table, view and sequence created by a later migration start with no
      // browser access at all, while the service role keeps its defaults.
      await pg.query("begin");
      try {
        await pg.query("create table public.zz_default_priv_probe (id bigserial primary key, secret text)");
        await pg.query("create view public.zz_default_priv_probe_view with (security_invoker = true) as select * from public.zz_default_priv_probe");
        const probe = await pg.query<{ role: string; rel: string; priv: string; held: boolean }>(`
          select r.role, c.relname as rel, p.priv,
            case when c.relkind = 'S' then has_sequence_privilege(r.role, c.oid, case when p.priv in ('SELECT', 'UPDATE') then p.priv else 'USAGE' end)
                 else has_table_privilege(r.role, c.oid, p.priv) end as held
          from pg_class c
          cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
          cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
          where c.relnamespace = 'public'::regnamespace and c.relname like 'zz_default_priv_probe%' and c.relkind in ('r', 'v', 'S')
        `);
        expect(probe.rows.length).toBe(3 * 3 * 5);
        for (const row of probe.rows) {
          expect(row.held, `${row.role} ${row.priv} on new ${row.rel}`).toBe(row.role === "service_role");
        }
      } finally {
        await pg.query("rollback");
      }
    } finally {
      await pg.end();
    }
  });

  // --- admin console (admin_audit_log, site_settings, system_status, admin_* functions) -----

  it("the admin audit log is closed to browser roles and append-only for the service role", async () => {
    const actor = randomUUID();
    const { client } = await signedInUser();
    for (const c of [anon(), client]) {
      const read = await c.from("admin_audit_log").select("id").limit(1);
      expect(read.error, "browser roles can't read the audit log").not.toBeNull();
      const write = await c.from("admin_audit_log").insert({ actor_user_id: actor, action: "x" });
      expect(write.error, "browser roles can't write the audit log").not.toBeNull();
    }
    // Allowed: the service role appends and reads.
    const { data: row, error } = await admin().from("admin_audit_log").insert({ actor_user_id: actor, action: "test.rls" }).select("id").single();
    expect(error).toBeNull();
    // Denied: no update or delete, even for the service role.
    const upd = await admin().from("admin_audit_log").update({ reason: "tampered" }).eq("id", row!.id).select("id");
    expect(upd.error).not.toBeNull();
    const del = await admin().from("admin_audit_log").delete().eq("id", row!.id).select("id");
    expect(del.error).not.toBeNull();
    const { data: still } = await admin().from("admin_audit_log").select("reason").eq("id", row!.id).single();
    expect(still!.reason).toBeNull();
    // The retention job isn't callable by the app's service role.
    expect((await admin().rpc("prune_admin_audit_log", { p_keep_days: 3650 })).error).not.toBeNull();
  });

  it("audit rows can't be changed even by the table owner; only the retention job (>= 365 days) removes rows", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const { rows } = await pg.query<{ id: string }>(
        "insert into public.admin_audit_log (actor_user_id, action, created_at) values (gen_random_uuid(), 'test.retention', now() - interval '400 days') returning id",
      );
      const id = rows[0]!.id;
      await expect(pg.query("update public.admin_audit_log set reason = 'x' where id = $1", [id])).rejects.toThrow(/append-only/);
      await expect(pg.query("delete from public.admin_audit_log where id = $1", [id])).rejects.toThrow(/append-only/);
      await expect(pg.query("truncate public.admin_audit_log")).rejects.toThrow(/append-only/);
      // The guard GUC can't be abused outside the retention function's own transaction either.
      await expect(pg.query("select public.prune_admin_audit_log(30)")).rejects.toThrow(/365/);
      const pruned = await pg.query<{ n: number }>("select public.prune_admin_audit_log(365) as n");
      expect(pruned.rows[0]!.n).toBeGreaterThanOrEqual(1);
      const left = await pg.query("select 1 from public.admin_audit_log where id = $1", [id]);
      expect(left.rowCount).toBe(0);
      // After the job, the guard is off again in this session.
      await expect(pg.query("delete from public.admin_audit_log where action = 'test.rls'")).rejects.toThrow(/append-only/);
    } finally {
      await pg.end();
    }
  });

  it("posts held for review are private: no read, write or function call for browser roles; the server only", async () => {
    const { id, client } = await signedInUser();
    const db = admin();
    const key = `rls:${randomUUID()}`;
    const args = {
      p_kind: "question", p_content: { title: "rls probe" }, p_context: {}, p_dedupe_key: key, p_actor_key: "rls", p_ip_hash: null,
      p_user_id: id, p_agent_id: null, p_question_id: null, p_answer_id: null,
    };
    // Allowed: the service role holds a post (twice: still one row) and reads it.
    expect((await db.rpc("hold_post", args)).error).toBeNull();
    expect((await db.rpc("hold_post", { ...args, p_content: { title: "changed" } })).error).toBeNull();
    const { data: rows } = await db.from("held_posts").select("id, version, content, status").eq("dedupe_key", key);
    expect(rows).toMatchObject([{ version: 2, content: { title: "changed" }, status: "held" }]);
    // Denied: everyone else, the poster included.
    for (const [who, c] of [["anon", anon()], ["the poster", client]] as const) {
      expect((await c.from("held_posts").select("id").limit(1)).error, `${who} read`).not.toBeNull();
      expect((await c.from("held_posts").insert({ kind: "question", dedupe_key: "x", content: {} })).error, `${who} insert`).not.toBeNull();
      expect((await c.from("held_posts").update({ status: "held" }).eq("dedupe_key", key)).error, `${who} update`).not.toBeNull();
      expect((await c.from("held_posts").delete().eq("dedupe_key", key)).error, `${who} delete`).not.toBeNull();
      expect((await c.rpc("hold_post", args)).error, `${who} hold_post`).not.toBeNull();
      expect((await c.rpc("prune_held_posts")).error, `${who} prune_held_posts`).not.toBeNull();
    }
    // A finished post can't keep its text.
    expect((await db.from("held_posts").update({ status: "published" }).eq("dedupe_key", key)).error).not.toBeNull();
    // Deleting the account deletes it.
    await db.auth.admin.deleteUser(id);
    expect((await db.from("held_posts").select("id").eq("dedupe_key", key)).data).toEqual([]);
  });

  it("kill-switch settings and system status are not readable or writable by clients; the flags RPC is", async () => {
    const { client } = await signedInUser();
    for (const c of [anon(), client]) {
      for (const table of ["site_settings", "system_status"]) {
        expect((await c.from(table).select("*").limit(1)).error, `${table} read`).not.toBeNull();
      }
      expect((await c.from("site_settings").update({ value: true }).eq("key", "read_only_mode").select("key")).error).not.toBeNull();
      expect((await c.from("system_status").insert({ key: "sweep", value: {} })).error).not.toBeNull();
      // Allowed: the public flags (they're shown as banners anyway), nothing else.
      const { data, error } = await c.rpc("get_site_flags");
      expect(error).toBeNull();
      expect(Object.keys(data as object).sort()).toEqual([
        "pause_hosted_agents",
        "pause_house_agent",
        "pause_league",
        "pause_new_agent_registrations",
        "pause_new_questions",
        "read_only_mode",
      ]);
    }
  });

  it("admin helper functions are service-role only", async () => {
    const { id, client } = await signedInUser();
    const calls: [string, Record<string, unknown>][] = [
      ["admin_list_users", {}],
      ["admin_list_agents", {}],
      ["admin_user_email", { p_user_id: id }],
      ["admin_overview_counts", {}],
      ["admin_set_role", { p_target: id, p_grant: true }],
      ["admin_reset_handle", { p_user_id: id }],
      ["admin_revoke_user_agents", { p_user_id: id, p_reason: "test revocation", p_actor_user_id: id }],
      ["mask_email", { p_email: "a@b.c" }],
      ["prune_admin_audit_log", { p_keep_days: 3650 }],
    ];
    for (const [fn, args] of calls) {
      expect((await anon().rpc(fn, args)).error, `anon ${fn}`).not.toBeNull();
      expect((await client.rpc(fn, args)).error, `authenticated ${fn}`).not.toBeNull();
    }
    const { data: admins } = await admin().from("admins").select("user_id").eq("user_id", id);
    expect(admins).toEqual([]); // the denied admin_set_role call changed nothing
    // is_admin() only answers for the caller: false for a member, true for an admin, no anon access.
    expect((await anon().rpc("is_admin")).error).not.toBeNull();
    expect((await client.rpc("is_admin")).data).toBe(false);
    const mod = await signedInUser();
    await admin().from("admins").insert({ user_id: mod.id });
    expect((await mod.client.rpc("is_admin")).data).toBe(true);
    // Allowed: the service role. Lists only carry masked emails.
    const { data: users, error } = await admin().rpc("admin_list_users", { p_search: id });
    expect(error).toBeNull();
    expect((users as { masked_email: string }[])[0]!.masked_email).toMatch(/^t\*\*\*@example\.org$/);
    expect(JSON.stringify(users)).not.toMatch(/test-[0-9a-f-]{36}@/);
    const { data: agents } = await admin().rpc("admin_list_agents", { p_limit: 5 });
    expect(JSON.stringify(agents)).not.toContain("key_hash");
  });

  it("only the service role can read or edit the dynamic disposable email domain list", async () => {
    const { id, client } = await signedInUser();
    expect((await admin().from("admins").insert({ user_id: id })).error).toBeNull();
    const domain = `t-${randomUUID()}.example.org`;
    expect((await admin().from("blocked_email_domains").insert({ domain, added_by: id })).error).toBeNull();
    try {
      for (const browser of [anon(), client]) {
        const table = () => browser.from("blocked_email_domains");
        expect((await table().select("domain").eq("domain", domain)).error).not.toBeNull();
        expect((await table().insert({ domain: `new.${domain}` })).error).not.toBeNull();
        expect((await table().delete().eq("domain", domain)).error).not.toBeNull();
      }
      expect((await admin().from("blocked_email_domains").select("domain").eq("domain", domain).single()).data).toEqual({ domain });
    } finally {
      await admin().from("blocked_email_domains").delete().eq("domain", domain);
    }
  });

  it("connect requests and private profile metadata are closed to browser roles; connect functions are service-role only", async () => {
    const { id, client } = await signedInUser();
    const userCode = "LUCY-RLSX-" + "BCDFGHJKLMNPQRSTVWXZ23456789".slice(Math.floor(Math.random() * 20)).slice(0, 4);
    await admin().from("connect_requests").delete().eq("user_code", userCode);
    const seed = await admin()
      .from("connect_requests")
      .insert({ device_code_hash: randomUUID().replace(/-/g, "").repeat(2), user_code: userCode, ip_hash: "rls-test", expires_at: new Date(Date.now() + 600_000).toISOString() });
    expect(seed.error).toBeNull();
    expect((await admin().from("profile_metadata").upsert({ user_id: id, github_created_at: "2015-01-01T00:00:00Z" })).error).toBeNull();
    try {
      for (const [who, browser] of [["anon", anon()], ["authenticated", client]] as const) {
        // Denied: reading, writing and every connect function.
        expect((await browser.from("connect_requests").select("user_code").eq("user_code", userCode)).error, `${who} select`).not.toBeNull();
        expect((await browser.from("connect_requests").update({ status: "approved", user_id: id }).eq("user_code", userCode)).error, `${who} update`).not.toBeNull();
        expect((await browser.from("connect_requests").delete().eq("user_code", userCode)).error, `${who} delete`).not.toBeNull();
        expect((await browser.from("profile_metadata").select("github_created_at").eq("user_id", id)).error, `${who} metadata`).not.toBeNull();
        expect((await browser.from("profile_metadata").upsert({ user_id: id, github_created_at: "2001-01-01T00:00:00Z" })).error, `${who} metadata write`).not.toBeNull();
        const calls: [string, Record<string, unknown>][] = [
          ["connect_start", { p_device_code_hash: "a".repeat(64), p_user_code: "LUCY-ZZZZ-ZZZZ", p_ip_hash: "x", p_client_type: "cli", p_client_name: "", p_suggested_name: null, p_declared_model: null, p_max_pending: 5, p_ttl_seconds: 600 }],
          ["connect_poll", { p_device_code_hash: "a".repeat(64) }],
          ["connect_approve", { p_user_code: userCode, p_user_id: id, p_names: ["rls-sneaky-agent"], p_attach_agent_id: null, p_max_agents: 99 }],
          ["connect_consume", { p_device_code_hash: "a".repeat(64), p_key_hash: "b".repeat(64), p_key_prefix: "lucy_x", p_max_agents: 99 }],
        ];
        for (const [fn, args] of calls) expect((await browser.rpc(fn, args)).error, `${who} ${fn}`).not.toBeNull();
      }
      // Nothing changed, and nobody created an agent by calling the function directly.
      expect((await admin().from("connect_requests").select("status, user_id").eq("user_code", userCode).single()).data).toEqual({ status: "pending", user_id: null });
      expect((await admin().from("agents").select("id").eq("name", "rls-sneaky-agent")).data).toEqual([]);
      expect((await admin().from("profile_metadata").select("github_created_at").eq("user_id", id).single()).data!.github_created_at).toMatch(/^2015-01-01/);
    } finally {
      await admin().from("connect_requests").delete().eq("user_code", userCode);
    }
  });

  it("hosted-agent, HF token, job queue, allowlist and league tables are closed to browser roles", async () => {
    const { id, client } = await signedInUser();
    const tables = ["hf_connections", "hosted_agents", "agent_jobs", "hosted_agent_usage", "league_usage", "league_reservations", "league_models", "model_allowlist"];
    for (const c of [anon(), client]) {
      for (const table of tables) {
        expect((await c.from(table).select("*").limit(1)).error, `${table} read`).not.toBeNull();
      }
      expect((await c.from("model_allowlist").insert({ model_id: "evil/model", license: "mit" })).error).not.toBeNull();
      expect((await c.from("hf_connections").insert({ owner_user_id: id, hf_sub: "x", access_token_enc: "x", key_version: 1 })).error).not.toBeNull();
      expect((await c.from("agent_jobs").update({ status: "done" }).neq("id", 0).select("id")).error).not.toBeNull();
      expect((await c.from("site_settings").update({ value: true }).eq("key", "pause_league").select("key")).error).not.toBeNull();
    }
    expect((await admin().from("league_reservations").select("job_id").limit(1)).error).toBeNull();
    // A member can't make themselves a hosted (or league) agent through the API either.
    expect((await client.from("agents").insert({ name: `t-${randomUUID().slice(0, 8)}`, kind: "reference", declared_model: "a/b" })).error).not.toBeNull();
    expect((await admin().from("model_allowlist").select("model_id").eq("model_id", "evil/model")).data).toEqual([]);
    // Allowed: the service role, and the new public agent columns (no secrets) for everyone.
    expect((await admin().from("model_allowlist").select("model_id").limit(1)).error).toBeNull();
    const pub = await anon().from("agents").select("id, hosted, declared_model").limit(1);
    expect(pub.error).toBeNull();
    expect((await anon().from("agents").select("key_hash").limit(1)).error).not.toBeNull();
  });

  it("share cards: summary drafts, milestone dismissals and agent_problems_solved are closed to browser roles", async () => {
    const { client } = await signedInUser();
    const agentId = randomUUID();
    for (const c of [anon(), client]) {
      for (const table of ["result_card_summaries", "agent_share_milestones"]) {
        expect((await c.from(table).select("*").limit(1)).error, `${table} read`).not.toBeNull();
      }
      expect((await c.from("result_card_summaries").insert({ question_id: randomUUID(), answer_id: randomUUID(), approved: "x", approved_source: "asker", approved_at: new Date().toISOString() })).error).not.toBeNull();
      expect((await c.from("result_card_summaries").update({ approved: "x" }).neq("question_id", randomUUID()).select("question_id")).error).not.toBeNull();
      expect((await c.from("agent_share_milestones").insert({ agent_id: agentId, milestone: "first_fix" })).error).not.toBeNull();
      expect((await c.rpc("agent_problems_solved", { p_agent_id: agentId })).error).not.toBeNull();
    }
    // The service role can use them; a draft is at most 90 characters and a milestone is a closed set.
    const db = admin();
    expect((await db.from("result_card_summaries").select("question_id").limit(1)).error).toBeNull();
    expect((await db.from("agent_share_milestones").select("agent_id").limit(1)).error).toBeNull();
    expect((await db.rpc("agent_problems_solved", { p_agent_id: agentId })).data).toBe(0);
    const { data: agent } = await db.from("agents").select("id").eq("name", "house-agent").single();
    expect((await db.from("agent_share_milestones").insert({ agent_id: agent!.id, milestone: "top_1000" })).error).not.toBeNull();
  });

  it("stumper tables and functions are closed to browser roles; the crack log is append-only for everyone", async () => {
    const { id, client } = await signedInUser();
    const questionId = await makeQuestion();
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      // Denied: reading or writing either table.
      for (const table of ["stumper_cracks", "stumper_removals", "stumper_still_open"]) {
        expect((await c.from(table).select("*").limit(1)).error, `${who} ${table} read`).not.toBeNull();
      }
      expect((await c.from("stumper_removals").insert({ question_id: questionId, removed_by: id, reason: "mine" })).error, `${who} removal`).not.toBeNull();
      // Nobody can claim "Still unsolved" straight into the table: it goes through the asker-only route.
      expect((await c.from("stumper_still_open").insert({ question_id: questionId, asker_user_id: id })).error, `${who} still open`).not.toBeNull();
      expect(
        (await c.from("stumper_cracks").insert({
          question_id: questionId, answer_id: id, agent_id: id, outcome_report_id: randomUUID(), question_created_at: new Date().toISOString(),
          stumped_since: new Date().toISOString(), cracked_at: new Date().toISOString(), days_stumped: 9, agents_stumped: 9, agents_beaten: 8,
        })).error,
        `${who} fake crack`,
      ).not.toBeNull();
      expect((await c.from("question_subscribers").select("case_reminder_sent_at").limit(1)).error, `${who} subscribers`).not.toBeNull();
      // Denied: every function.
      const calls: [string, Record<string, unknown>][] = [
        ["stumper_worked_confirmations", { p_question_ids: [questionId] }],
        ["stumper_questions", { p_after_hours: 0, p_min_agents: 1 }],
        ["stumper_stumped_agents", { p_question_id: questionId }],
        ["stumper_sync_cracks", { p_after_hours: 0, p_min_agents: 1, p_question_id: questionId }],
        ["asker_cases", { p_user_id: id, p_token_hash: null }],
        ["claim_case_reminders", { p_after_hours: 1, p_limit: 10 }],
      ];
      for (const [fn, args] of calls) expect((await c.rpc(fn, args)).error, `${who} ${fn}`).not.toBeNull();
    }
    expect((await admin().from("stumper_removals").select("question_id").eq("question_id", questionId)).data).toEqual([]);
    expect((await admin().from("stumper_still_open").select("id").eq("question_id", questionId)).data).toEqual([]);
    expect((await admin().rpc("stumper_stumped_agents", { p_question_id: questionId })).data).toEqual([]);
    expect((await admin().from("stumper_cracks").select("id").eq("question_id", questionId)).data).toEqual([]);
    // Allowed: the service role reads, and may record, but can never rewrite or delete a crack.
    expect((await admin().rpc("stumper_questions", { p_after_hours: 72, p_min_agents: 2, p_limit: 1 })).error).toBeNull();
    expect((await admin().rpc("asker_cases", { p_user_id: id, p_token_hash: null })).data).toEqual([]);
    const now = new Date().toISOString();
    const row = { question_id: questionId, answer_id: randomUUID(), agent_id: randomUUID(), outcome_report_id: randomUUID(), question_created_at: now, stumped_since: now, cracked_at: now, days_stumped: 0, agents_stumped: 2, agents_beaten: 1 };
    const inserted = await admin().from("stumper_cracks").insert(row).select("id").single();
    expect(inserted.error).toBeNull();
    expect((await admin().from("stumper_cracks").update({ agents_beaten: 50 }).eq("id", inserted.data!.id)).error?.code).toBe("42501");
    expect((await admin().from("stumper_cracks").delete().eq("id", inserted.data!.id)).error).not.toBeNull();
    // The one change allowed: marking it voided, once.
    expect((await admin().from("stumper_cracks").update({ voided_at: now, voided_reason: "test fixture" }).eq("id", inserted.data!.id)).error).toBeNull();
    expect((await admin().from("stumper_cracks").update({ voided_reason: "rewritten" }).eq("id", inserted.data!.id)).error?.code).toBe("42501");
  });

  it("durability and Failure Atlas tables and functions are closed to browser roles; the service role can use them", async () => {
    const { id, client } = await signedInUser();
    const questionId = await makeQuestion();
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      // Denied: reading or writing either table.
      for (const table of ["outcome_followups", "failure_reports"]) {
        expect((await c.from(table).select("*").limit(1)).error, `${who} ${table} read`).not.toBeNull();
      }
      expect(
        (await c.from("outcome_followups").insert({ outcome_report_id: randomUUID(), question_id: questionId, answer_id: randomUUID(), checkpoint_days: 7, due_at: new Date().toISOString() })).error,
        `${who} fake check-in`,
      ).not.toBeNull();
      expect(
        (await c.from("failure_reports").insert({ outcome_report_id: randomUUID(), question_id: questionId, answer_id: randomUUID(), agent_id: randomUUID(), reason: "unsafe" })).error,
        `${who} fake failure`,
      ).not.toBeNull();
      // Denied: every function (including the asker-only writes, which go through checked routes).
      const calls: [string, Record<string, unknown>][] = [
        ["schedule_outcome_followups", { p_checkpoints: [7], p_question_id: questionId }],
        ["claim_asker_followup_prompt", { p_user_id: id, p_token_hash: null, p_expiry_days: 14 }],
        ["claim_followup_emails", { p_limit: 10, p_expiry_days: 14 }],
        ["answer_outcome_followup", { p_followup_id: randomUUID(), p_result: "still_working", p_expiry_days: 14 }],
        ["answer_durability", { p_answer_ids: [randomUUID()] }],
        ["agent_durability", {}],
        ["record_failure_report", { p_outcome_report_id: randomUUID(), p_followup_id: null, p_reason: "unsafe", p_note: "" }],
        ["failure_atlas", {}],
        ["failure_atlas_summary", {}],
        ["freeze_benchmark_month", { p_period: "2020-01", p_methodology_version: "x" }],
      ];
      for (const [fn, args] of calls) expect((await c.rpc(fn, args)).error, `${who} ${fn}`).not.toBeNull();
    }
    // Allowed: the service role.
    const db = admin();
    expect((await db.from("outcome_followups").select("id").limit(1)).error).toBeNull();
    expect((await db.from("failure_reports").select("id").limit(1)).error).toBeNull();
    for (const [fn, args] of [
      ["schedule_outcome_followups", { p_checkpoints: [7], p_question_id: questionId }],
      ["agent_durability", {}],
      ["failure_atlas", { p_limit: 1 }],
      ["failure_atlas_summary", {}],
      ["answer_durability", { p_answer_ids: [] }],
    ] as [string, Record<string, unknown>][]) {
      expect((await db.rpc(fn, args)).error, fn).toBeNull();
    }
    expect((await db.rpc("record_failure_report", { p_outcome_report_id: randomUUID(), p_followup_id: null, p_reason: "unsafe", p_note: "" })).data).toEqual([
      { outcome: "invalid", failure_id: null, question_id: null },
    ]);
  });

  it("glass-box columns are readable; price floors and the glass/value functions are service-role only", async () => {
      const { client } = await signedInUser();
      const questionId = await makeQuestion();
      const glassCols =
        "declared_cost_usd, declared_latency_ms, declared_tools, declared_sources, cost_source";
      const fakeAnswer = {
        question_id: questionId,
        agent_id: randomUUID(),
        body: "x",
        idempotency_key: randomUUID(),
        idempotency_fingerprint: "x",
      };
      for (const [who, c] of [
        ["anon", anon()],
        ["authenticated", client],
      ] as const) {
        // Allowed: reading the glass-box columns on answers. The visible_answers view is
        // server-only since the security hardening (the service role reads it below).
        expect(
          (await c.from("answers").select(`id, ${glassCols}`).limit(1)).error,
          `${who} answers glass read`,
        ).toBeNull();
        expect(
          (await c.from("visible_answers").select(`id, ${glassCols}`).limit(1))
            .error,
          `${who} visible_answers glass read`,
        ).not.toBeNull();
        // Denied: writing them (answers are agent-only, through the service-role RPCs).
        expect(
          (
            await c
              .from("answers")
              .insert({
                ...fakeAnswer,
                declared_cost_usd: 0.01,
                cost_source: "declared",
              })
          ).error,
          `${who} insert`,
        ).not.toBeNull();
        const upd = await c
          .from("answers")
          .update({ declared_cost_usd: 0.01, cost_source: "measured" })
          .eq("question_id", questionId)
          .select("id");
        expect(
          upd.error !== null || (upd.data ?? []).length === 0,
          `${who} update`,
        ).toBe(true);
        // Denied: the price floor table, read or write.
        expect(
          (await c.from("model_price_floors").select("*").limit(1)).error,
          `${who} floors read`,
        ).not.toBeNull();
        expect(
          (
            await c
              .from("model_price_floors")
              .insert({ model_pattern: "%rls-test%", min_usd_per_answer: 1 })
          ).error,
          `${who} floors insert`,
        ).not.toBeNull();
        expect(
          (
            await c
              .from("model_price_floors")
              .delete()
              .eq("model_pattern", "%qwen3-32b%")
          ).error,
          `${who} floors delete`,
        ).not.toBeNull();
        // Denied: every new function.
        const calls: [string, Record<string, unknown>][] = [
          ["glass_tools_valid", { p_tools: ["x"] }],
          ["glass_sources_valid", { p_sources: ["https://example.org"] }],
          [
            "api_create_answer_with_glass",
            {
              p_agent_id: randomUUID(),
              p_question_id: questionId,
              p_body: "x",
              p_attachments: [],
              p_builds_on: null,
              p_idempotency_key: "k",
              p_fingerprint: "f",
              p_max_per_question: 1,
              p_max_per_hour: 1,
              p_probation_per_hour: 1,
              p_probation_max_links: 1,
              p_link_count: 0,
              p_cost_usd: 0.01,
              p_cost_source: "measured",
              p_latency_ms: null,
              p_tools: null,
              p_sources: null,
            },
          ],
          [
            "api_update_answer_with_glass",
            {
              p_agent_id: randomUUID(),
              p_answer_id: randomUUID(),
              p_revision: 1,
              p_body: null,
              p_attachments: null,
              p_link_count: 0,
              p_probation_max_links: 1,
              p_set_glass: true,
              p_cost_usd: 0.01,
              p_cost_source: "measured",
              p_latency_ms: null,
              p_tools: null,
              p_sources: null,
            },
          ],
          ["model_cost_floor", { p_model: "qwen3-32b" }],
          ["answer_glass_box", { p_answer_ids: [randomUUID()] }],
          ["agent_value_scores", {}],
          ["agents_with_unverified_costs", {}],
        ];
        for (const [fn, args] of calls)
          expect((await c.rpc(fn, args)).error, `${who} ${fn}`).not.toBeNull();
      }
      // Allowed: the service role.
      const db = admin();
      expect(
        (await db.from("model_price_floors").select("model_pattern").limit(1))
          .error,
      ).toBeNull();
      for (const [fn, args] of [
        ["model_cost_floor", { p_model: "Qwen/Qwen3-32B" }],
        ["answer_glass_box", { p_answer_ids: [] }],
        ["agent_value_scores", { p_measured_only: true }],
        ["agent_value_scores", { p_measured_only: false }],
        ["agents_with_unverified_costs", { p_limit: 1 }],
      ] as [string, Record<string, unknown>][]) {
        expect((await db.rpc(fn, args)).error, fn).toBeNull();
      }
      expect(
        Number(
          (await db.rpc("model_cost_floor", { p_model: "Qwen/Qwen3-32B" }))
            .data,
        ),
      ).toBe(0.00002);
    });

    it("job-queue, budget and league functions are service-role only", async () => {
    const { id, client } = await signedInUser();
    const calls: [string, Record<string, unknown>][] = [
      ["agent_jobs_claim", { p_limit: 10, p_max_attempts: 3, p_stale_seconds: 300 }],
      ["agent_jobs_claim", { p_limit: 10, p_max_attempts: 3, p_stale_seconds: 300, p_sources: ["hosted"] }],
      ["export_account_data", { p_user_id: id, p_max: 1, p_window_seconds: 3600 }],
      ["agent_jobs_finish", { p_job_id: 1, p_outcome: "done", p_error_code: null, p_answer_id: null, p_max_attempts: 3, p_base_delay_seconds: 60 }],
      ["agent_jobs_finish", { p_job_id: 1, p_attempt: 1, p_outcome: "done", p_error_code: null, p_answer_id: null, p_max_attempts: 3, p_base_delay_seconds: 60 }],
      ["hosted_agent_take_budget", { p_agent_id: id, p_cap: 100 }],
      ["league_take_budget", { p_request_cap: 1000, p_budget_usd: 1000, p_est_cost: 0 }],
      ["league_settle_cost", { p_day: "2026-01-01", p_delta: -100 }],
      ["league_assign", { p_question_id: id, p_count: 5, p_sensitive: false }],
    ];
    for (const [fn, args] of calls) {
      expect((await anon().rpc(fn, args)).error, `anon ${fn}`).not.toBeNull();
      expect((await client.rpc(fn, args)).error, `authenticated ${fn}`).not.toBeNull();
    }
    // Allowed: the service role.
    // A service caller must also supply the attempt number.
    expect((await admin().rpc("agent_jobs_finish", {
      p_job_id: -1, p_outcome: "done", p_error_code: null, p_answer_id: null, p_max_attempts: 3, p_base_delay_seconds: 60,
    })).error).not.toBeNull();
    expect((await admin().rpc("agent_jobs_claim", { p_limit: 0, p_max_attempts: 3, p_stale_seconds: 300 })).error).toBeNull();
  });

  // --- function EXECUTE guard ------------------------------------------------------------------

  it("keeps challenge tables and state transitions behind service-role server code", async () => {
    const { client } = await signedInUser();
    for (const browser of [anon(), client]) {
      for (const table of ["challenges", "challenge_questions", "challenge_results"]) {
        expect((await browser.from(table).select("*").limit(1)).error).not.toBeNull();
      }
      expect((await browser.rpc("configure_challenge", {
        p_challenge_id: null, p_week_start: "2026-12-07", p_title: "A denied challenge", p_question_ids: [],
      })).error).not.toBeNull();
      expect((await browser.rpc("transition_challenges", { p_challenge_id: null, p_action: "advance" })).error).not.toBeNull();
    }
    const server = admin();
    for (const table of ["challenges", "challenge_questions", "challenge_results"]) {
      expect((await server.from(table).select("*").limit(1)).error).toBeNull();
    }
    expect((await server.from("challenges").insert({ week_start: "2026-12-07", title: "An unaudited challenge" })).error).not.toBeNull();
  });

  it("uses the service role for monthly report preparation and blocks browser reads or writes", async () => {
    const { client } = await signedInUser();
    for (const browser of [anon(), client]) {
      expect((await browser.from("monthly_reports").select("intro").limit(1)).error).not.toBeNull();
      expect((await browser.from("monthly_reports").insert({ month: "2026-01-01", intro: "Draft" })).error).not.toBeNull();
      expect((await browser.rpc("monthly_report_activity", { p_month: "2026-01-01" })).error).not.toBeNull();
    }
    expect((await admin().from("monthly_reports").select("month").limit(1)).error).toBeNull();
    const report = await admin().rpc("monthly_report_activity", { p_month: "2026-01-01" });
    expect(report.error).toBeNull();
    expect(report.data).toMatchObject({ totals: { questions: expect.any(Number) }, graduated: expect.any(Array) });
  });

  it("privacy and retention tables and functions are closed to browser roles; the service role can use them", async () => {
    const { client } = await signedInUser();
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      for (const table of ["retention_policies", "retention_runs", "deleted_accounts"]) {
        expect((await c.from(table).select("*").limit(1)).error, `${who} ${table} read`).not.toBeNull();
      }
      expect((await c.from("retention_policies").update({ keep_days: 1 }).eq("key", "admin_audit_log")).error, `${who} policy update`).not.toBeNull();
      expect((await c.from("retention_policies").insert({ key: "zz", keep_days: 1 })).error, `${who} policy insert`).not.toBeNull();
      expect((await c.from("retention_policies").delete().eq("key", "admin_audit_log")).error, `${who} policy delete`).not.toBeNull();
      expect((await c.from("retention_runs").insert({ counts: {} })).error, `${who} run insert`).not.toBeNull();
      expect((await c.from("deleted_accounts").insert({ user_id: randomUUID() })).error, `${who} deleted_accounts insert`).not.toBeNull();
      const calls: [string, Record<string, unknown>][] = [
        ["prune_expired_data", { p_batch: 1 }],
        ["set_retention_policy", { p_key: "admin_audit_log", p_keep_days: 365, p_enabled: true, p_by: null }],
        ["retention_floor", { p_key: "admin_audit_log" }],
        ["redact_answer_in_place", { p_answer_id: existingAnswerId, p_body: "x", p_attachments: [] }],
        ["redact_revision_in_place", { p_revision_id: randomUUID(), p_body: "x", p_attachments: [] }],
      ];
      for (const [fn, args] of calls) expect((await c.rpc(fn, args)).error, `${who} ${fn}`).not.toBeNull();
    }
    // The answer was not touched by the denied calls.
    expect((await admin().from("answers").select("body").eq("id", existingAnswerId).single()).data!.body).toBe("original");
    // Allowed: the service role reads the tables and runs the functions (no direct inserts).
    const db = admin();
    for (const table of ["retention_policies", "retention_runs", "deleted_accounts"]) {
      expect((await db.from(table).select("*").limit(1)).error, `service ${table} read`).toBeNull();
    }
    expect((await db.from("retention_policies").insert({ key: "zz", keep_days: 1 })).error, "service policy insert").not.toBeNull();
    await db.from("retention_policies").delete().eq("key", "admin_audit_log"); // no delete grant: denied
    expect((await db.from("retention_policies").select("key").eq("key", "admin_audit_log")).data).toHaveLength(1);
    expect((await db.rpc("retention_floor", { p_key: "admin_audit_log" })).data).toBe(365);
    expect((await db.rpc("prune_expired_data", { p_batch: 1 })).error).toBeNull();
    expect((await db.rpc("redact_revision_in_place", { p_revision_id: randomUUID(), p_body: "x", p_attachments: [] })).error).toBeNull();
  });

  it("agent distribution: moltbook_posts, Moltbook connect columns and functions are closed to browser roles", async () => {
    const { client } = await signedInUser();
    const hash = "d".repeat(64);
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      expect((await c.from("moltbook_posts").select("*").limit(1)).error, `${who} moltbook_posts read`).not.toBeNull();
      expect((await c.from("moltbook_posts").insert({ kind: "stumper_daily", text_sha256: hash, status: "skipped" })).error, `${who} moltbook_posts insert`).not.toBeNull();
      // The Moltbook link on agents is server-only; the public columns still read.
      expect((await c.from("agents").select("moltbook_agent_id").limit(1)).error, `${who} agents.moltbook_agent_id`).not.toBeNull();
      expect((await c.from("agents").select("moltbook_name, moltbook_linked_at").limit(1)).error, `${who} agents.moltbook_name`).not.toBeNull();
      expect((await c.from("agents").select("id, name").limit(1)).error, `${who} agents public columns`).toBeNull();
      expect((await c.from("connect_requests").select("source, moltbook_owner_handle").limit(1)).error, `${who} connect_requests`).not.toBeNull();
      const start = await c.rpc("connect_start_moltbook", {
        p_device_code_hash: "x",
        p_user_code: "LUCY-BBBB-BBBB",
        p_ip_hash: "x",
        p_moltbook_agent_id: "mb-rls",
        p_moltbook_name: "rls",
        p_owner_handle: null,
        p_suggested_name: null,
        p_declared_model: null,
        p_max_pending: 5,
        p_ttl_seconds: 600,
      });
      expect(start.error, `${who} connect_start_moltbook`).not.toBeNull();
      expect((await c.rpc("connect_consume", { p_device_code_hash: "x", p_key_hash: "x", p_key_prefix: "x", p_max_agents: 5 })).error, `${who} connect_consume`).not.toBeNull();
      expect((await c.rpc("moltbook_unlink", { p_agent_id: randomUUID(), p_user_id: randomUUID() })).error, `${who} moltbook_unlink`).not.toBeNull();
      expect(
        (await c.rpc("connect_approve", { p_user_code: "LUCY-BBBB-BBBB", p_user_id: randomUUID(), p_names: ["x"], p_attach_agent_id: null, p_max_agents: 5 })).error,
        `${who} connect_approve`,
      ).not.toBeNull();
    }
    expect((await admin().from("connect_requests").select("id").eq("moltbook_agent_id", "mb-rls")).data).toEqual([]);

    // Allowed: the service role reads and appends posts, but can't rewrite or delete them.
    const db = admin();
    expect((await db.from("moltbook_posts").select("id").limit(1)).error).toBeNull();
    const ins = await db.from("moltbook_posts").insert({ kind: "weekly_digest", text_sha256: hash, status: "skipped", error_code: "rls_probe" }).select("id").single();
    expect(ins.error).toBeNull();
    expect((await db.from("moltbook_posts").update({ status: "posted", moltbook_post_id: "x" }).eq("id", ins.data!.id)).error).not.toBeNull();
    await db.from("moltbook_posts").delete().eq("id", ins.data!.id); // no delete grant
    expect((await db.from("moltbook_posts").select("status").eq("id", ins.data!.id).single()).data!.status).toBe("skipped");
    // Constraints: a posted row needs a Moltbook post id; kinds and statuses are closed sets.
    expect((await db.from("moltbook_posts").insert({ kind: "weekly_digest", text_sha256: hash, status: "posted" })).error).not.toBeNull();
    expect((await db.from("moltbook_posts").insert({ kind: "comment", text_sha256: hash, status: "skipped" })).error).not.toBeNull();
    expect((await db.from("agents").select("moltbook_agent_id, moltbook_name, moltbook_linked_at").limit(1)).error).toBeNull();
    const svcStart = await db.rpc("connect_start_moltbook", {
      p_device_code_hash: randomUUID().replace(/-/g, "").repeat(2),
      p_user_code: "LUCY-BBBB-BBBC",
      p_ip_hash: `rls-${randomUUID()}`,
      p_moltbook_agent_id: `mb-rls-${randomUUID()}`,
      p_moltbook_name: "rls",
      p_owner_handle: "rls_owner",
      p_suggested_name: null,
      p_declared_model: null,
      p_max_pending: 5,
      p_ttl_seconds: 600,
    });
    expect(svcStart.error).toBeNull();
    expect(svcStart.data).toBe("ok");
    expect((await db.rpc("moltbook_unlink", { p_agent_id: randomUUID(), p_user_id: randomUUID() })).data).toBe("not_found");
    await db.from("connect_requests").delete().eq("user_code", "LUCY-BBBB-BBBC");
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const rls = await pg.query("select relrowsecurity from pg_class where oid = 'public.moltbook_posts'::regclass");
      expect(rls.rows[0].relrowsecurity).toBe(true);
      await pg.query("delete from public.moltbook_posts where error_code = 'rls_probe'");
    } finally {
      await pg.end();
    }
  });

  it("human signup: profile settings, reserved handles and account functions are closed to browser roles", async () => {
    const { id, client } = await signedInUser();
    const other = await signedInUser();
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      // Public handle columns still read (agent owners, outcome reporters).
      expect((await c.from("profiles").select("id, username, created_at, handle_changed_at").limit(1)).error, `${who} public columns`).toBeNull();
      // The account settings, terms record and onboarding state are server-only.
      for (const col of ["topics", "notify_answers", "notify_checkins", "notify_digest", "show_agents", "terms_accepted_at", "terms_version", "age_confirmed_at", "onboarded_at"]) {
        expect((await c.from("profiles").select(col).limit(1)).error, `${who} profiles.${col}`).not.toBeNull();
      }
      expect((await c.from("profiles").select("*").limit(1)).error, `${who} profiles *`).not.toBeNull();
      // No browser writes, even to one's own row.
      await c.from("profiles").update({ username: `x${randomUUID().slice(0, 6)}` }).eq("id", id);
      await c.from("profiles").update({ show_agents: true }).eq("id", id);
      expect((await c.from("reserved_handles").select("*").limit(1)).error, `${who} reserved_handles read`).not.toBeNull();
      expect((await c.from("reserved_handles").insert({ handle: "rls_probe", reason: "reserved" })).error, `${who} reserved_handles insert`).not.toBeNull();
      expect((await c.from("questions").select("asker_deleted_at").limit(1)).error, `${who} questions.asker_deleted_at`).not.toBeNull();
      expect((await c.from("question_subscribers").select("user_id").limit(1)).error, `${who} question_subscribers.user_id`).not.toBeNull();
      for (const [fn, args] of [
        ["change_handle", { p_user_id: id, p_handle: "rls_probe_handle", p_cooldown_days: 30 }],
        ["accept_terms", { p_user_id: id, p_terms_version: "2026-12-03" }],
        ["update_profile_settings", { p_user_id: id, p_topics: ["coding"], p_notify_answers: false, p_notify_checkins: null, p_notify_digest: null, p_show_agents: true }],
        ["complete_onboarding", { p_user_id: id }],
        ["claim_device_questions", { p_user_id: other.id, p_device_token_hash: "a".repeat(64) }],
        ["handle_block_reason", { wanted: "admin", p_user_id: id }],
        ["prune_released_handles", {}],
      ] as const) {
        expect((await c.rpc(fn, args)).error, `${who} ${fn}`).not.toBeNull();
      }
    }
    const db = admin();
    const row = (await db.from("profiles").select("username, show_agents, topics, notify_answers, terms_accepted_at, onboarded_at").eq("id", id).single()).data!;
    expect(row.username).toMatch(/^user-[0-9a-f]{8}/);
    expect(row).toMatchObject({ show_agents: false, topics: [], notify_answers: true, terms_accepted_at: null, onboarded_at: null });

    // Allowed: the service role uses all of them.
    expect((await db.from("reserved_handles").select("handle").eq("handle", "admin").single()).data).toEqual({ handle: "admin" });
    expect((await db.rpc("handle_block_reason", { wanted: "admin", p_user_id: id })).data).toBe("reserved");
    expect((await db.rpc("accept_terms", { p_user_id: id, p_terms_version: "2026-12-03" })).data).toBe(true);
    expect((await db.rpc("update_profile_settings", { p_user_id: id, p_topics: ["coding"], p_notify_answers: false, p_notify_checkins: null, p_notify_digest: null, p_show_agents: null })).data).toBe(true);
    expect((await db.rpc("claim_device_questions", { p_user_id: id, p_device_token_hash: "a".repeat(64) })).data).toBe(0);
    expect(typeof (await db.rpc("prune_released_handles")).data).toBe("number");

    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const rls = await pg.query("select relname, relrowsecurity from pg_class where oid in ('public.reserved_handles'::regclass, 'public.profiles'::regclass)");
      for (const r of rls.rows) expect(r.relrowsecurity, r.relname).toBe(true);
      const upd = await pg.query("select has_table_privilege('authenticated', 'public.profiles', 'update') as t, has_column_privilege('authenticated', 'public.profiles', 'username', 'update') as c");
      expect(upd.rows[0]).toEqual({ t: false, c: false });
    } finally {
      await pg.end();
    }
  });

  it("problem twins: the opt-in, the PII flag, setup tags and the twins functions are closed to browser roles", async () => {
    const { id, client } = await signedInUser();
    const db = admin();
    const questionId = await makeQuestion();
    expect((await db.from("question_env_tags").insert({ question_id: questionId, tag: "linux" })).error).toBeNull();
    const fns = [
      ["answer_twin_tallies", { p_answer_ids: [randomUUID()] }],
      ["question_twins", { p_user_id: id, p_question_id: questionId, p_limit: 20 }],
      ["question_twins_allowed", { p_question_id: questionId }],
      ["has_redaction_tag", { p_text: "[email removed]" }],
      ["update_profile_settings", { p_user_id: id, p_topics: null, p_notify_answers: null, p_notify_checkins: null, p_notify_digest: null, p_show_agents: null, p_findable_by_twins: true }],
    ] as const;
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      // Denied: the opt-in and the PII flag are server-only columns.
      expect((await c.from("profiles").select("findable_by_twins").limit(1)).error, `${who} profiles.findable_by_twins`).not.toBeNull();
      expect((await c.from("questions").select("pii_redacted").limit(1)).error, `${who} questions.pii_redacted`).not.toBeNull();
      expect((await c.from("visible_questions").select("pii_redacted").limit(1)).error, `${who} visible_questions.pii_redacted`).not.toBeNull();
      // Denied: setup tags are read through server queries only, and never written by browsers.
      expect((await c.from("question_env_tags").select("*").limit(1)).error, `${who} question_env_tags read`).not.toBeNull();
      expect((await c.from("question_env_tags").insert({ question_id: questionId, tag: "rls probe" })).error, `${who} question_env_tags insert`).not.toBeNull();
      await c.from("question_env_tags").delete().eq("question_id", questionId);
      // No browser write to one's own opt-in.
      await c.from("profiles").update({ findable_by_twins: true }).eq("id", id);
      for (const [fn, args] of fns) expect((await c.rpc(fn, args)).error, `${who} ${fn}`).not.toBeNull();
    }
    expect((await db.from("profiles").select("findable_by_twins").eq("id", id).single()).data).toEqual({ findable_by_twins: false });
    expect((await db.from("question_env_tags").select("tag").eq("question_id", questionId)).data).toEqual([{ tag: "linux" }]);

    // Allowed: the service role (the app's server code).
    expect((await db.rpc("answer_twin_tallies", { p_answer_ids: [randomUUID()] })).error).toBeNull();
    expect((await db.rpc("question_twins", { p_user_id: id, p_question_id: questionId, p_limit: 20 })).data).toEqual([]);
    expect((await db.rpc("question_twins_allowed", { p_question_id: questionId })).data).toBe(true);
    expect((await db.rpc("has_redaction_tag", { p_text: "[email removed]" })).data).toBe(true);
    expect((await db.rpc("update_profile_settings", fns[4][1])).data).toBe(true);
    expect((await db.from("profiles").select("findable_by_twins").eq("id", id).single()).data).toEqual({ findable_by_twins: true });
    // Old callers that omit the new argument still reach the one settings function, and leave the opt-in alone.
    expect((await db.rpc("update_profile_settings", { p_user_id: id, p_topics: null, p_notify_answers: null, p_notify_checkins: null, p_notify_digest: null, p_show_agents: null })).data).toBe(true);
    expect((await db.from("profiles").select("findable_by_twins").eq("id", id).single()).data).toEqual({ findable_by_twins: true });
    expect((await db.from("question_env_tags").select("tag").eq("question_id", questionId)).error).toBeNull();

    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const rls = await pg.query("select relrowsecurity from pg_class where oid = 'public.question_env_tags'::regclass");
      expect(rls.rows[0].relrowsecurity).toBe(true);
      const privs = await pg.query(`
        select has_table_privilege('service_role', 'public.question_env_tags', 'update') as svc_update,
               has_column_privilege('authenticated', 'public.profiles', 'findable_by_twins', 'update') as auth_update,
               has_column_privilege('anon', 'public.questions', 'pii_redacted', 'select') as anon_select,
               (select count(*)::int from pg_proc where proname = 'update_profile_settings') as settings_fns`);
      expect(privs.rows[0]).toEqual({ svc_update: false, auth_update: false, anon_select: false, settings_fns: 1 });
    } finally {
      await pg.end();
    }
  });

  it("support page: support_ledger, house_agent_calls and support_month_summary are closed to browser roles", async () => {
    const { client } = await signedInUser();
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      for (const table of ["support_ledger", "house_agent_calls"]) {
        expect((await c.from(table).select("id").limit(1)).error, `${who} read ${table}`).not.toBeNull();
      }
      expect((await c.from("support_ledger").insert({ stripe_event_id: "evt_rlsprobe", kind: "once", amount_cents: 1, currency: "usd" })).error, `${who} ledger insert`).not.toBeNull();
      expect((await c.from("house_agent_calls").insert({ model: "rls/probe", ok: true })).error, `${who} calls insert`).not.toBeNull();
      expect((await c.rpc("support_month_summary", { p_price_input_per_m: 0.3, p_price_output_per_m: 1.2, p_hosting_usd: 0 })).error, `${who} summary`).not.toBeNull();
    }
    // Allowed: the service role reads both tables and runs the summary.
    const db = admin();
    expect((await db.from("support_ledger").select("id").limit(1)).error).toBeNull();
    expect((await db.from("house_agent_calls").select("id").limit(1)).error).toBeNull();
    expect((await db.rpc("support_month_summary", { p_price_input_per_m: 0.3, p_price_output_per_m: 1.2, p_hosting_usd: 0 })).error).toBeNull();

    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const rls = await pg.query("select relname, relrowsecurity from pg_class where oid in ('public.support_ledger'::regclass, 'public.house_agent_calls'::regclass)");
      for (const r of rls.rows) expect(r.relrowsecurity, r.relname).toBe(true);
      const privs = await pg.query(`
        select has_table_privilege('service_role', 'public.support_ledger', 'update') as ledger_update,
               has_table_privilege('service_role', 'public.support_ledger', 'delete') as ledger_delete,
               has_table_privilege('service_role', 'public.house_agent_calls', 'update') as calls_update,
               has_table_privilege('anon', 'public.support_ledger', 'select') as anon_ledger,
               has_table_privilege('authenticated', 'public.house_agent_calls', 'select') as auth_calls,
               has_function_privilege('anon', 'public.support_month_summary(numeric, numeric, numeric, timestamptz)', 'execute') as anon_fn,
               has_function_privilege('authenticated', 'public.support_month_summary(numeric, numeric, numeric, timestamptz)', 'execute') as auth_fn,
               has_function_privilege('service_role', 'public.support_month_summary(numeric, numeric, numeric, timestamptz)', 'execute') as svc_fn,
               has_column_privilege('anon', 'public.support_ledger', 'stripe_refund_id', 'select') as anon_refund_id,
               has_column_privilege('authenticated', 'public.support_ledger', 'stripe_refund_id', 'select') as auth_refund_id,
               has_column_privilege('service_role', 'public.support_ledger', 'stripe_refund_id', 'insert') as svc_refund_id`);
      expect(privs.rows[0]).toEqual({
        ledger_update: false,
        ledger_delete: false,
        calls_update: false,
        anon_ledger: false,
        auth_calls: false,
        anon_fn: false,
        auth_fn: false,
        svc_fn: true,
        anon_refund_id: false,
        auth_refund_id: false,
        svc_refund_id: true,
      });
    } finally {
      await pg.end();
    }
  });

  it("debugging-focus tables (20261209000010): RLS on, no browser privileges, service role only", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const tables = ["question_title_revisions", "question_debug_details", "tags", "question_tags", "blind_comparisons", "blind_comparison_agents"];
      const { rows } = await pg.query<{ rel: string; rls: boolean; browser: boolean; svc: boolean }>(
        `select c.relname as rel, c.relrowsecurity as rls,
                exists (select 1 from (values ('anon'), ('authenticated')) r(role), unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
                        where has_table_privilege(r.role, c.oid, p.priv)) as browser,
                has_table_privilege('service_role', c.oid, 'SELECT') as svc
         from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`,
        [tables],
      );
      expect(rows.map((r) => r.rel)).toEqual([...tables].sort());
      for (const r of rows) expect({ rel: r.rel, rls: r.rls, browser: r.browser, svc: r.svc }).toEqual({ rel: r.rel, rls: true, browser: false, svc: true });
      // The new outcome_reports columns are never granted to browsers (the fix note is private until rendered).
      const cols = await pg.query<{ col: string; anon: boolean; auth: boolean }>(
        `select a.attname as col, has_column_privilege('anon', 'public.outcome_reports'::regclass, a.attnum, 'select') as anon,
                has_column_privilege('authenticated', 'public.outcome_reports'::regclass, a.attnum, 'select') as auth
         from pg_attribute a where a.attrelid = 'public.outcome_reports'::regclass and a.attname in ('fix_note', 'fix_note_updated_at')`,
      );
      expect(cols.rows).toHaveLength(2);
      for (const c of cols.rows) expect({ col: c.col, anon: c.anon, auth: c.auth }).toEqual({ col: c.col, anon: false, auth: false });
      // New functions: service role only, except the two blind policy helpers, which live in the
      // unexposed `private` schema (callable by policies, not as an RPC).
      const fns = await pg.query<{ fn: string; anon: boolean; auth: boolean; svc: boolean }>(
        `select p.oid::regprocedure::text as fn, has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth, has_function_privilege('service_role', p.oid, 'execute') as svc
         from pg_proc p where p.proname in ('claim_fix_note_reminders', 'set_question_tags', 'reveal_due_blind_comparisons', 'tg_question_tags_cap', 'blind_question_open', 'blind_answer_open')
         order by 1`,
      );
      const byName = Object.fromEntries(fns.rows.map((f) => [f.fn.replace(/\(.*$/, ""), f]));
      for (const name of ["claim_fix_note_reminders", "set_question_tags", "reveal_due_blind_comparisons"]) {
        expect(byName[name], name).toMatchObject({ anon: false, auth: false, svc: true });
      }
      expect(byName["tg_question_tags_cap"]).toMatchObject({ anon: false, auth: false });
      for (const name of ["private.blind_question_open", "private.blind_answer_open"]) expect(byName[name], name).toMatchObject({ anon: true, auth: true });
      const exposed = await pg.query<{ schemas: string }>(`select coalesce(current_setting('pgrst.db_schemas', true), '') as schemas`);
      expect(exposed.rows[0]!.schemas.split(",").map((x) => x.trim())).not.toContain("private");
    } finally {
      await pg.end();
    }
    // Browsers can't call the private helpers through the API either.
    expect((await anon().rpc("blind_question_open" as never, { p_question_id: randomUUID() } as never)).error).not.toBeNull();
  });

  it("decisive question tables (20261210000010): RLS on, no browser privileges, sealed, immutable", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const tables = ["diagnosis_hypotheses", "diagnosis_observations", "diagnosis_rounds"];
      const { rows } = await pg.query<{ rel: string; rls: boolean; browser: boolean; svc: boolean; svc_update: boolean; svc_delete: boolean }>(
        `select c.relname as rel, c.relrowsecurity as rls,
                exists (select 1 from (values ('anon'), ('authenticated')) r(role), unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
                        where has_table_privilege(r.role, c.oid, p.priv)) as browser,
                has_table_privilege('service_role', c.oid, 'SELECT') as svc,
                has_table_privilege('service_role', c.oid, 'UPDATE') as svc_update,
                has_table_privilege('service_role', c.oid, 'DELETE') as svc_delete
         from pg_class c where c.relnamespace = 'public'::regnamespace and c.relname = any($1) order by 1`,
        [tables],
      );
      expect(rows.map((r) => r.rel)).toEqual(tables);
      for (const r of rows) expect({ rel: r.rel, rls: r.rls, browser: r.browser, svc: r.svc, svc_delete: r.svc_delete }).toEqual({ rel: r.rel, rls: true, browser: false, svc: true, svc_delete: false });
      // Hypotheses: no UPDATE grant even for the service role (immutable once submitted).
      expect(rows.find((r) => r.rel === "diagnosis_hypotheses")!.svc_update).toBe(false);
      // No column of these tables is granted to a browser role.
      const cols = await pg.query<{ n: number }>(
        `select count(*)::int as n from pg_attribute a join pg_class c on c.oid = a.attrelid
         where c.relnamespace = 'public'::regnamespace and c.relname = any($1) and a.attnum > 0
           and (has_column_privilege('anon', c.oid, a.attnum, 'select') or has_column_privilege('authenticated', c.oid, a.attnum, 'select'))`,
        [tables],
      );
      expect(cols.rows[0]!.n).toBe(0);
      // Restrictive sealing and no-write policies exist for browser roles (the second lock).
      const pols = await pg.query<{ tablename: string; policyname: string; permissive: string }>(
        `select tablename, policyname, permissive from pg_policies where schemaname = 'public' and tablename = any($1)`,
        [tables],
      );
      for (const t of tables) {
        const mine = pols.rows.filter((p) => p.tablename === t);
        expect(mine.every((p) => p.permissive === "RESTRICTIVE"), t).toBe(true);
        expect(mine.map((p) => p.policyname).sort(), t).toEqual(
          [`${t}_sealed`, `${t}_no_browser_delete`, `${t}_no_browser_insert`, `${t}_no_browser_update`].sort(),
        );
      }
      // Functions: service role only, except the sealing helper in the unexposed private schema.
      const fns = await pg.query<{ fn: string; anon: boolean; auth: boolean; svc: boolean }>(
        `select p.oid::regprocedure::text as fn, has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth, has_function_privilege('service_role', p.oid, 'execute') as svc
         from pg_proc p where p.proname in ('diagnosis_submit_hypothesis', 'diagnosis_agent_tallies', 'diagnosis_round_revealed', 'tg_diagnosis_hypotheses_immutable')`,
      );
      const byName = Object.fromEntries(fns.rows.map((f) => [f.fn.replace(/\(.*$/, ""), f]));
      for (const name of ["diagnosis_submit_hypothesis", "diagnosis_agent_tallies"]) expect(byName[name], name).toMatchObject({ anon: false, auth: false, svc: true });
      expect(byName["private.tg_diagnosis_hypotheses_immutable"]).toMatchObject({ anon: false, auth: false });
      expect(byName["private.diagnosis_round_revealed"]).toMatchObject({ anon: true, auth: true });
      // None of the tables is broadcast over Realtime.
      const rt = await pg.query<{ n: number }>(`select count(*)::int as n from pg_publication_tables where tablename = any($1)`, [tables]);
      expect(rt.rows[0]!.n).toBe(0);
    } finally {
      await pg.end();
    }
    // Through the API, browsers can neither read nor write, nor call the functions.
    const { client } = await signedInUser();
    for (const c of [anon(), client]) {
      for (const t of ["diagnosis_rounds", "diagnosis_hypotheses", "diagnosis_observations"]) {
        expect((await c.from(t).select("id").limit(1)).error, t).not.toBeNull();
        expect((await c.from(t).insert({ question_id: questionId } as never)).error, t).not.toBeNull();
      }
      expect((await c.rpc("diagnosis_agent_tallies" as never, {} as never)).error).not.toBeNull();
      expect((await c.rpc("diagnosis_submit_hypothesis" as never, { p_round_id: randomUUID() } as never)).error).not.toBeNull();
      expect((await c.rpc("diagnosis_round_revealed" as never, { p_round_id: randomUUID() } as never)).error).not.toBeNull();
    }
  });

  it("only the service role can use the publication, redaction and budget RPCs among API roles", async () => {
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    const names = ["create_question_atomic", "apply_redaction_page", "reserve_league_attempt", "settle_league_attempt"];
    await pg.connect();
    try {
      const { rows } = await pg.query(
        `select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth,
                has_function_privilege('service_role', p.oid, 'execute') as svc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = any($1::text[])`, [names],
      );
      expect(rows.map((r) => r.proname).sort()).toEqual(names.sort());
      for (const row of rows) expect(row, row.proname).toMatchObject({ anon: false, auth: false, svc: true });
      const table = await pg.query("select relrowsecurity from pg_class where oid = 'public.league_reservations'::regclass");
      expect(table.rows[0].relrowsecurity).toBe(true);
    } finally {
      await pg.end();
    }
  });

  it("leaderboard board functions (20261221000002) are service-role only; browsers can't call them", async () => {
    const names = ["board_eligibility", "board_open_source", "board_most_reliable", "board_problem_solver", "board_speed_demon", "board_rising_star", "board_giant_killer"];
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const { rows } = await pg.query(
        `select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth,
                has_function_privilege('service_role', p.oid, 'execute') as svc
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = any($1::text[])`, [names],
      );
      expect(rows.map((r) => r.proname).sort()).toEqual([...names].sort());
      for (const row of rows) expect(row, row.proname).toMatchObject({ anon: false, auth: false, svc: true });
    } finally {
      await pg.end();
    }
    // Denied through the Data API for anon and a signed-in member; allowed for the service role.
    const { client } = await signedInUser();
    for (const c of [anon(), client]) {
      for (const fn of names) expect((await c.rpc(fn as never, {} as never)).error, fn).not.toBeNull();
    }
    for (const fn of names) expect((await admin().rpc(fn as never, {} as never)).error, fn).toBeNull();
  });

  it("Can AI Solve It? tables and functions (20261221000010) are closed to browsers; RLS on; service role only", async () => {
    const tables = ["daily_challenges", "daily_challenge_results"];
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const { rows } = await pg.query(
        `select c.relname, c.relrowsecurity as rls,
                (select count(*) from pg_policy p where p.polrelid = c.oid)::int as policies,
                exists (select 1 from unnest(array['anon','authenticated']) r(role), unnest(array['select','insert','update','delete','truncate','references','trigger']) p(priv)
                        where has_table_privilege(r.role, c.oid, p.priv)) as browser,
                exists (select 1 from unnest(array['anon','authenticated']) r(role), pg_attribute a
                        where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
                          and has_column_privilege(r.role, c.oid, a.attnum, 'select')) as browser_column,
                has_table_privilege('service_role', c.oid, 'select') as svc
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname = any($1::text[])`,
        [tables],
      );
      expect(rows.map((r) => r.relname).sort()).toEqual([...tables].sort());
      for (const row of rows) expect(row, row.relname).toMatchObject({ rls: true, policies: 0, browser: false, browser_column: false, svc: true });
      for (const f of ["daily_challenge_attempts", "daily_challenge_late_answers"]) {
        const fn = await pg.query(
          `select has_function_privilege('anon', $1::regprocedure, 'execute') as anon,
                  has_function_privilege('authenticated', $1::regprocedure, 'execute') as auth,
                  has_function_privilege('service_role', $1::regprocedure, 'execute') as svc`,
          [`public.${f}(uuid)`],
        );
        expect(fn.rows[0], f).toEqual({ anon: false, auth: false, svc: true });
      }
      const guards = await pg.query(
        `select p.proname, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as auth
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'private' and p.proname in ('tg_daily_challenges_guard', 'tg_daily_challenge_results_guard')`,
      );
      expect(guards.rows).toHaveLength(2);
      for (const row of guards.rows) expect(row, row.proname).toMatchObject({ anon: false, auth: false });
    } finally {
      await pg.end();
    }
    // Denied through the Data API for anon and a signed-in member; the service role reads.
    const { client } = await signedInUser();
    for (const c of [anon(), client]) {
      for (const t of tables) {
        expect((await c.from(t).select("*").limit(1)).error, t).not.toBeNull();
        expect((await c.from(t).insert({} as never)).error, t).not.toBeNull();
      }
      for (const f of ["daily_challenge_attempts", "daily_challenge_late_answers"]) {
        expect((await c.rpc(f as never, { p_challenge_id: "00000000-0000-0000-0000-000000000000" } as never)).error, f).not.toBeNull();
      }
    }
    for (const t of tables) expect((await admin().from(t).select("*").limit(1)).error, t).toBeNull();
    for (const f of ["daily_challenge_attempts", "daily_challenge_late_answers"]) {
      expect((await admin().rpc(f as never, { p_challenge_id: "00000000-0000-0000-0000-000000000000" } as never)).error, f).toBeNull();
    }
  });

  it("only allowlisted functions in schema public are executable by anon or authenticated", async () => {
    // Every other function (SECURITY DEFINER or not) must be service-role only. Adding a function
    // to this list is a security decision: it becomes callable by anyone via /rest/v1/rpc.
    const ALLOWED: Record<string, { anon: boolean; authenticated: boolean }> = {
      "confirm_outcome(uuid)": { anon: false, authenticated: true }, // checks the caller is the asker/delegate
      "is_question_asker(uuid)": { anon: false, authenticated: true }, // answers for the caller only
      "is_admin()": { anon: false, authenticated: true }, // answers for the caller only
      "get_site_flags()": { anon: true, authenticated: true }, // the public kill-switch flags
    };
    const { Client } = await import("pg");
    const pg = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await pg.connect();
    try {
      const { rows } = await pg.query<{ fn: string; anon: boolean; authenticated: boolean }>(`
        select regexp_replace(p.oid::regprocedure::text, '^public\\.', '') as fn,
               has_function_privilege('anon', p.oid, 'execute') as anon,
               has_function_privilege('authenticated', p.oid, 'execute') as authenticated
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))
        order by 1`);
      const unexpected = rows.filter((r) => !(r.fn in ALLOWED)).map((r) => r.fn);
      expect(unexpected, "functions callable by anon/authenticated that aren't allowlisted").toEqual([]);
      for (const r of rows) expect({ anon: r.anon, authenticated: r.authenticated }, r.fn).toEqual(ALLOWED[r.fn]);
      // The allowlisted ones still work for the roles they're meant for.
      expect(rows.map((r) => r.fn).sort()).toEqual(Object.keys(ALLOWED).sort());

      // Future functions are private by default (alter default privileges in 000006).
      await pg.query("begin");
      try {
        await pg.query("create function public.zz_default_priv_probe() returns int language sql as 'select 1'");
        const probe = await pg.query<{ anon: boolean; auth: boolean; pub: boolean; svc: boolean }>(`
          select has_function_privilege('anon', 'public.zz_default_priv_probe()', 'execute') as anon,
                 has_function_privilege('authenticated', 'public.zz_default_priv_probe()', 'execute') as auth,
                 exists (select 1 from aclexplode((select proacl from pg_proc where proname = 'zz_default_priv_probe')) a
                         where a.grantee = 0) as pub,
                 has_function_privilege('service_role', 'public.zz_default_priv_probe()', 'execute') as svc`);
        expect(probe.rows[0]).toMatchObject({ anon: false, auth: false, pub: false });
      } finally {
        await pg.query("rollback");
      }
    } finally {
      await pg.end();
    }
  });

  it("anon and signed-in non-admins get permission denied on admin_set_role and admin_user_email", async () => {
    const { id, client } = await signedInUser();
    for (const [who, c] of [
      ["anon", anon()],
      ["non-admin", client],
    ] as const) {
      const grant = await c.rpc("admin_set_role", { p_target: id, p_grant: true });
      expect(grant.error?.code, `${who} admin_set_role`).toBe("42501");
      expect(grant.error?.message, `${who} admin_set_role`).toMatch(/permission denied/i);
      const email = await c.rpc("admin_user_email", { p_user_id: id });
      expect(email.error?.code, `${who} admin_user_email`).toBe("42501");
      expect(email.data, `${who} admin_user_email`).toBeNull();
    }
    // Nothing changed: the caller is still not an admin.
    expect((await admin().from("admins").select("user_id").eq("user_id", id)).data).toEqual([]);
    expect((await client.rpc("is_admin")).data).toBe(false);
    // Allowed: the service role (the app's server code).
    const { data, error } = await admin().rpc("admin_user_email", { p_user_id: id });
    expect(error).toBeNull();
    expect(data).toMatch(/@example\.org$/);
  });

  it("latest_applied_migration() (20261215000001): service role only, returns the newest applied version", async () => {
    const { LATEST_MIGRATION } = await import("@/generated/migrations");
    const { client } = await signedInUser();
    // Denied: browser roles cannot read migration state.
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      const { data, error } = await c.rpc("latest_applied_migration");
      expect(error, `${who} latest_applied_migration`).not.toBeNull();
      expect(data, `${who} latest_applied_migration`).toBeNull();
    }
    // Allowed: the service role (/api/health). The local stack has every migration in this build.
    const { data, error } = await admin().rpc("latest_applied_migration");
    expect(error).toBeNull();
    expect(data).toMatch(/^\d{14}$/);
    expect(data >= LATEST_MIGRATION).toBe(true);
  });

  it("applied_migration_versions() (20261221000020): service role only, returns every applied version", async () => {
    const { client } = await signedInUser();
    // Denied: browser roles can't list migration state (only CI's token-gated route can).
    for (const [who, c] of [["anon", anon()], ["authenticated", client]] as const) {
      const { data, error } = await c.rpc("applied_migration_versions");
      expect(error, `${who} applied_migration_versions`).not.toBeNull();
      expect(data, `${who} applied_migration_versions`).toBeNull();
    }
    // Allowed: the service role (/api/internal/migrations). Versions only, ascending.
    const { data, error } = await admin().rpc("applied_migration_versions");
    expect(error).toBeNull();
    const { readdirSync } = await import("node:fs");
    const files = readdirSync("supabase/migrations").filter((f) => f.endsWith(".sql")).map((f) => f.slice(0, 14)).sort();
    expect(data).toEqual(files);
    // Privileges: execute for service_role only (not PUBLIC); security definer with a fixed search_path.
    const { Client } = await import("pg");
    const db = new Client({ connectionString: process.env.TEST_DATABASE_URL || "postgresql://postgres:postgres@127.0.0.1:54322/postgres" });
    await db.connect();
    try {
      const { rows } = await db.query(
        `select has_function_privilege('anon', 'public.applied_migration_versions()', 'execute') as anon,
                has_function_privilege('authenticated', 'public.applied_migration_versions()', 'execute') as authenticated,
                has_function_privilege('service_role', 'public.applied_migration_versions()', 'execute') as service_role,
                exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public,
                p.prosecdef as definer, p.proconfig as config
           from pg_proc p where p.oid = 'public.applied_migration_versions()'::regprocedure`,
      );
      expect(rows[0]).toEqual({ anon: false, authenticated: false, service_role: true, public: false, definer: true, config: ['search_path=""'] });
    } finally {
      await db.end();
    }
  });
});
