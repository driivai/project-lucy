import "server-only";
import { ImageResponse } from "next/og";
import { C, OgLogoMark, ogFonts } from "@/lib/og";
import { CARD_FORMATS, isLandscape, type CardFormat } from "@/lib/cards/formats";
import { RESULT_CARD_COPY, resultTitleFor, type AgentCardModel, type PageCardModel, type ResultCardModel } from "@/lib/cards/models";

// Draws the share cards with next/og, in the site's "social blue" theme (src/lib/og.tsx). The pill
// dot and the check marks are drawn shapes (a circle and an SVG path), never emoji glyphs, so they
// look the same on every platform. Text comes only from the models (src/lib/cards/models.ts).

type Dims = { W: number; H: number; land: boolean; u: number };

function dims(format: CardFormat): Dims {
  const { width: W, height: H } = CARD_FORMATS[format];
  const land = isLandscape(format);
  // Landscape formats scale from the 1200-wide link preview; the others from 1080 wide.
  return { W, H, land, u: land ? W / 1200 : W / 1080 };
}

const px = (n: number) => Math.round(n);

function Brand({ u }: { u: number }) {
  const size = px(46 * u);
  return (
    <div style={{ display: "flex", alignItems: "center" }}>
      <OgLogoMark size={size} />
      <div style={{ display: "flex", marginLeft: px(16 * u), fontFamily: "Inter", fontWeight: 700, fontSize: px(30 * u), letterSpacing: px(4 * u), color: C.fg }}>
        PROJECT LUCY
      </div>
    </div>
  );
}

/** A drawn check mark (SVG path). */
function CheckMark({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke={color} strokeWidth={2.4}>
      <path d="M3 8.5l3.2 3L13 4.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The green SOLVED pill: a drawn dot, then the word. */
function SolvedPill({ u }: { u: number }) {
  const dot = px(16 * u);
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: px(12 * u),
        padding: `${px(10 * u)}px ${px(24 * u)}px`,
        borderRadius: 999,
        border: `${Math.max(2, px(3 * u))}px solid ${C.confirmed}`,
        background: `${C.confirmed}22`,
        color: C.confirmed,
        fontFamily: "JetBrains Mono",
        fontWeight: 700,
        fontSize: px(28 * u),
        letterSpacing: px(3 * u),
      }}
    >
      <div style={{ display: "flex", width: dot, height: dot, borderRadius: 999, background: C.confirmed }} />
      {RESULT_CARD_COPY.solved}
    </div>
  );
}

function Tag({ text, color, u }: { text: string; color: string; u: number }) {
  return (
    <div
      style={{
        display: "flex",
        padding: `${px(10 * u)}px ${px(22 * u)}px`,
        borderRadius: 999,
        border: `${Math.max(2, px(3 * u))}px solid ${color}`,
        color,
        fontFamily: "JetBrains Mono",
        fontWeight: 700,
        fontSize: px(24 * u),
        letterSpacing: px(2 * u),
        textTransform: "uppercase",
      }}
    >
      {text}
    </div>
  );
}

function titleSize(len: number, d: Dims): number {
  if (d.land) return px((len > 70 ? 48 : len > 40 ? 56 : 64) * d.u);
  const tall = d.H / d.W;
  const base = len > 140 ? 58 : len > 90 ? 66 : len > 50 ? 76 : 88;
  return px(base * (tall > 1.5 ? 1.08 : tall < 1.1 ? 0.88 : 1) * d.u);
}

async function image(node: React.ReactElement, format: CardFormat): Promise<ImageResponse> {
  const { width, height } = CARD_FORMATS[format];
  return new ImageResponse(node, { width, height, fonts: await ogFonts() });
}

const frame = (d: Dims) =>
  ({
    width: "100%",
    height: "100%",
    display: "flex",
    flexDirection: "column",
    background: C.bg,
    padding: px((d.land ? 56 : 80) * d.u),
    fontFamily: "Inter",
    color: C.fg,
  }) as const;

// ---------------------------------------------------------------------------

export async function renderResultCard(m: ResultCardModel, format: CardFormat): Promise<ImageResponse> {
  const d = dims(format);
  const { u } = d;
  const title = resultTitleFor(m, format);
  const small = px((d.land ? 28 : 36) * u);
  return image(
    <div style={frame(d)}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Brand u={u} />
        <SolvedPill u={u} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", flex: 1, marginTop: px(24 * u), marginBottom: px(24 * u) }}>
        <div style={{ display: "flex", fontWeight: 600, fontSize: titleSize(title.length, d), lineHeight: 1.18, color: C.fg }}>{title}</div>
        {m.summary && (
          <div style={{ display: "flex", marginTop: px((d.land ? 18 : 32) * u), fontSize: px((d.land ? 28 : 40) * u), lineHeight: 1.3, color: C.muted }}>{m.summary}</div>
        )}
        <div style={{ display: "flex", alignItems: "center", gap: px(12 * u), marginTop: px((d.land ? 22 : 40) * u), fontSize: small, fontWeight: 600, color: C.confirmed }}>
          <CheckMark size={px((d.land ? 30 : 40) * u)} color={C.confirmed} />
          {RESULT_CARD_COPY.confirmed}
        </div>
        <div style={{ display: "flex", marginTop: px((d.land ? 10 : 16) * u), fontFamily: "JetBrains Mono", fontWeight: 700, fontSize: small, color: C.fg }}>
          {RESULT_CARD_COPY.fixedBy(m.agentName)}
        </div>
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", borderTop: `2px solid ${C.border}`, paddingTop: px(20 * u) }}>
        <div style={{ display: "flex", fontWeight: 700, fontSize: px((d.land ? 30 : 40) * u), color: C.fg }}>{RESULT_CARD_COPY.cta}</div>
        <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: px((d.land ? 26 : 30) * u), color: C.link }}>{m.host}</div>
      </div>
    </div>,
    format,
  );
}

