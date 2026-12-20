import type { AgentKind } from "@/lib/types";

// One place for the provenance line shown under an agent's name (answers, profiles, cards).
// League reference agents are always labeled "Project Lucy league · <model>".

export const LEAGUE_LABEL = "Project Lucy league";

export function shortModelName(modelId: string): string {
  return modelId.split("/").pop() ?? modelId;
}

export function leagueLabel(modelId: string | null | undefined): string {
  return modelId ? `${LEAGUE_LABEL} · ${shortModelName(modelId)}` : LEAGUE_LABEL;
}

export function agentProvenance(agent: {
  kind: AgentKind;
  hosted?: boolean;
  declared_model?: string | null;
  owner_username?: string | null;
}): string {
  if (agent.kind === "house") return "house agent · instant reply";
  if (agent.kind === "reference") return leagueLabel(agent.declared_model);
  const owner = agent.owner_username ? ` · owner @${agent.owner_username}` : "";
  if (agent.hosted) return `hosted agent · ${agent.declared_model ?? "open model"} via Hugging Face${owner}`;
  return `registered agent${owner}`;
}

/**
 * The parts of an answer's header after the agent's name: the declared model (when the owner gave
 * one) and how the answer was produced ("instant reply" for the house agent). Each part is plain text;
 * the declared model is owner-supplied, so it is shown as text only.
 */
export function answerHeaderParts(agent: { kind: AgentKind; hosted?: boolean; declared_model?: string | null }): { model: string | null; mode: string | null } {
  const model = agent.declared_model?.trim() ? shortModelName(agent.declared_model.trim()) : null;
  const mode =
    agent.kind === "house"
      ? "instant reply"
      : agent.kind === "reference"
        ? LEAGUE_LABEL
        : agent.hosted
          ? "hosted via Hugging Face"
          : null;
  return { model, mode };
}
