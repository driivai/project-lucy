import "server-only";
import { createHash } from "node:crypto";
import { unstable_cache } from "next/cache";
import type { ImageResponse } from "next/og";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { clientIp, tooManyRequests } from "@/lib/http";
import { hitLimit } from "@/lib/limiter";

// Serving share cards: public, read-only PNGs.
// - Content comes only from the path: no token, no content-changing query parameter (a `v` used
//   by our own links to bust social caches is ignored here).
// - Rate-limited per IP (hashed), before any rendering.
// - Rendered images are cached by a hash of what they show, so an unchanged card is drawn once,
//   and a changed one (a new summary line, a new rank) gets a new entry at once. The CDN keeps a
//   response for at most CARD_CDN_SECONDS, so a card whose question stops qualifying (the asker
//   voids or changes their outcome) turns into a 404 within minutes.

export const CARD_RENDER_LIMIT = { bucket: "card_render", max: 60, windowSeconds: 60 } as const;
export const CARD_CDN_SECONDS = 300;

const headers = (filename: string) => ({
  "Content-Type": "image/png",
  "Cache-Control": `public, max-age=${CARD_CDN_SECONDS}, s-maxage=${CARD_CDN_SECONDS}`,
  "Content-Disposition": `inline; filename="${filename.replace(/[^A-Za-z0-9._-]/g, "-")}"`,
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
});

export const notFoundCard = () => new Response(null, { status: 404, headers: { "X-Robots-Tag": "noindex", "Cache-Control": `public, max-age=60, s-maxage=60` } });

/** Rate limit for one request; a Response when over the limit. */
export async function limitCardRequest(req: Request): Promise<Response | null> {
  const key = identityHash(clientIp(req), serverEnv.identityHashSecret);
  const retry = await hitLimit(CARD_RENDER_LIMIT.bucket, key, CARD_RENDER_LIMIT.max, CARD_RENDER_LIMIT.windowSeconds).catch(() => 0);
  return retry > 0 ? tooManyRequests(retry, "Too many card requests. Try again in a minute.") : null;
}

/** Renders (or reuses) the PNG for `model` and returns it with the card headers. */
export async function serveCard(kind: string, model: unknown, format: string, filename: string, render: () => Promise<ImageResponse>): Promise<Response> {
  const hash = createHash("sha256").update(JSON.stringify({ kind, model, format })).digest("hex").slice(0, 32);
  const b64 = await unstable_cache(async () => Buffer.from(await (await render()).arrayBuffer()).toString("base64"), ["share-card-v1", kind, format, hash], {
    revalidate: 86_400,
  })();
  return new Response(Buffer.from(b64, "base64"), { status: 200, headers: headers(filename) });
}

/** A page's og image (1200×630) from its page-card model, cached like the other cards. 404 when the
 * page has no public card (a draft event, a disabled feature). */
export async function pageOgImage(segments: string[]): Promise<Response> {
  // opengraph-image handlers get no Request: rate-limit on the incoming headers instead.
  const { headers: incoming } = await import("next/headers");
  const limited = await limitCardRequest(new Request("http://card.local/", { headers: await incoming() }));
  if (limited) return limited;
  const { loadPageCard } = await import("@/lib/services/pageCards");
  const { renderPageCard } = await import("@/lib/cards/render");
  const model = await loadPageCard(segments);
  if (!model) return notFoundCard();
  return serveCard("page", model, "og", `project-lucy-${segments.join("-") || "home"}.png`, () => renderPageCard(model, "og"));
}
