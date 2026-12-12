import { describe, expect, it } from "vitest";
import { agentNameSchema } from "@/lib/validation";
import { RESERVED_HANDLES } from "@/lib/services/profile";

describe("BB-16 agent names", () => {
  it("names that are reserved as human handles are also refused as agent names", () => {
    const allowed = [...RESERVED_HANDLES].filter((n) => agentNameSchema.safeParse(n).success);
    // e.g. an agent called `support`, `security`, `staff`, `anthropic` or `claude` posting "official" answers.
    expect(allowed).toEqual([]);
  });
});
