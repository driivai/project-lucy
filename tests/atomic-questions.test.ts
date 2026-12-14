import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { admin, cleanup, supabaseAvailable, trackQuestion } from "./helpers";
import { createQuestion } from "@/lib/services/questions";

describe.skipIf(!(await supabaseAvailable()))("question publication transaction", () => {
  afterAll(cleanup);

  it("serializes concurrent normalized duplicates and preserves all companion records", async () => {
    const ctx = { ipHash: randomUUID(), askerTokenHash: randomUUID(), userId: null };
    const title = `Question about Python ${randomUUID()}`;
    const ask = (t: string) => createQuestion({
      title: t, body: "", email: undefined, size_tag: "everyday", sensitive_topics: [],
      env_tags: ["linux"], tags: ["python"], debug: { symptom: "Import fails" },
    }, ctx, { questionsPerHour: 1 });
    const results = await Promise.all([ask(title), ask(title.toUpperCase() + "!")]);
    for (const result of results) if (result.ok) trackQuestion(result.id);
    expect(results.filter((r) => !r.ok && r.code === "duplicate")).toHaveLength(1);
    const created = results.find((r) => r.ok);
    if (!created?.ok) throw new Error("no question committed");
    for (const name of ["question_private", "question_askers", "asker_manage_tokens", "question_debug_details", "question_tags", "question_env_tags"]) {
      const { error, data } = await admin().from(name).select("question_id").eq("question_id", created.id);
      expect(error, name).toBeNull();
      expect(data, name).toHaveLength(1);
    }
  });

  it("a rejected final link insert rolls back publication and the rate slot", async () => {
    const base = {
      p_title: `Atomic first ${randomUUID()}`, p_body: "", p_size: "everyday", p_topic: null, p_email: null,
      p_asker_id: null, p_ip_hash: randomUUID(), p_device_hash: randomUUID(), p_manage_hash: randomUUID(),
      p_sensitive: [], p_redacted: false, p_env_tags: [], p_tags: [], p_debug: null, p_hourly_limit: 2,
    };
    const db = admin();
    const first = await db.rpc("create_question_atomic", base);
    expect(first.error).toBeNull();
    trackQuestion(first.data.id);
    const next = { ...base, p_title: `Atomic second ${randomUUID()}` };
    const rejected = await db.rpc("create_question_atomic", next);
    expect(rejected.error?.code).toBe("23505");
    expect((await db.from("questions").select("id").eq("title", next.p_title)).data).toEqual([]);
    const retried = await db.rpc("create_question_atomic", { ...next, p_manage_hash: randomUUID() });
    expect(retried.data?.outcome).toBe("created");
    trackQuestion(retried.data.id);
  });
});
