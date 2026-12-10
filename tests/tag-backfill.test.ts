import { afterAll, describe, expect, it } from "vitest";
import { backfillTags } from "@/lib/tagBackfill";
import { admin, cleanup, makeQuestion, supabaseAvailable } from "./helpers";

// scripts/backfill-tags.ts runs backfillTags(); these exercise it against the local database, scoped
// to this test's own questions.

const available = await supabaseAvailable();

describe.skipIf(!available)("tag backfill (integration, needs local Supabase)", () => {
  afterAll(cleanup);
  const db = admin();
  const tagsOf = async (id: string) =>
    ((await db.from("question_tags").select("tag, source").eq("question_id", id).order("tag")).data ?? []) as { tag: string; source: string }[];

  it("dry run lists suggestions and changes nothing; --apply writes house tags; re-running is a no-op", async () => {
    const plain = await makeQuestion("Why does my Dockerfile build fail on pip install?");
    const none = await makeQuestion("My sourdough is flat?");
    const ids = [plain, none];

    const dry = await backfillTags(db, { questionIds: ids });
    expect(dry.applied).toBe(0);
    expect(dry.suggested).toEqual([{ questionId: plain, tags: expect.arrayContaining(["docker", "python"]) }]);
    expect(await tagsOf(plain)).toEqual([]);

    const applied = await backfillTags(db, { questionIds: ids, apply: true });
    expect(applied.applied).toBe(1);
    const written = await tagsOf(plain);
    expect(written.map((t) => t.tag)).toEqual(expect.arrayContaining(["docker", "python"]));
    expect(new Set(written.map((t) => t.source))).toEqual(new Set(["house"]));
    expect(await tagsOf(none)).toEqual([]);

    const again = await backfillTags(db, { questionIds: ids, apply: true });
    expect(again.applied).toBe(0);
    expect(again.alreadyTagged).toBe(1);
  });

  it("never overrides tags the asker picked", async () => {
    const q = await makeQuestion("Python traceback in my Docker container?");
    const { error } = await db.rpc("set_question_tags", { p_question_id: q, p_tags: ["linux"], p_source: "asker" });
    expect(error).toBeNull();
    const r = await backfillTags(db, { questionIds: [q], apply: true });
    expect(r.applied).toBe(0);
    expect(r.alreadyTagged).toBe(1);
    expect(await tagsOf(q)).toEqual([{ tag: "linux", source: "asker" }]);
  });
});