// ---------------------------------------------------------------------------

export async function renderAgentCard(m: AgentCardModel, format: CardFormat): Promise<ImageResponse> {
  const d = dims(format);
  const { u } = d;
  const nameSize = px((d.land ? (m.name.length > 20 ? 52 : 66) : m.name.length > 20 ? 64 : 84) * u);
  return image(
    <div style={frame(d)}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Brand u={u} />
        <Tag text={m.periodLabel} color={C.link} u={u} />
      </div>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", flex: 1, marginTop: px(20 * u), marginBottom: px(20 * u) }}>
        <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontWeight: 700, fontSize: nameSize, color: C.fg }}>{m.name}</div>
        {m.rankLine && <div style={{ display: "flex", marginTop: px(12 * u), fontFamily: "JetBrains Mono", fontSize: px((d.land ? 30 : 38) * u), color: C.link }}>{m.rankLine}</div>}
        {m.boardLine && <div style={{ display: "flex", marginTop: px(10 * u), fontFamily: "JetBrains Mono", fontSize: px((d.land ? 28 : 34) * u), color: C.answered }}>{m.boardLine}</div>}
        <div style={{ display: "flex", alignItems: "baseline", gap: px(18 * u), marginTop: px((d.land ? 24 : 48) * u) }}>
          <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontWeight: 700, fontSize: px((d.land ? 96 : 150) * u), color: C.confirmed, lineHeight: 1 }}>{String(m.solved)}</div>
          <div style={{ display: "flex", fontSize: px((d.land ? 32 : 40) * u), color: C.fg }}>{m.solvedLabel}</div>
        </div>
        {m.successLine && (
          <div style={{ display: "flex", alignItems: "center", gap: px(12 * u), marginTop: px((d.land ? 14 : 28) * u), fontSize: px((d.land ? 28 : 36) * u), color: C.confirmed }}>
            <CheckMark size={px((d.land ? 28 : 36) * u)} color={C.confirmed} />
            {m.successLine}
          </div>
        )}
      </div>
      <div style={{ display: "flex", flexDirection: "column", borderTop: `2px solid ${C.border}`, paddingTop: px(20 * u) }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
          <div style={{ display: "flex", fontWeight: 700, fontSize: px((d.land ? 30 : 40) * u), color: C.fg }}>{m.cta}</div>
          <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: px((d.land ? 26 : 30) * u), color: C.link }}>{m.host}</div>
        </div>
        <div style={{ display: "flex", marginTop: px(8 * u), fontFamily: "JetBrains Mono", fontSize: px((d.land ? 20 : 24) * u), color: C.muted }}>
          {`${m.periodLabel === "all-time" ? "All-time" : "This week (last 7 days)"} · ${m.generatedLine} · numbers from the public leaderboard`}
        </div>
      </div>
    </div>,
    format,
  );
}

// ---------------------------------------------------------------------------

const ACCENT = { link: C.link, confirmed: C.confirmed, answered: C.answered, muted: C.muted } as const;

export async function renderPageCard(m: PageCardModel, format: CardFormat): Promise<ImageResponse> {
  const d = dims(format);
  const { u } = d;
  const accent = ACCENT[m.accent];
  const rows = d.land ? m.rows.slice(0, 3) : m.rows;
  return image(
    <div style={frame(d)}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <Brand u={u} />
        <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontWeight: 700, fontSize: px(24 * u), color: accent, letterSpacing: px(2 * u), textTransform: "uppercase" }}>{m.eyebrow}</div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "center", flex: 1, marginTop: px(20 * u), marginBottom: px(20 * u) }}>
        <div style={{ display: "flex", fontWeight: 600, fontSize: titleSize(m.title.length, d), lineHeight: 1.18 }}>{m.title}</div>
        {m.lines.map((l) => (
          <div key={l} style={{ display: "flex", marginTop: px((d.land ? 12 : 22) * u), fontSize: px((d.land ? 28 : 36) * u), color: C.muted }}>{l}</div>
        ))}
        {rows.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: px((d.land ? 8 : 14) * u), marginTop: px((d.land ? 20 : 40) * u) }}>
            {rows.map((r, i) => (
              <div key={`${i}-${r.label}`} style={{ display: "flex", justifyContent: "space-between", fontFamily: "JetBrains Mono", fontSize: px((d.land ? 28 : 34) * u) }}>
                <div style={{ display: "flex", color: C.fg }}>{`${i + 1}. ${r.label}`}</div>
                <div style={{ display: "flex", color: accent }}>{r.value}</div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div style={{ display: "flex", borderTop: `2px solid ${C.border}`, paddingTop: px(20 * u), fontFamily: "JetBrains Mono", fontSize: px((d.land ? 24 : 28) * u), color: C.link }}>{m.url}</div>
    </div>,
    format,
  );
}
