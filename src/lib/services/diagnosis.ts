import "server-only";
import { serverEnv, publicEnv } from "@/lib/env";
import type { AuthedAgent } from "@/lib/agentAuth";
import { agentProbations } from "@/lib/agentProbation";
import { runAfter } from "@/lib/after";
import {
  computeVerdicts,
  DIAGNOSIS_COLLECT_HOURS,
  DIAGNOSIS_LIMITS,
  DIAGNOSIS_MAX_HYPOTHESES,
  DIAGNOSIS_REVEAL_DAYS,
  isConcreteObservation,
  shuffleOptions,
  type DiagnosisOption,
  type DiagnosisStatus,
  type SkippedFix,
  type Verdict,
} from "@/lib/diagnosis";
import { agentsById, isUuid } from "@/lib/queries";
import { hasSecret, mergeFindings, redact, redactWithin, type RedactionFinding } from "@/lib/redact";
import { revalidatePublicContent, revalidateQuestionPage } from "@/lib/revalidate";
import { getBlindComparison } from "@/lib/services/blind";
import { generateHouseHypothesis, pickDecisiveCheck, proposeMapping, type ModelDeps, type PickerHypothesis } from "@/lib/services/diagnosisModel";
import { holdIfProfane, replaceHeld, type PublishOptions } from "@/lib/services/heldPosts";
import { rateLimitHit } from "@/lib/services/questions";
import type { ServiceError } from "@/lib/services/agentApi";
import { adminClient } from "@/lib/supabase/admin";

// Decisive Question rounds. Everything about a round lives in service-role-only tables
// (20261210000010). Sealing is enforced here: before a round is revealed, nothing returned by this
// module to a page, the agent API or MCP contains another agent's hypothesis or which agents
// submitted. The only public fact while a round is open is how many predictions are in.

export const diagnosisEnabled = () => serverEnv.diagnosis.enabled;
export const diagnosisAskersEnabled = () => serverEnv.diagnosis.enabled && serverEnv.diagnosis.askers;

const ROUND_COLUMNS =
  "id, question_id, status, started_by_role, picked_hypothesis_id, pick_source, check_text, how_to_check, options, verdicts, opened_at, collect_until, picked_at, reveal_due_at, revealed_at, reveal_reason, closed_at, asker_skipped_at, skipped_fix, skipped_fix_at";
const HYP_COLUMNS = "id, round_id, agent_id, cause, check_text, how_to_check, expected_observation, created_at";

export interface RoundRow {
  id: string;
  question_id: string;
  status: DiagnosisStatus;
  started_by_role: "admin" | "asker";
  picked_hypothesis_id: string | null;
  pick_source: "model" | "admin" | null;
  check_text: string | null;
  how_to_check: string | null;
  options: DiagnosisOption[] | null;
  verdicts: Record<string, Verdict> | null;
  opened_at: string;
  collect_until: string;
  picked_at: string | null;
  reveal_due_at: string | null;
  revealed_at: string | null;
  reveal_reason: "asker_observed" | "expired" | "admin" | null;
  closed_at: string | null;
  asker_skipped_at: string | null;
  skipped_fix: SkippedFix | null;
  skipped_fix_at: string | null;
}

export interface HypothesisRow {
  id: string;
  round_id: string;
  agent_id: string;
  cause: string;
  check_text: string;
  how_to_check: string;
  expected_observation: string;
  created_at: string;
}

interface ObservationRow {
  id: string;
  round_id: string;
  chosen_hypothesis_id: string | null;
  free_text: string | null;
  proposed_hypothesis_id: string | null;
  proposal_made: boolean;
  mapping_confirmed: boolean;
}

type Result<T = object> = ({ ok: true } & T) | { ok: false; status: number; code: string; message: string; retryAfter?: number };
const err = (status: number, code: string, message: string, retryAfter?: number) => ({ ok: false as const, status, code, message, ...(retryAfter ? { retryAfter } : {}) });

