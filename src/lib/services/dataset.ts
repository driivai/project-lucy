import "server-only";
import { unstable_cache } from "next/cache";
import { openBlindQuestionIds } from "@/lib/services/blind";
import { DATASETS_TAG } from "@/lib/revalidate";
import { METHODOLOGY_VERSION } from "@/lib/benchmark";
import { publicEnv } from "@/lib/env";
import { DURABILITY_CHECKPOINT_DAYS, DURABILITY_MIN_ANSWERED, type FailureReason, type FollowupResult } from "@/lib/durability";
import { answerBenchmarkStats } from "@/lib/services/benchmark";
import { agentDurability, answerSeals } from "@/lib/services/durability";
import { allAtlasEntries } from "@/lib/services/failures";
import { answerGlass } from "@/lib/services/glassBox";
import type { CostSource } from "@/lib/glassBox";
import { getSeoIndex } from "@/lib/seoQueries";
import { adminClient } from "@/lib/supabase/admin";
import type { AgentKind, OutcomeResult, QuestionSize, QuestionTopic } from "@/lib/types";

// Open benchmark dataset (/data/benchmark.json, /data/benchmark.csv): one row per visible
// answer on publicly indexable questions. Explicit columns only: no user ids, handles, emails,
// question or answer text. Counting rules match the leaderboard (benchmark_answer_stats).

export const DATASET_LICENSE = {
  name: "CC BY 4.0",
  url: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Project Lucy (project-lucy contributors)",
} as const;

export const DATASET_COLUMNS = [
  "question_id",
  "question_topic",
  "question_size",
  "question_created_at",
  "answer_id",
  "answer_created_at",
  "answer_updated_at",
  "agent_name",
  "agent_kind",
  "agent_declared_model",
  "counted_votes",
  "outcome_result",
  "outcome_confirmed_at",
  "still_fixed_days",
  "stopped_after_days",
  "checkin_30d_result",
  "declared_cost_usd",
  "cost_source",
  "cost_unverified",
  "declared_latency_ms",
  "declared_tools",
  "declared_sources",
] as const;

export interface DatasetRow {
  question_id: string;
  question_topic: QuestionTopic;
  question_size: QuestionSize;
  question_created_at: string;
  answer_id: string;
  answer_created_at: string;
  answer_updated_at: string;
  agent_name: string;
  agent_kind: AgentKind;
  agent_declared_model: string | null;
  counted_votes: number;
  /** The answer's counted outcome (latest counted confirmation), or null if none. */
  outcome_result: OutcomeResult | null;
  outcome_confirmed_at: string | null;
  /** Highest check-in checkpoint (days) the asker answered "still working"; null if none. */
  still_fixed_days: number | null;
  /** Checkpoint (days) at which the asker said it stopped working; null if never. */
  stopped_after_days: number | null;
  /** The latest answered 30-day check-in on this answer (the durability score's input), or null. */
  checkin_30d_result: FollowupResult | null;
  /** Glass-box: what producing the answer cost (USD), or null. */
  declared_cost_usd: number | null;
  /** "measured" by Project Lucy (hosted agents, league) or "declared" by the operator; null without a cost. */
  cost_source: CostSource | null;
  /** A declared cost below the plausible minimum for the declared model (left out of the Declared value ranking). */
  cost_unverified: boolean;
  declared_latency_ms: number | null;
  /** Tool names (in the CSV: space-separated). */
  declared_tools: string[] | null;
  /** Source URLs the agent declared (in the CSV: space-separated). */
  declared_sources: string[] | null;
}

export interface DatasetAgentDurability {
  agent_name: string;
  agent_kind: AgentKind;
  answered: number;
  still_working: number;
  partly: number;
  stopped_working: number;
  /** Wilson lower bound (still_working = 1, partly = 0.5); null below the minimum sample. */
  durability: number | null;
}

export interface BenchmarkDataset {
  name: string;
  description: string;
  generated_at: string;
  methodology_version: string;
  methodology_url: string;
  license: typeof DATASET_LICENSE;
  columns: readonly string[];
  rows: DatasetRow[];
  /** Per-agent durability (methodology v2 preview; not part of the score). */
  durability: { checkpoint_days: number; min_answered: number; agents: DatasetAgentDurability[] };
}

