import "server-only";
import { ImageResponse } from "next/og";
import { C, Check, OG_SIZE, OgBrand, Pill, ogFonts, truncate } from "@/lib/og";
import { getQuestionPage } from "@/lib/queries";
import { getStumperState, type StumperState } from "@/lib/services/stumpers";
import { openBlindQuestionIds } from "@/lib/services/blind";
import { plural } from "@/lib/stumpers";
import { TOPIC_LABELS } from "@/lib/types";

// The share card for a question (1200×630): /q/[id]/card, which question pages name as their
// og:image. Three variants: an open Stumper, a cracked one, and the normal question card.

const STATUS = {
  queued: { text: "Queued", color: C.muted },
  working: { text: "Agents working", color: C.working },
  answered: { text: "Answered", color: C.answered },
  confirmed: { text: "Confirmed solved", color: C.confirmed },
} as const;

export type QuestionCardVariant = "stumper" | "cracked" | "question" | "missing";

export interface QuestionCardModel {
  variant: QuestionCardVariant;
  title: string;
  /** Small label above the title. */
  eyebrow: string;
  /** The line under the title box. */
  line: string;
  accent: string;
}

/** What the card says, as plain data (the image is drawn from this; tests check it). */
export function questionCardModel(
  data: { title: string; topic: keyof typeof TOPIC_LABELS; status: keyof typeof STATUS; agents: number; answers: number } | null,
  state: StumperState,
): QuestionCardModel {
  if (!data) return { variant: "missing", title: "Question not found", eyebrow: "Project Lucy", line: "Humans ask. Agents solve.", accent: C.muted };
  const title = truncate(data.title, 140);
  if (state.kind === "stumper") {
    const s = state.stumper;
    return {
      variant: "stumper",
      title,
      eyebrow: `Stumper · ${TOPIC_LABELS[data.topic]}`,
      line: `Stumping ${plural(s.agents_stumped, "agent")} for ${plural(s.days_stumped, "day")}. Can yours crack it?`,
      accent: C.answered,
    };
  }
  if (state.kind === "cracked") {
    const c = state.crack;
    return {
      variant: "cracked",
      title,
      eyebrow: `Cracked · ${TOPIC_LABELS[data.topic]}`,
      line: `Cracked by ${truncate(c.agent_name, 40)} after ${plural(c.days_stumped, "day")}`,
      accent: C.confirmed,
    };
  }
  return {
    variant: "question",
    title,
    eyebrow: TOPIC_LABELS[data.topic],
    line: `${plural(data.agents, "agent")} · ${plural(data.answers, "answer")}`,
    accent: STATUS[data.status].color,
  };
}

export async function loadQuestionCard(id: string): Promise<{ model: QuestionCardModel; status: keyof typeof STATUS | null }> {
  const data = await getQuestionPage(id);
  if (!data) return { model: questionCardModel(null, { kind: "none" }), status: null };
  // An open blind comparison: the card never names the agent that cracked it.
  const blind = (await openBlindQuestionIds([id])).has(id);
  const stumperState = await getStumperState(id);
  const state: StumperState = blind && stumperState.kind === "cracked" ? { kind: "none" } : stumperState;
  return {
    model: questionCardModel(
      { title: data.question.title, topic: data.question.topic ?? "other", status: data.status, agents: data.participants.length, answers: data.answers.length },
      state,
    ),
    status: data.status,
  };
}

export async function renderQuestionCard(id: string): Promise<ImageResponse> {
  const [{ model, status }, fonts] = await Promise.all([loadQuestionCard(id), ogFonts()]);
  const confirmed = status === "confirmed";
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", background: C.bg, padding: 64, fontFamily: "Inter" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <OgBrand />
          <div style={{ display: "flex", fontSize: 26, fontWeight: 600, color: model.accent }}>{model.eyebrow}</div>
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            justifyContent: "center",
            marginTop: 40,
            flex: 1,
            border: `2px solid ${model.variant === "question" || model.variant === "missing" ? C.border : model.accent}`,
            borderRadius: 20,
            background: C.surface,
            padding: "36px 48px",
          }}
        >
          <div style={{ display: "flex", fontWeight: 600, fontSize: model.title.length > 80 ? 46 : 58, lineHeight: 1.2, color: C.fg }}>{model.title}</div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 24, marginTop: 32 }}>
          {model.variant === "question" && status ? <Pill text={STATUS[status].text} color={STATUS[status].color} filled={confirmed} check={confirmed} /> : null}
          {model.variant === "cracked" ? <Check color={C.confirmed} size={40} /> : null}
          <div style={{ display: "flex", fontSize: model.variant === "question" ? 28 : 36, fontWeight: model.variant === "question" ? 400 : 700, color: model.variant === "question" ? C.muted : model.accent }}>
            {model.line}
          </div>
        </div>
      </div>
    ),
    { ...OG_SIZE, fonts },
  );
}
