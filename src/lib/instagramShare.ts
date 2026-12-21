import type { InstagramShare } from "@/lib/share";

// Instagram has no web link-share. The Instagram button hands the person an image instead:
// - on a phone whose browser can share files (navigator.canShare({ files })), it opens the system
//   share sheet with the card PNG, the text and the link, where Instagram is one of the targets;
// - everywhere else (and if the sheet fails), it downloads the PNG and says what to do next.
// It never claims anything was posted: a share sheet that closes only means the person picked a
// target (or none). Pure apart from the injected browser pieces, so every branch is unit-tested.

export const INSTAGRAM_SAVED_MESSAGE = "Image saved — post it to Instagram and add the link to your bio or story";
export const INSTAGRAM_FAILED_MESSAGE = "Couldn't get the image. Try again in a moment.";

export type InstagramOutcome = "shared" | "saved" | "cancelled" | "failed";

export interface InstagramDeps {
  /** Fetches the same-origin card. */
  fetchCard: (path: string) => Promise<Blob>;
  /** navigator, or undefined (server, old browser). */
  nav?: Pick<Navigator, "share" | "canShare"> | undefined;
  /** A phone or tablet (coarse pointer): the share-sheet path is for those. */
  isMobile: boolean;
  /** Saves the PNG (an <a download> click). */
  download: (blob: Blob, filename: string) => void;
  /** File constructor (injectable for tests). */
  makeFile?: (blob: Blob, filename: string) => File;
}

const defaultFile = (blob: Blob, filename: string) => new File([blob], filename, { type: "image/png" });

export function canShareFiles(nav: InstagramDeps["nav"], file: File): boolean {
  if (!nav || typeof nav.share !== "function" || typeof nav.canShare !== "function") return false;
  try {
    return nav.canShare({ files: [file] });
  } catch {
    return false;
  }
}

export async function shareToInstagram(ig: InstagramShare, text: string, deps: InstagramDeps): Promise<InstagramOutcome> {
  let blob: Blob;
  try {
    blob = await deps.fetchCard(ig.card);
  } catch {
    return "failed";
  }
  const file = (deps.makeFile ?? defaultFile)(blob, ig.filename);
  if (deps.isMobile && canShareFiles(deps.nav, file)) {
    try {
      await deps.nav!.share!({ files: [file], text, url: ig.url });
      return "shared";
    } catch (err) {
      // Dismissed: leave it there. Any other refusal (NotAllowedError, a target that can't take the
      // file) falls back to saving the image.
      if ((err as { name?: string } | null)?.name === "AbortError") return "cancelled";
    }
  }
  deps.download(blob, ig.filename);
  return "saved";
}

/** The browser download for a fetched blob. */
export function downloadBlob(blob: Blob, filename: string): void {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 30_000);
}

export async function fetchCardBlob(path: string): Promise<Blob> {
  const res = await fetch(path, { credentials: "omit", cache: "force-cache" });
  if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("image/png")) throw new Error(`card ${res.status}`);
  return res.blob();
}
