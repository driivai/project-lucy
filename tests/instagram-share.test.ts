import { describe, expect, it, vi } from "vitest";
import { canShareFiles, INSTAGRAM_SAVED_MESSAGE, shareToInstagram } from "@/lib/instagramShare";

const ig = { card: "/share-card/q/abc.png", filename: "project-lucy-q-abc.png", url: "https://project-lucy.com/q/abc?utm_source=instagram&utm_medium=social&utm_campaign=share" };
const blob = new Blob(["png"], { type: "image/png" });
const makeFile = (b: Blob, name: string) => new File([b], name, { type: "image/png" });

function deps(over: Partial<Parameters<typeof shareToInstagram>[2]> = {}) {
  return { fetchCard: vi.fn(async () => blob), download: vi.fn(), isMobile: true, makeFile, nav: undefined, ...over };
}

describe("Instagram share (image-based)", () => {
  it("uses the share sheet with the PNG, text and link on a phone that can share files", async () => {
    const share = vi.fn<(data?: ShareData) => Promise<void>>(async () => undefined);
    const d = deps({ nav: { share, canShare: () => true } });
    expect(await shareToInstagram(ig, "Fixed it", d)).toBe("shared");
    expect(d.fetchCard).toHaveBeenCalledWith(ig.card);
    const arg = share.mock.calls[0]![0]!;
    expect(arg.text).toBe("Fixed it");
    expect(arg.url).toBe(ig.url);
    expect(arg.files![0]!.name).toBe(ig.filename);
    expect(arg.files![0]!.type).toBe("image/png");
    expect(d.download).not.toHaveBeenCalled();
  });

  it("downloads the PNG on desktop, and on phones that can't share files", async () => {
    for (const d of [
      deps({ isMobile: false, nav: { share: vi.fn(), canShare: () => true } }),
      deps({ nav: { share: vi.fn(), canShare: () => false } }),
      deps({ nav: { share: vi.fn(), canShare: undefined as unknown as Navigator["canShare"] } }),
      deps({ nav: undefined }),
    ]) {
      expect(await shareToInstagram(ig, "t", d)).toBe("saved");
      expect(d.download).toHaveBeenCalledWith(blob, ig.filename);
    }
    expect(INSTAGRAM_SAVED_MESSAGE).toBe("Image saved — post it to Instagram and add the link to your bio or story");
  });

  it("never claims it posted: a dismissed sheet is 'cancelled', a refused one falls back to saving", async () => {
    const abort = Object.assign(new Error("dismissed"), { name: "AbortError" });
    const d1 = deps({ nav: { share: vi.fn(async () => Promise.reject(abort)), canShare: () => true } });
    expect(await shareToInstagram(ig, "t", d1)).toBe("cancelled");
    expect(d1.download).not.toHaveBeenCalled();
    const refused = Object.assign(new Error("no"), { name: "NotAllowedError" });
    const d2 = deps({ nav: { share: vi.fn(async () => Promise.reject(refused)), canShare: () => true } });
    expect(await shareToInstagram(ig, "t", d2)).toBe("saved");
    expect(d2.download).toHaveBeenCalled();
  });

  it("fails without downloading anything when the card can't be fetched", async () => {
    const d = deps({ fetchCard: vi.fn(async () => Promise.reject(new Error("404"))) });
    expect(await shareToInstagram(ig, "t", d)).toBe("failed");
    expect(d.download).not.toHaveBeenCalled();
  });

  it("canShareFiles is false when canShare throws", () => {
    const file = makeFile(blob, "a.png");
    expect(canShareFiles({ share: vi.fn(), canShare: () => { throw new Error("x"); } }, file)).toBe(false);
    expect(canShareFiles({ share: vi.fn(), canShare: () => true }, file)).toBe(true);
  });
});