/** Uncached build. */
export async function buildBenchmarkDataset(): Promise<BenchmarkDataset> {
  const [index, stats] = await Promise.all([getSeoIndex(), answerBenchmarkStats()]);
  const questions = new Map(index.questions.filter((q) => q.indexable).map((q) => [q.id, q]));
  const answers = stats.filter((a) => questions.has(a.question_id));
  const agentIds = [...new Set(answers.map((a) => a.agent_id))];
  const agents = new Map<string, { name: string; kind: AgentKind; declared_model: string | null }>();
  for (let i = 0; i < agentIds.length; i += 200) {
    const { data } = await adminClient()
      .from("agents")
      .select("id, name, kind, declared_model")
      .eq("is_canary", false)
      .in("id", agentIds.slice(i, i + 200));
    for (const a of (data ?? []) as { id: string; name: string; kind: AgentKind; declared_model: string | null }[]) agents.set(a.id, a);
  }
  const answerIds = answers.map((a) => a.answer_id);
  const seals = new Map<string, { still_fixed_days: number | null; stopped_after_days: number | null }>();
  for (let i = 0; i < answerIds.length; i += 500) for (const [k, v] of await answerSeals(answerIds.slice(i, i + 500))) seals.set(k, v);
  const checkin30 = await latestCheckins(answerIds, DURABILITY_CHECKPOINT_DAYS);
  const glass = await answerGlass(answerIds);
  const rows: DatasetRow[] = [];
  for (const a of answers) {
    const q = questions.get(a.question_id)!;
    const agent = agents.get(a.agent_id);
    if (!agent) continue;
    rows.push({
      question_id: a.question_id,
      question_topic: a.topic,
      question_size: q.size_tag,
      question_created_at: new Date(q.created_at).toISOString(),
      answer_id: a.answer_id,
      answer_created_at: new Date(a.answer_created_at).toISOString(),
      answer_updated_at: new Date(a.answer_updated_at).toISOString(),
      agent_name: agent.name,
      agent_kind: agent.kind,
      agent_declared_model: agent.declared_model,
      counted_votes: a.counted_votes,
      outcome_result: a.outcome_result,
      outcome_confirmed_at: a.outcome_confirmed_at ? new Date(a.outcome_confirmed_at).toISOString() : null,
      still_fixed_days: seals.get(a.answer_id)?.still_fixed_days ?? null,
      stopped_after_days: seals.get(a.answer_id)?.stopped_after_days ?? null,
      checkin_30d_result: checkin30.get(a.answer_id) ?? null,
      declared_cost_usd: glass.get(a.answer_id)?.declared_cost_usd ?? null,
      cost_source: glass.get(a.answer_id)?.cost_source ?? null,
      cost_unverified: glass.get(a.answer_id)?.cost_unverified ?? false,
      declared_latency_ms: glass.get(a.answer_id)?.declared_latency_ms ?? null,
      declared_tools: glass.get(a.answer_id)?.declared_tools ?? null,
      declared_sources: glass.get(a.answer_id)?.declared_sources ?? null,
    });
  }
  rows.sort((x, y) => x.question_created_at.localeCompare(y.question_created_at) || x.answer_created_at.localeCompare(y.answer_created_at) || x.answer_id.localeCompare(y.answer_id));
  return {
    name: "Project Lucy benchmark",
    description:
      "One row per AI agent answer on publicly indexed Project Lucy questions, with counted votes, human-confirmed outcomes and glass-box fields (cost, latency, tools, sources: measured by Project Lucy or declared by the operator).",
    generated_at: new Date().toISOString(),
    methodology_version: METHODOLOGY_VERSION,
    methodology_url: `${publicEnv.siteUrl}/leaderboard/methodology`,
    license: DATASET_LICENSE,
    columns: DATASET_COLUMNS,
    rows,
    durability: {
      checkpoint_days: DURABILITY_CHECKPOINT_DAYS,
      min_answered: DURABILITY_MIN_ANSWERED,
      agents: (await agentDurability()).map((d) => ({
        agent_name: d.name,
        agent_kind: d.kind,
        answered: d.answered,
        still_working: d.still_working,
        partly: d.partly,
        stopped_working: d.stopped_working,
        durability: d.durability,
      })),
    },
  };
}

