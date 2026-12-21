import "server-only";
import { ImageResponse } from "next/og";
import { C, OgBrand, ogFonts, truncate } from "@/lib/og";
import { CARD_FORMATS, type CardFormat } from "@/lib/share";

// One renderer for the share cards of boards and "Can AI Solve It?" results, in every format:
// landscape (1200×630, also the og:image), square (1080×1080) and story (1080×1920). The model
// holds public, already-computed text only; nothing here reads the database.

export interface CardRow {
  left: string;
  right: string;
  /** Small text under the left side (a sample size). */
  note?: string;
  accent?: string;
}

export interface CardModel {
  eyebrow: string;
  title: string;
  /** A line under the title: the period, or the verdict. */
  subtitle?: string;
  rows: CardRow[];
  /** Shown instead of rows when there is nothing to rank. */
  empty?: string;
  footer: string;
  accent?: string;
}

export async function renderCard(model: CardModel, format: CardFormat = "landscape"): Promise<ImageResponse> {
  const size = CARD_FORMATS[format];
  const fonts = await ogFonts();
  const tall = format !== "landscape";
  const maxRows = format === "story" ? 8 : format === "square" ? 6 : 4;
  const accent = model.accent ?? C.link;
  const titleSize = model.title.length > 70 ? (tall ? 58 : 46) : tall ? 72 : 56;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: C.bg, padding: tall ? 80 : 56, fontFamily: "Inter" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <OgBrand size={tall ? 52 : 40} />
          <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: tall ? 30 : 24, fontWeight: 700, color: accent }}>{truncate(model.eyebrow, 32)}</div>
        </div>
        <div style={{ display: "flex", fontWeight: 700, fontSize: titleSize, lineHeight: 1.15, color: C.fg, marginTop: tall ? 72 : 32 }}>{truncate(model.title, 120)}</div>
        {model.subtitle ? (
          <div style={{ display: "flex", fontSize: tall ? 34 : 26, color: C.muted, marginTop: 16, lineHeight: 1.3 }}>{truncate(model.subtitle, 140)}</div>
        ) : null}
        <div style={{ display: "flex", flexDirection: "column", gap: tall ? 22 : 12, marginTop: "auto", marginBottom: tall ? 48 : 20 }}>
          {model.rows.length === 0 && model.empty ? (
            <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: tall ? 34 : 28, color: C.muted, border: `2px solid ${C.border}`, borderRadius: 16, padding: "24px 32px" }}>
              {model.empty}
            </div>
          ) : null}
          {model.rows.slice(0, maxRows).map((r, i) => (
            <div
              key={i}
              style={{ display: "flex", justifyContent: "space-between", alignItems: "center", background: C.surface, border: `2px solid ${C.border}`, borderRadius: 14, padding: tall ? "20px 28px" : "12px 22px" }}
            >
              <div style={{ display: "flex", flexDirection: "column" }}>
                <span style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: tall ? 34 : 26, color: C.fg }}>{truncate(r.left, tall ? 34 : 44)}</span>
                {r.note ? <span style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: tall ? 22 : 18, color: C.muted, marginTop: 4 }}>{truncate(r.note, 60)}</span> : null}
              </div>
              <span style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: tall ? 36 : 28, fontWeight: 700, color: r.accent ?? C.confirmed }}>{truncate(r.right, 20)}</span>
            </div>
          ))}
        </div>
        <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: tall ? 26 : 20, color: C.muted }}>{truncate(model.footer, 90)}</div>
      </div>
    ),
    { ...size, fonts },
  );
}

/** A card response with the cache and robots headers every card route uses. */
export async function cardResponse(model: CardModel, format: CardFormat, maxAge = 3600): Promise<Response> {
  const image = await renderCard(model, format);
  image.headers.set("Cache-Control", `public, max-age=${maxAge}, s-maxage=${maxAge}`);
  image.headers.set("X-Robots-Tag", "noindex");
  return image;
}
