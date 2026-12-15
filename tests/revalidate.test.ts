import { beforeEach, describe, expect, it, vi } from "vitest";

// Next 16 made revalidateTag's profile explicit. Hiding or moderating content must purge the
// cached public data at once ({ expire: 0 }), not serve it once more ("max" is stale-while-revalidate).
const revalidateTag = vi.fn();
vi.mock("next/cache", () => ({ revalidateTag }));

describe("cache tag invalidation", () => {
  beforeEach(() => revalidateTag.mockReset());

  it("expires every public tag immediately", async () => {
    const { revalidatePublicContent, revalidateHandleSurfaces, questionTag } = await import("@/lib/revalidate");
    revalidatePublicContent("q1");
    revalidateHandleSurfaces();
    expect(revalidateTag.mock.calls.length).toBeGreaterThan(4);
    for (const [, profile] of revalidateTag.mock.calls) expect(profile).toEqual({ expire: 0 });
    expect(revalidateTag).toHaveBeenCalledWith(questionTag("q1"), { expire: 0 });
  });

});