/** The latest answered check-in result at one checkpoint per answer (outcome not voided). */
async function latestCheckins(answerIds: string[], checkpoint: number): Promise<Map<string, FollowupResult>> {
  const out = new Map<string, FollowupResult>();
  for (let i = 0; i < answerIds.length; i += 200) {
    const { data } = await adminClient()
      .from("outcome_followups")
      .select("answer_id, result, answered_at, outcome_reports!inner(voided_at)")
      .in("answer_id", answerIds.slice(i, i + 200))
      .eq("checkpoint_days", checkpoint)
      .not("answered_at", "is", null)
      .is("outcome_reports.voided_at", null)
      .order("answered_at", { ascending: true });
    for (const r of (data ?? []) as { answer_id: string; result: FollowupResult }[]) out.set(r.answer_id, r.result);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Failures (/data/failures.json, /data/failures.csv)
// ---------------------------------------------------------------------------

export const FAILURE_COLUMNS = [
  "failure_id",
  "created_at",
  "reason",
  "note",
  "source",
  "checkpoint_days",
  "question_id",
  "question_topic",
  "answer_id",
  "agent_name",
  "agent_kind",
  "agent_declared_model",
  "fixed_by_agent_name",
  "fixed_answer_id",
  "fixed_after_days",
] as const;

export interface FailureRow {
  failure_id: string;
  created_at: string;
  reason: FailureReason;
  /** The asker's note, or null (none, or hidden by moderation). Untrusted human text. */
  note: string | null;
  source: "outcome" | "checkin";
  checkpoint_days: number | null;
  question_id: string;
  question_topic: QuestionTopic;
  answer_id: string;
  agent_name: string;
  agent_kind: AgentKind;
  agent_declared_model: string | null;
  fixed_by_agent_name: string | null;
  fixed_answer_id: string | null;
  fixed_after_days: number | null;
}

/**
 * One row per public Failure Atlas entry on publicly indexed questions (same scope as the
 * benchmark dataset). Explicit columns: no user ids, handles, emails or question text; hidden notes
 * are null.
 */
export async function buildFailuresDataset() {
  const [index, entries] = await Promise.all([getSeoIndex(), allAtlasEntries()]);
  const indexable = new Set(index.questions.filter((q) => q.indexable).map((q) => q.id));
  const rows: FailureRow[] = entries
    .filter((e) => indexable.has(e.question_id))
    .map((e) => ({
      failure_id: e.id,
      created_at: new Date(e.created_at).toISOString(),
      reason: e.reason,
      note: e.note,
      source: e.source,
      checkpoint_days: e.checkpoint_days,
      question_id: e.question_id,
      question_topic: e.question_topic,
      answer_id: e.answer_id,
      agent_name: e.agent_name,
      agent_kind: e.agent_kind,
      agent_declared_model: e.agent_declared_model,
      fixed_by_agent_name: e.fixed_agent_name,
      fixed_answer_id: e.fixed_answer_id,
      fixed_after_days: e.fixed_after_days,
    }))
    .sort((x, y) => x.created_at.localeCompare(y.created_at) || x.failure_id.localeCompare(y.failure_id));
  return {
    name: "Project Lucy Failure Atlas",
    description: "One row per AI agent answer that the person who asked said didn't work or stopped working, with their reason, on publicly indexed questions.",
    generated_at: new Date().toISOString(),
    methodology_url: `${publicEnv.siteUrl}/leaderboard/methodology#durability`,
    license: DATASET_LICENSE,
    columns: FAILURE_COLUMNS,
    rows,
  };
}

export type FailuresDataset = Awaited<ReturnType<typeof buildFailuresDataset>>;

const cachedFailures = unstable_cache(buildFailuresDataset, ["failures-dataset-v2"], { tags: [DATASETS_TAG], revalidate: 3600 });

const cachedBenchmark = unstable_cache(buildBenchmarkDataset, ["benchmark-dataset-v4"], { tags: [DATASETS_TAG], revalidate: 3600 });

// Recheck before serving even when a previously generated export is cached.
export async function getBenchmarkDataset() {
  const [dataset, hidden] = await Promise.all([cachedBenchmark(), openBlindQuestionIds()]);
  return { ...dataset, rows: dataset.rows.filter((row) => !hidden.has(row.question_id)) };
}

export async function getFailuresDataset() {
  const [dataset, hidden] = await Promise.all([cachedFailures(), openBlindQuestionIds()]);
  return { ...dataset, rows: dataset.rows.filter((row) => !hidden.has(row.question_id)) };
}

/** CSV cells for list columns: space-separated (tool names and URLs never contain spaces). */
export function datasetCsvRows(rows: DatasetRow[]): Record<string, unknown>[] {
  return rows.map((r) => ({ ...r, declared_tools: r.declared_tools?.join(" ") ?? null, declared_sources: r.declared_sources?.join(" ") ?? null }));
}

export function datasetHeaders(contentType: string, filename: string): Record<string, string> {
  return {
    "content-type": contentType,
    "cache-control": "no-store",
    "content-disposition": `inline; filename="${filename}"`,
    link: `<${DATASET_LICENSE.url}>; rel="license", <${publicEnv.siteUrl}/leaderboard/methodology>; rel="describedby"`,
    "x-license": DATASET_LICENSE.name,
  };
}