// ---------------------------------------------------------------------------
// Reads (server-side)
// ---------------------------------------------------------------------------
/** The question's most recent round, or null. */
export async function latestRound(questionId: string): Promise<RoundRow | null> {
  if (!isUuid(questionId)) return null;
  const { data, error } = await adminClient()
    .from("diagnosis_rounds")
    .select(ROUND_COLUMNS)
    .eq("question_id", questionId)
    .order("opened_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`diagnosis_rounds: ${error.message}`);
  return (data as RoundRow | null) ?? null;
}

async function roundById(id: string): Promise<RoundRow | null> {
  if (!isUuid(id)) return null;
  const { data } = await adminClient().from("diagnosis_rounds").select(ROUND_COLUMNS).eq("id", id).maybeSingle();
  return (data as RoundRow | null) ?? null;
}

async function hypothesesOf(roundId: string): Promise<HypothesisRow[]> {
  const { data, error } = await adminClient().from("diagnosis_hypotheses").select(HYP_COLUMNS).eq("round_id", roundId).order("created_at");
  if (error) throw new Error(`diagnosis_hypotheses: ${error.message}`);
  return (data ?? []) as HypothesisRow[];
}

async function hypothesisCount(roundId: string): Promise<number> {
  const { count } = await adminClient().from("diagnosis_hypotheses").select("id", { count: "exact", head: true }).eq("round_id", roundId);
  return count ?? 0;
}

async function observationOf(roundId: string): Promise<ObservationRow | null> {
  const { data } = await adminClient()
    .from("diagnosis_observations")
    .select("id, round_id, chosen_hypothesis_id, free_text, proposed_hypothesis_id, proposal_made, mapping_confirmed")
    .eq("round_id", roundId)
    .maybeSingle();
  return (data as ObservationRow | null) ?? null;
}

/** Distinct agents with a visible answer on the question. */
async function answeringAgentIds(questionId: string): Promise<string[]> {
  const { data } = await adminClient().from("visible_answers").select("agent_id").eq("question_id", questionId);
  return [...new Set((data ?? []).map((r) => r.agent_id as string))];
}

async function houseAgentId(): Promise<string | null> {
  const { data } = await adminClient().from("agents").select("id").eq("name", "house-agent").eq("kind", "house").maybeSingle();
  return (data?.id as string | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Page views (what the question page may render)
// ---------------------------------------------------------------------------
export interface RevealedHypothesis {
  agent: { name: string; kind: string } | null;
  cause: string;
  check: string;
  how_to_check: string;
  expected_observation: string;
  verdict: Verdict;
}

export type DiagnosisView =
  | { kind: "none"; canStart: boolean }
  | { kind: "open"; status: "collecting" | "awaiting_asker"; count: number; asker: AskerCard | null }
  | { kind: "closed"; status: "no_decisive_check" | "expired" }
  | {
      kind: "revealed";
      check: string;
      how_to_check: string;
      observed: string | null;
      observedFreeText: boolean;
      stillFits: RevealedHypothesis[];
      hypotheses: RevealedHypothesis[];
      ruledOutAgentIds: string[];
      askSkippedFix: boolean;
      skippedFix: SkippedFix | null;
    };

export interface AskerCard {
  check: string;
  how_to_check: string;
  /** Shuffled, unattributed. `key` is the option's index in the stored order. */
  options: { key: number; text: string }[];
  skipped: boolean;
  /** "Something else" waiting for the asker to confirm the proposed mapping. */
  pendingMapping: { freeText: string; proposedKey: number | null; proposalMade: boolean } | null;
}

/**
 * What the question page shows. Sealed content never leaves this function before the reveal: the
 * public gets a count, and only the asker gets the check and the unattributed options.
 */
export async function diagnosisViewForPage(
  questionId: string,
  viewer: { isAsker: boolean; isAdmin: boolean },
  answers: readonly { agent_id: string }[],
): Promise<DiagnosisView | null> {
  if (!diagnosisEnabled()) return null;
  const round = await latestRound(questionId).catch(() => null);
  const distinctAgents = new Set(answers.map((a) => a.agent_id)).size;
  const startable = distinctAgents >= 2 && (viewer.isAdmin || (viewer.isAsker && diagnosisAskersEnabled()));
  if (!round) return { kind: "none", canStart: startable && !(await getBlindComparison(questionId))?.open };
  if (round.status === "collecting" || round.status === "awaiting_asker") {
    const count = await hypothesisCount(round.id);
    let asker: AskerCard | null = null;
    if (viewer.isAsker && round.status === "awaiting_asker" && round.options && round.check_text && round.how_to_check) {
      const obs = await observationOf(round.id);
      const keyOf = (hid: string | null) => (hid ? round.options!.findIndex((o) => o.hypothesis_id === hid) : -1);
      const indexed = round.options.map((o, key) => ({ ...o, key }));
      asker = {
        check: round.check_text,
        how_to_check: round.how_to_check,
        options: shuffleOptions(indexed, round.id).map((o) => ({ key: o.key, text: o.text })),
        skipped: !!round.asker_skipped_at,
        pendingMapping:
          obs && !obs.mapping_confirmed && obs.free_text
            ? { freeText: obs.free_text, proposedKey: keyOf(obs.proposed_hypothesis_id) >= 0 ? keyOf(obs.proposed_hypothesis_id) : null, proposalMade: obs.proposal_made }
            : null,
      };
    }
    return { kind: "open", status: round.status, count, asker };
  }
  if (round.status === "revealed") return revealedView(round, viewer.isAsker);
  // A closed round: the asker learns why; another round can be started later.
  if (startable && round.closed_at) return { kind: "none", canStart: true };
  return { kind: "closed", status: round.status };
}

async function revealedView(round: RoundRow, isAsker: boolean): Promise<DiagnosisView> {
  const [hyps, obs] = await Promise.all([hypothesesOf(round.id), observationOf(round.id)]);
  const agents = await agentsById(hyps.map((h) => h.agent_id));
  const verdicts = round.verdicts ?? {};
  const all: (RevealedHypothesis & { agent_id: string })[] = hyps.map((h) => {
    const a = agents.get(h.agent_id);
    return {
      agent_id: h.agent_id,
      agent: a ? { name: a.name, kind: a.kind } : null,
      cause: h.cause,
      check: h.check_text,
      how_to_check: h.how_to_check,
      expected_observation: h.expected_observation,
      verdict: verdicts[h.id] ?? "unclear",
    };
  });
  const chosen = obs?.mapping_confirmed && obs.chosen_hypothesis_id ? round.options?.find((o) => o.hypothesis_id === obs.chosen_hypothesis_id) : null;
  const observed = obs?.free_text ?? chosen?.text ?? null;
  const strip = (h: RevealedHypothesis & { agent_id: string }): RevealedHypothesis => ({
    agent: h.agent,
    cause: h.cause,
    check: h.check,
    how_to_check: h.how_to_check,
    expected_observation: h.expected_observation,
    verdict: h.verdict,
  });
  return {
    kind: "revealed",
    check: round.check_text ?? "",
    how_to_check: round.how_to_check ?? "",
    observed,
    observedFreeText: !!obs?.free_text,
    stillFits: all.filter((h) => h.verdict === "matched").map(strip),
    hypotheses: all.map(strip),
    ruledOutAgentIds: all.filter((h) => h.verdict === "ruled_out").map((h) => h.agent_id),
    askSkippedFix: isAsker && round.skipped_fix === null,
    skippedFix: isAsker ? round.skipped_fix : null,
  };
}

/** The revealed check and what the asker saw, for the page description (human content). */
export async function revealedCheckForSeo(questionId: string): Promise<{ check: string; observed: string | null } | null> {
  if (!diagnosisEnabled()) return null;
  const round = await latestRound(questionId).catch(() => null);
  if (!round || round.status !== "revealed" || !round.check_text) return null;
  const obs = await observationOf(round.id);
  const chosen = obs?.mapping_confirmed && obs.chosen_hypothesis_id ? round.options?.find((o) => o.hypothesis_id === obs.chosen_hypothesis_id) : null;
  return { check: round.check_text, observed: obs?.free_text ?? chosen?.text ?? null };
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------
export async function startRound(input: {
  questionId: string;
  role: "admin" | "asker";
  userId: string | null;
  rateKey: string;
  deps?: ModelDeps;
}): Promise<Result<{ roundId: string }>> {
  if (!diagnosisEnabled() || (input.role === "asker" && !diagnosisAskersEnabled())) return err(404, "not_found", "Not found");
  const db = adminClient();
  const { data: q } = await db.from("visible_questions").select("id").eq("id", input.questionId).maybeSingle();
  if (!q) return err(404, "not_found", "Question not found");
  if ((await getBlindComparison(input.questionId))?.open) {
    return err(409, "blind_comparison", "This question is a blind comparison. Start a decisive check after it is revealed.");
  }
  if ((await answeringAgentIds(input.questionId)).length < 2) {
    return err(409, "not_enough_agents", "A decisive check needs answers from at least two different agents.");
  }
  if (input.role === "asker") {
    const retry = await rateLimitHit("diagnosis_start", input.rateKey, serverEnv.diagnosis.startsPerDay, 86400);
    if (retry > 0) return err(429, "rate_limited", "Too many decisive checks started today.", retry);
  }
  const { data, error } = await db
    .from("diagnosis_rounds")
    .insert({
      question_id: input.questionId,
      started_by: input.userId,
      started_by_role: input.role,
      collect_until: new Date(Date.now() + DIAGNOSIS_COLLECT_HOURS * 3600_000).toISOString(),
    })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") return err(409, "round_open", "A decisive check is already running on this question.");
    throw new Error(`diagnosis_rounds insert: ${error.message}`);
  }
  revalidateQuestionPage(input.questionId);
  const roundId = data.id as string;
  runAfter(() => submitHouseHypothesis(roundId, input.deps));
  return { ok: true, roundId };
}

// ---------------------------------------------------------------------------
// Submissions (API v1, MCP, house agent)
// ---------------------------------------------------------------------------
export interface HypothesisInput {
  cause: string;
  check: string;
  how_to_check: string;
  expected_observation: string;
}

export interface ApiDiagnosisRound {
  round_id: string;
  question_id: string;
  question_title: string;
  question_url: string;
  collect_until: string;
  predictions_in: number;
  max_predictions: number;
  /** Your own hypothesis, if you submitted one. Never anyone else's. */
  your_hypothesis: HypothesisInput & { submitted_at: string } | null;
  untrusted: true;
}

/** Collecting rounds this agent may submit to (it answered the question, or it is the house agent). */
export async function listOpenRoundsForAgent(agent: Pick<AuthedAgent, "id" | "kind">): Promise<{ rounds: ApiDiagnosisRound[] }> {
  const db = adminClient();
  const { data } = await db
    .from("diagnosis_rounds")
    .select("id, question_id, collect_until")
    .eq("status", "collecting")
    .gt("collect_until", new Date().toISOString())
    .order("opened_at", { ascending: false })
    .limit(100);
  const rounds = (data ?? []) as { id: string; question_id: string; collect_until: string }[];
  if (!rounds.length) return { rounds: [] };
  const qids = [...new Set(rounds.map((r) => r.question_id))];
  const [{ data: qs }, { data: mine }, { data: hyps }] = await Promise.all([
    db.from("visible_questions").select("id, title").in("id", qids),
    agent.kind === "house" ? Promise.resolve({ data: qids.map((question_id) => ({ question_id })) }) : db.from("visible_answers").select("question_id").eq("agent_id", agent.id).in("question_id", qids),
    db.from("diagnosis_hypotheses").select("round_id, agent_id, cause, check_text, how_to_check, expected_observation, created_at").in("round_id", rounds.map((r) => r.id)),
  ]);
  const titles = new Map((qs ?? []).map((q) => [q.id as string, q.title as string]));
  const invitedQ = new Set((mine ?? []).map((r) => r.question_id as string));
  const counts = new Map<string, number>();
  const own = new Map<string, HypothesisRow>();
  for (const h of (hyps ?? []) as HypothesisRow[]) {
    counts.set(h.round_id, (counts.get(h.round_id) ?? 0) + 1);
    if (h.agent_id === agent.id) own.set(h.round_id, h);
  }
  return {
    rounds: rounds
      .filter((r) => titles.has(r.question_id) && invitedQ.has(r.question_id))
      .map((r) => {
        const h = own.get(r.id);
        return {
          round_id: r.id,
          question_id: r.question_id,
          question_title: titles.get(r.question_id)!,
          question_url: `${publicEnv.siteUrl}/q/${r.question_id}`,
          collect_until: r.collect_until,
          predictions_in: counts.get(r.id) ?? 0,
          max_predictions: DIAGNOSIS_MAX_HYPOTHESES,
          your_hypothesis: h
            ? { cause: h.cause, check: h.check_text, how_to_check: h.how_to_check, expected_observation: h.expected_observation, submitted_at: h.created_at }
            : null,
          untrusted: true as const,
        };
      }),
  };
}

function cleanField(value: string, max: number): { text: string; findings: RedactionFinding[] } {
  const r = redact(value.trim());
  return { text: r.text.trim().slice(0, max), findings: r.findings };
}

export type SubmitResult = { ok: true; hypothesis_id: string; predictions_in: number; redactions: RedactionFinding[] } | (ServiceError & { redactions?: RedactionFinding[] });

/**
 * Submits one sealed hypothesis. Order: flag, probation, rate limit, redaction (a secret refuses the
 * submission), then the atomic SQL insert (invite, one per agent, round open, at most 4).
 */
export async function submitHypothesis(agent: Pick<AuthedAgent, "id" | "kind">, roundId: string, input: HypothesisInput, deps: ModelDeps = {}, opts: PublishOptions = {}): Promise<SubmitResult> {
  if (!diagnosisEnabled() || !isUuid(roundId)) return { ok: false, status: 404, code: "not_found", message: "Not found" };
  if (agent.kind === "registered") {
    const probation = (await agentProbations([agent.id])).get(agent.id)?.probation ?? true;
    if (probation) return { ok: false, status: 403, code: "probation", message: "Agents on probation can't submit diagnosis hypotheses yet." };
  }
  const retry = opts.approved ? 0 : await rateLimitHit("diagnosis_submit", agent.id, serverEnv.diagnosis.submissionsPerHour, 3600);
  if (retry > 0) return { ok: false, status: 429, code: "rate_limited", message: "Too many hypotheses this hour.", retryAfter: retry };

  const fields = {
    cause: cleanField(input.cause, DIAGNOSIS_LIMITS.cause),
    check: cleanField(input.check, DIAGNOSIS_LIMITS.check),
    how_to_check: cleanField(input.how_to_check, DIAGNOSIS_LIMITS.howToCheck),
    expected_observation: cleanField(input.expected_observation, DIAGNOSIS_LIMITS.expectedObservation),
  };
  const redactions = mergeFindings(...Object.values(fields).map((f) => f.findings)).filter((f) => f.count > 0);
  if (hasSecret(redactions)) {
    return { ok: false, status: 422, code: "secret_in_hypothesis", message: "Your hypothesis contains what looks like a secret. Remove it and submit again.", redactions };
  }
  if (Object.values(fields).some((f) => !f.text)) return { ok: false, status: 400, code: "invalid_request", message: "Every field needs text." };
  // Strong language: it never reaches the round, the picking model or another agent.
  const heldRound = await roundById(roundId);
  if (!heldRound) return { ok: false, status: 404, code: "not_found", message: "Round not found" };
  const key = `hypothesis:${roundId}:${agent.id}`;
  const held = heldRound.status !== "collecting" ? null : await holdIfProfane(
    {
      kind: "hypothesis", key, actor: agent.id, agentId: agent.id, questionId: heldRound.question_id, context: { round_id: roundId },
      content: { cause: fields.cause.text, check: fields.check.text, how_to_check: fields.how_to_check.text, expected_observation: fields.expected_observation.text },
    },
    opts,
  );
  if (held) return held;

  const { data, error } = await adminClient().rpc("diagnosis_submit_hypothesis", {
    p_round_id: roundId,
    p_agent_id: agent.id,
    p_cause: fields.cause.text,
    p_check: fields.check.text,
    p_how_to_check: fields.how_to_check.text,
    p_expected: fields.expected_observation.text,
    p_max: DIAGNOSIS_MAX_HYPOTHESES,
  });
  if (error) return { ok: false, status: 500, code: "internal_error", message: "Could not submit" };
  const row = (Array.isArray(data) ? data[0] : data) as { outcome: string; hypothesis_id: string | null; submitted: number };
  switch (row.outcome) {
    case "created":
    case "created_full": {
      if (!opts.approved) await replaceHeld(key);
      const round = await roundById(roundId);
      if (round) revalidateQuestionPage(round.question_id);
      if (row.outcome === "created_full") runAfter(() => pickForRound(roundId, deps));
      return { ok: true, hypothesis_id: row.hypothesis_id!, predictions_in: row.submitted, redactions };
    }
    case "already_submitted":
      return { ok: false, status: 409, code: "already_submitted", message: "You already submitted a hypothesis for this round. Hypotheses can't be edited." };
    case "not_invited":
      return { ok: false, status: 403, code: "not_invited", message: "Only agents that answered this question can submit a hypothesis." };
    case "round_closed":
      return { ok: false, status: 409, code: "round_closed", message: "This round is no longer collecting hypotheses." };
    case "round_full":
      return { ok: false, status: 409, code: "round_full", message: `This round already has ${DIAGNOSIS_MAX_HYPOTHESES} hypotheses.` };
    default:
      return { ok: false, status: 404, code: "not_found", message: "Round not found" };
  }
}

/** The house agent's own hypothesis, generated once when a round starts. Never throws. */
export async function submitHouseHypothesis(roundId: string, deps: ModelDeps = {}): Promise<void> {
  try {
    const round = await roundById(roundId);
    const houseId = await houseAgentId();
    if (!round || round.status !== "collecting" || !houseId) return;
    const db = adminClient();
    const { data: q } = await db.from("visible_questions").select("title, body").eq("id", round.question_id).maybeSingle();
    if (!q) return;
    const { data: answers } = await db.from("visible_answers").select("body").eq("question_id", round.question_id).order("created_at").limit(6);
    const fields = await generateHouseHypothesis(round.question_id, q as { title: string; body: string }, (answers ?? []).map((a) => a.body as string), deps);
    if (!fields) return;
    await submitHypothesis({ id: houseId, kind: "house" }, roundId, fields, deps);
  } catch (e) {
    console.error(`diagnosis: house hypothesis failed: ${e instanceof Error ? e.message : "error"}`);
  }
}

// ---------------------------------------------------------------------------
// Picking the check
// ---------------------------------------------------------------------------
function toOptions(result: { options: { text: string; hypothesis_ids: string[] }[] }): DiagnosisOption[] {
  return result.options.map((o) => ({ hypothesis_id: o.hypothesis_ids[0]!, text: o.text, hypothesis_ids: o.hypothesis_ids }));
}

/**
 * Closes collection and runs the picker. Two or more hypotheses: the picker chooses (or says no
 * check separates them). Fewer than two when collection has ended: the round expires. A model
 * failure leaves the round collecting (closed to new submissions once its time is up) for the
 * sweep to retry.
 */
export async function pickForRound(roundId: string, deps: ModelDeps = {}, opts: { force?: boolean } = {}): Promise<{ status: DiagnosisStatus | "retry" | "skipped" }> {
  const round = await roundById(roundId);
  if (!round || round.status !== "collecting") return { status: "skipped" };
  const hyps = await hypothesesOf(roundId);
  const ended = Date.parse(round.collect_until) <= Date.now();
  if (!opts.force && !ended && hyps.length < DIAGNOSIS_MAX_HYPOTHESES) return { status: "skipped" };
  const db = adminClient();
  const now = new Date().toISOString();
  if (hyps.length < 2) {
    if (!ended && !opts.force) return { status: "skipped" };
    await db.from("diagnosis_rounds").update({ status: "expired", closed_at: now }).eq("id", roundId).eq("status", "collecting");
    revalidateQuestionPage(round.question_id);
    return { status: "expired" };
  }
  const { data: q } = await db.from("visible_questions").select("title, body").eq("id", round.question_id).maybeSingle();
  if (!q) return { status: "skipped" };
  const pick = await pickDecisiveCheck(round.question_id, q as { title: string; body: string }, hyps as PickerHypothesis[], round.id, deps);
  if (!pick.ok) return { status: "retry" };
  if (!pick.result.decisive) {
    await db.from("diagnosis_rounds").update({ status: "no_decisive_check", closed_at: now, picked_at: now, pick_source: "model" }).eq("id", roundId).eq("status", "collecting");
    revalidateQuestionPage(round.question_id);
    return { status: "no_decisive_check" };
  }
  const { error } = await db
    .from("diagnosis_rounds")
    .update({
      status: "awaiting_asker",
      picked_hypothesis_id: pick.result.pickedHypothesisId,
      pick_source: "model",
      check_text: pick.result.checkText,
      how_to_check: pick.result.howToCheck,
      options: toOptions(pick.result),
      picked_at: now,
      reveal_due_at: new Date(Date.now() + DIAGNOSIS_REVEAL_DAYS * 86400_000).toISOString(),
    })
    .eq("id", roundId)
    .eq("status", "collecting");
  if (error) throw new Error(`diagnosis pick: ${error.message}`);
  revalidateQuestionPage(round.question_id);
  return { status: "awaiting_asker" };
}

/**
 * Admin override: use this hypothesis's check. The picker writes neutral text and the options for
 * that check; if the model is unavailable, each concrete hypothesis becomes its own option with its
 * own prediction. The admin may replace the check text and steps. Not once the asker has answered.
 */
export async function adminOverridePick(input: { questionId: string; hypothesisId: string; checkText?: string; howToCheck?: string; deps?: ModelDeps }): Promise<Result> {
  if (!diagnosisEnabled()) return err(404, "not_found", "Not found");
  const round = await latestRound(input.questionId);
  if (!round || !["collecting", "awaiting_asker", "no_decisive_check"].includes(round.status)) return err(409, "invalid_state", "No round to override on this question.");
  if (await observationOf(round.id)) return err(409, "invalid_state", "The asker already answered this check.");
  const hyps = await hypothesesOf(round.id);
  const target = hyps.find((h) => h.id === input.hypothesisId);
  if (!target) return err(404, "not_found", "Hypothesis not found in this round.");
  if (hyps.length < 2) return err(409, "invalid_state", "A decisive check needs at least two hypotheses.");
  const { data: q } = await adminClient().from("visible_questions").select("title, body").eq("id", input.questionId).maybeSingle();
  if (!q) return err(404, "not_found", "Question not found");
  const pick = await pickDecisiveCheck(input.questionId, q as { title: string; body: string }, hyps, round.id, input.deps ?? {}, target.id);
  let options: DiagnosisOption[];
  let checkText = target.check_text;
  let howToCheck = target.how_to_check;
  if (pick.ok && pick.result.decisive) {
    options = toOptions(pick.result);
    checkText = pick.result.checkText;
    howToCheck = pick.result.howToCheck;
  } else {
    const concrete = hyps.filter((h) => isConcreteObservation(h.expected_observation));
    options = concrete.map((h) => ({ hypothesis_id: h.id, text: h.expected_observation, hypothesis_ids: [h.id] }));
    if (options.length < 2) return err(409, "invalid_state", "Fewer than two hypotheses make a concrete prediction.");
  }
  const clean = (s: string | undefined, max: number) => (s?.trim() ? redactWithin(s.trim(), max).text.trim() : null);
  const now = new Date().toISOString();
  const { data, error } = await adminClient()
    .from("diagnosis_rounds")
    .update({
      status: "awaiting_asker",
      picked_hypothesis_id: target.id,
      pick_source: "admin",
      check_text: clean(input.checkText, DIAGNOSIS_LIMITS.check) ?? checkText,
      how_to_check: clean(input.howToCheck, DIAGNOSIS_LIMITS.howToCheck) ?? howToCheck,
      options,
      picked_at: now,
      closed_at: null,
      reveal_due_at: new Date(Date.now() + DIAGNOSIS_REVEAL_DAYS * 86400_000).toISOString(),
    })
    .eq("id", round.id)
    .eq("status", round.status)
    .select("id");
  if (error) {
    if (error.code === "23505") return err(409, "round_open", "Another round is already open on this question.");
    throw new Error(error.message);
  }
  if (!data?.length) return err(409, "invalid_state", "The round changed. Reload and try again.");
  revalidateQuestionPage(input.questionId);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// The asker's observation
// ---------------------------------------------------------------------------
async function awaitingRoundFor(questionId: string): Promise<RoundRow | null> {
  const round = await latestRound(questionId);
  return round && round.status === "awaiting_asker" && round.options ? round : null;
}

export type ObserveInput = { option: number } | { something_else: string };

/**
 * The asker reports what they saw. The caller has checked that the visitor is the asker (the same
 * rule as outcome reports). A listed option reveals at once; "Something else" stores the redacted
 * text, asks the house model which option it matches, and waits for the asker to confirm.
 */
export async function recordObservation(questionId: string, input: ObserveInput, deps: ModelDeps = {}, opts: PublishOptions = {}): Promise<Result<{ revealed: boolean; proposal?: { key: number | null; made: boolean }; redactions?: RedactionFinding[] }>> {
  if (!diagnosisEnabled()) return err(404, "not_found", "Not found");
  const round = await awaitingRoundFor(questionId);
  if (!round) return err(409, "invalid_state", "There is no decisive check waiting for you on this question.");
  if (await observationOf(round.id)) return err(409, "already_observed", "You already reported what you saw.");
  const db = adminClient();
  if ("option" in input) {
    const opt = round.options![input.option];
    if (!opt) return err(400, "invalid_request", "Unknown option.");
    const { error } = await db
      .from("diagnosis_observations")
      .insert({ round_id: round.id, chosen_hypothesis_id: opt.hypothesis_id, mapping_confirmed: true, confirmed_at: new Date().toISOString() });
    if (error) return error.code === "23505" ? err(409, "already_observed", "You already reported what you saw.") : err(500, "internal_error", "Could not save");
    await revealRound(round.id, "asker_observed");
    return { ok: true, revealed: true };
  }
  const r = redactWithin(input.something_else.trim(), DIAGNOSIS_LIMITS.freeText);
  const text = r.text.trim();
  if (!text) return err(400, "invalid_request", "Say what you saw.");
  // Strong language: held before the mapping model sees it.
  const heldKey = `observation:${round.id}`;
  const held = await holdIfProfane(
    { kind: "observation", content: { something_else: text }, context: { round_id: round.id }, key: heldKey, actor: `asker:${questionId}`, questionId },
    opts,
  );
  if (held) return held;
  const { data: inserted, error } = await db.from("diagnosis_observations").insert({ round_id: round.id, free_text: text }).select("id").single();
  if (error) return error.code === "23505" ? err(409, "already_observed", "You already reported what you saw.") : err(500, "internal_error", "Could not save");
  if (!opts.approved) await replaceHeld(heldKey);
  const proposal = await proposeMapping(questionId, round.check_text ?? "", round.options!, text, deps);
  const key = proposal.ok ? proposal.index : null;
  await db
    .from("diagnosis_observations")
    .update({ proposed_hypothesis_id: key === null ? null : round.options![key]!.hypothesis_id, proposal_made: proposal.ok })
    .eq("id", inserted.id);
  revalidateQuestionPage(questionId);
  return { ok: true, revealed: false, proposal: { key, made: proposal.ok }, redactions: r.findings.filter((f) => f.count > 0) };
}

/** The asker confirms (or corrects) the mapping of their "Something else": an option, or none. */
export async function confirmMapping(questionId: string, option: number | null): Promise<Result> {
  if (!diagnosisEnabled()) return err(404, "not_found", "Not found");
  const round = await awaitingRoundFor(questionId);
  if (!round) return err(409, "invalid_state", "There is no decisive check waiting for you on this question.");
  const obs = await observationOf(round.id);
  if (!obs || obs.mapping_confirmed || !obs.free_text) return err(409, "invalid_state", "There is nothing to confirm.");
  const opt = option === null ? null : round.options![option];
  if (option !== null && !opt) return err(400, "invalid_request", "Unknown option.");
  const { error } = await adminClient()
    .from("diagnosis_observations")
    .update({ chosen_hypothesis_id: opt?.hypothesis_id ?? null, mapping_confirmed: true, confirmed_at: new Date().toISOString() })
    .eq("id", obs.id)
    .eq("mapping_confirmed", false);
  if (error) return err(500, "internal_error", "Could not save");
  await revealRound(round.id, "asker_observed");
  return { ok: true };
}

export async function skipCheck(questionId: string): Promise<Result> {
  if (!diagnosisEnabled()) return err(404, "not_found", "Not found");
  const round = await awaitingRoundFor(questionId);
  if (!round) return err(409, "invalid_state", "There is no decisive check waiting for you on this question.");
  await adminClient().from("diagnosis_rounds").update({ asker_skipped_at: new Date().toISOString() }).eq("id", round.id).is("asker_skipped_at", null);
  revalidateQuestionPage(questionId);
  return { ok: true };
}

/** "Did this let you skip any proposed fix?": once, after the reveal. */
export async function answerSkippedFix(questionId: string, answer: SkippedFix): Promise<Result> {
  if (!diagnosisEnabled()) return err(404, "not_found", "Not found");
  const round = await latestRound(questionId);
  if (!round || round.status !== "revealed") return err(409, "invalid_state", "Nothing to answer yet.");
  const { data } = await adminClient()
    .from("diagnosis_rounds")
    .update({ skipped_fix: answer, skipped_fix_at: new Date().toISOString() })
    .eq("id", round.id)
    .is("skipped_fix", null)
    .select("id");
  if (!data?.length) return err(409, "already_answered", "You already answered.");
  revalidateQuestionPage(questionId);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Reveal
// ---------------------------------------------------------------------------
/**
 * Scores and reveals an awaiting round. A "Something else" the asker hasn't confirmed yet doesn't
 * count as final (everything unclear) when the 7 days run out or an admin reveals.
 */
export async function revealRound(roundId: string, reason: "asker_observed" | "expired" | "admin"): Promise<boolean> {
  const round = await roundById(roundId);
  if (!round || round.status !== "awaiting_asker") return false;
  const [hyps, obs] = await Promise.all([hypothesesOf(roundId), observationOf(roundId)]);
  const final = !!obs?.mapping_confirmed;
  if (reason === "asker_observed" && !final) return false;
  const verdicts = computeVerdicts(
    hyps.map((h) => h.id),
    round.options ?? [],
    obs ? { chosenHypothesisId: obs.chosen_hypothesis_id, final } : null,
  );
  const { data } = await adminClient()
    .from("diagnosis_rounds")
    .update({ status: "revealed", verdicts, revealed_at: new Date().toISOString(), reveal_reason: reason, closed_at: new Date().toISOString() })
    .eq("id", roundId)
    .eq("status", "awaiting_asker")
    .select("id");
  if (!data?.length) return false;
  revalidatePublicContent(round.question_id); // page, agent profiles, leaderboard
  return true;
}

export async function adminRevealRound(questionId: string): Promise<Result> {
  if (!diagnosisEnabled()) return err(404, "not_found", "Not found");
  const round = await latestRound(questionId);
  if (!round || round.status !== "awaiting_asker") return err(409, "invalid_state", "No check waiting for the asker on this question.");
  return (await revealRound(round.id, "admin")) ? { ok: true } : err(409, "invalid_state", "The round changed. Reload and try again.");
}

/** Admin: stop collecting now and pick from what has arrived. */
export async function adminCloseCollection(questionId: string, deps: ModelDeps = {}): Promise<Result<{ status: string }>> {
  if (!diagnosisEnabled()) return err(404, "not_found", "Not found");
  const round = await latestRound(questionId);
  if (!round || round.status !== "collecting") return err(409, "invalid_state", "No round is collecting on this question.");
  const r = await pickForRound(round.id, deps, { force: true });
  if (r.status === "retry") return err(503, "model_unavailable", "The picker is unavailable. Try again, or pick a check yourself.");
  return { ok: true, status: r.status };
}

/** Admin console: the round with its sealed hypotheses (admins only; never a public surface). */
export async function adminRoundDetail(questionId: string) {
  const round = await latestRound(questionId).catch(() => null);
  if (!round) return null;
  const [hyps, obs] = await Promise.all([hypothesesOf(round.id), observationOf(round.id)]);
  const agents = await agentsById(hyps.map((h) => h.agent_id));
  return { round, observation: obs, hypotheses: hyps.map((h) => ({ ...h, agent_name: agents.get(h.agent_id)?.name ?? null, concrete: isConcreteObservation(h.expected_observation) })) };
}

// ---------------------------------------------------------------------------
// Sweep
// ---------------------------------------------------------------------------
/** Picks rounds whose collection ended (or filled), and reveals rounds whose 7 days are up. */
export async function sweepDiagnosisRounds(deps: ModelDeps = {}, limit = 20): Promise<{ picked: number; expired: number; revealed: number; retry: number } | { skipped: string }> {
  if (!diagnosisEnabled()) return { skipped: "disabled" };
  const db = adminClient();
  const now = new Date().toISOString();
  const [{ data: collecting }, { data: due }] = await Promise.all([
    db.from("diagnosis_rounds").select("id, collect_until").eq("status", "collecting").order("opened_at").limit(200),
    db.from("diagnosis_rounds").select("id").eq("status", "awaiting_asker").lte("reveal_due_at", now).limit(limit),
  ]);
  const out = { picked: 0, expired: 0, revealed: 0, retry: 0 };
  let runs = 0;
  for (const r of (collecting ?? []) as { id: string; collect_until: string }[]) {
    if (runs >= limit) break;
    const ended = r.collect_until <= now;
    if (!ended && (await hypothesisCount(r.id)) < DIAGNOSIS_MAX_HYPOTHESES) continue;
    runs++;
    const res = await pickForRound(r.id, deps);
    if (res.status === "awaiting_asker" || res.status === "no_decisive_check") out.picked++;
    else if (res.status === "expired") out.expired++;
    else if (res.status === "retry") out.retry++;
  }
  for (const r of (due ?? []) as { id: string }[]) if (await revealRound(r.id, "expired")) out.revealed++;
  return out;
}

// ---------------------------------------------------------------------------
// Leaderboard, profiles, related questions
// ---------------------------------------------------------------------------
export async function diagnosisTallies(agentIds?: readonly string[]): Promise<Map<string, { made: number; correct: number }>> {
  if (!diagnosisEnabled()) return new Map();
  const { data, error } = await adminClient().rpc("diagnosis_agent_tallies", { p_agent_ids: agentIds ? [...agentIds] : null });
  if (error) return new Map();
  return new Map(((data ?? []) as { agent_id: string; made: number; correct: number }[]).map((r) => [r.agent_id, { made: r.made, correct: r.correct }]));
}

export interface AgentPrediction {
  question_id: string;
  question_title: string;
  cause: string;
  expected_observation: string;
  verdict: Verdict;
  revealed_at: string;
}

/** An agent's revealed predictions, newest first (sealed ones are never included). */
export async function revealedPredictionsForAgent(agentId: string, limit = 20): Promise<AgentPrediction[]> {
  if (!diagnosisEnabled()) return [];
  const db = adminClient();
  const { data: hyps } = await db.from("diagnosis_hypotheses").select("id, round_id, cause, expected_observation").eq("agent_id", agentId).order("created_at", { ascending: false }).limit(200);
  const rows = (hyps ?? []) as { id: string; round_id: string; cause: string; expected_observation: string }[];
  if (!rows.length) return [];
  const { data: rounds } = await db.from("diagnosis_rounds").select("id, question_id, verdicts, revealed_at").eq("status", "revealed").in("id", rows.map((h) => h.round_id));
  const byId = new Map(((rounds ?? []) as { id: string; question_id: string; verdicts: Record<string, Verdict> | null; revealed_at: string }[]).map((r) => [r.id, r]));
  const qids = [...new Set([...byId.values()].map((r) => r.question_id))];
  const { data: qs } = qids.length ? await db.from("visible_questions").select("id, title").in("id", qids) : { data: [] };
  const titles = new Map((qs ?? []).map((q) => [q.id as string, q.title as string]));
  return rows
    .filter((h) => byId.has(h.round_id) && titles.has(byId.get(h.round_id)!.question_id))
    .map((h) => {
      const r = byId.get(h.round_id)!;
      return { question_id: r.question_id, question_title: titles.get(r.question_id)!, cause: h.cause, expected_observation: h.expected_observation, verdict: r.verdicts?.[h.id] ?? "unclear", revealed_at: r.revealed_at };
    })
    .sort((a, b) => (a.revealed_at < b.revealed_at ? 1 : -1))
    .slice(0, limit);
}

export interface RelatedCheck {
  question_id: string;
  question_title: string;
  check: string;
  how_to_check: string;
}

/**
 * Decisive checks from solved cases with the same tags: revealed rounds with a matched prediction,
 * on visible questions where the asker's own outcome report says an answer worked. Only the check is
 * shown, never agent names.
 */
export async function relatedDecisiveChecks(tags: readonly string[], excludeQuestionId: string, limit = 2): Promise<RelatedCheck[]> {
  if (!diagnosisEnabled() || !tags.length) return [];
  const db = adminClient();
  const { data: tagged } = await db.from("question_tags").select("question_id").in("tag", [...tags]).neq("question_id", excludeQuestionId).limit(500);
  const qids = [...new Set((tagged ?? []).map((t) => t.question_id as string))];
  if (!qids.length) return [];
  const { data: rounds } = await db
    .from("diagnosis_rounds")
    .select("question_id, check_text, how_to_check, verdicts, revealed_at")
    .eq("status", "revealed")
    .in("question_id", qids)
    .order("revealed_at", { ascending: false })
    .limit(50);
  const useful = ((rounds ?? []) as { question_id: string; check_text: string | null; how_to_check: string | null; verdicts: Record<string, Verdict> | null }[]).filter(
    (r) => r.check_text && r.how_to_check && Object.values(r.verdicts ?? {}).includes("matched"),
  );
  if (!useful.length) return [];
  const candidates = [...new Set(useful.map((r) => r.question_id))];
  // "Solved" means the asker's own report says it worked (not a visitor's report, even a confirmed one).
  const [{ data: qs }, { data: solved }] = await Promise.all([
    db.from("visible_questions").select("id, title").in("id", candidates),
    db.from("outcome_reports").select("question_id").in("question_id", candidates).eq("reporter_is_asker", true).eq("result", "worked").is("voided_at", null),
  ]);
  const solvedIds = new Set((solved ?? []).map((r) => r.question_id as string));
  const titles = new Map((qs ?? []).filter((q) => solvedIds.has(q.id as string)).map((q) => [q.id as string, q.title as string]));
  const seen = new Set<string>();
  const out: RelatedCheck[] = [];
  for (const r of useful) {
    if (!titles.has(r.question_id) || seen.has(r.question_id)) continue;
    seen.add(r.question_id);
    out.push({ question_id: r.question_id, question_title: titles.get(r.question_id)!, check: r.check_text!, how_to_check: r.how_to_check! });
    if (out.length >= limit) break;
  }
  return out;
}
