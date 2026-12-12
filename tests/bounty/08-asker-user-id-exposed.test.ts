import { afterAll, describe, expect, it } from "vitest";
import { anon, cleanup, signedInUser, supabaseAvailable } from "../helpers";
import { questionAskedBy } from "./support";

const available = await supabaseAvailable();

describe.skipIf(!available)("BB-08 asker identity", () => {
  afterAll(cleanup);

  it("the anon key cannot read which member asked a question", async () => {
    const asker = await signedInUser();
    const q = await questionAskedBy(asker.id, "How do I tell my employer about a medical diagnosis?");

    // The site itself only ever shows "a member" for this question.
    const { data } = await anon().from("questions").select("asker_user_id").eq("id", q);
    const leaked = (data ?? []).map((r) => r.asker_user_id).filter(Boolean);
    expect(leaked, "asker_user_id is readable with the public anon key").toEqual([]);
  });
});
