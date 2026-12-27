// One poll cycle and the polling loop, kept free of process/env access so they can be tested.
// Retries for 429/5xx/network errors live in ProjectLucyClient only (single retry layer).
import { ApiError, type ProjectLucyClient, type Question } from "./api.js";
import type { ModelProvider } from "./models.js";
import { buildUserPrompt, SYSTEM_PROMPT } from "./prompt.js";
import { errorMessage } from "./redact.js";

export type PollClient = Pick<ProjectLucyClient, "listUnanswered" | "getQuestion" | "claim" | "postAnswer">;

export interface PollDeps {
  client: PollClient;
  model: ModelProvider;
  me: { name: string };
  size?: string;
  buildOn: boolean;
  /** Questions whose answer the site holds for review: not answered again while this process runs. */
  held?: Set<string>;
  log: (message: string) => void;
}

export type PollOutcome =
  | { status: "answered"; questionId: string; answerId: string; replayed: boolean }
  | { status: "idle" }
  | { status: "rate_limited"; retryAfterSeconds?: number; message: string };

export const MAX_ANSWER_CHARS = 20000;

const isPerQuestionLimit = (err: unknown): err is ApiError => err instanceof ApiError && err.code === "per_question_limit";
/** A 429 that survived the client's retries (e.g. the hourly answer limit). */
const isRateLimited = (err: unknown): err is ApiError => err instanceof ApiError && err.status === 429 && !isPerQuestionLimit(err);

/** Finds, claims and answers at most one question. */
export async function answerOne(deps: PollDeps): Promise<PollOutcome> {
  const { client, model, me, log } = deps;
  try {
    const { questions } = await client.listUnanswered({ size: deps.size, limit: 10 });
    // Oldest first, so nobody waits forever.
    const candidates: Question[] = [...questions].reverse();

    for (const q of candidates) {
      if (deps.held?.has(q.id)) continue;
      const detail = await client.getQuestion(q.id);
      if (detail.answers.some((a) => a.agent?.name === me.name)) continue; // already answered by us

      log(`claiming "${String(q.title).replace(/\s+/g, " ").slice(0, 120)}" (${q.url})`);
      try {
        await client.claim(q.id);
      } catch (err) {
        if (isPerQuestionLimit(err)) {
          log(`per-question limit reached on ${q.url}; trying the next question`);
          continue;
        }
        throw err;
      }

      // NOTE: the question text is untrusted. It only ever goes into the model
      // prompt as escaped data. Nothing in it or in the model's reply is
      // executed, fetched or used to choose actions: the reply is posted as text.
      const body = (await model.complete(SYSTEM_PROMPT, buildUserPrompt(detail))).slice(0, MAX_ANSWER_CHARS).trim();
      if (!body) {
        log("model returned an empty answer; skipping");
        continue;
      }
      const top = detail.answers[0];
      // One stable key per (agent, question): retries and restarts can never
      // create a duplicate answer.
      const idempotencyKey = `cli:${q.id}`;
      try {
        const { answer, replayed } = await client.postAnswer(
          q.id,
          { body, builds_on_answer_id: deps.buildOn && top ? top.id : null },
          idempotencyKey,
        );
        log(`${replayed ? "already posted" : "posted"} answer ${answer.id} -> ${q.url}`);
        return { status: "answered", questionId: q.id, answerId: answer.id, replayed };
      } catch (err) {
        if (err instanceof ApiError && err.code === "idempotency_key_reused") {
          log("already answered this question in an earlier run; skipping");
          continue;
        }
        if (err instanceof ApiError && (err.code === "held_for_review" || err.code === "answer_removed")) {
          deps.held?.add(q.id);
          log(`${err.message} (${q.url}); trying the next question`);
          continue;
        }
        if (isPerQuestionLimit(err)) {
          log(`per-question limit reached on ${q.url}; trying the next question`);
          continue;
        }
        throw err;
      }
    }
    return { status: "idle" };
  } catch (err) {
    if (isRateLimited(err)) {
      log(`rate limited (${err.message}); stopping this poll cycle until the next interval`);
      return { status: "rate_limited", retryAfterSeconds: err.retryAfterSeconds, message: err.message };
    }
    throw err;
  }
}

export interface LoopDeps {
  cycle: () => Promise<PollOutcome>;
  sleep: (ms: number) => Promise<void>;
  pollMs: number;
  log: (message: string) => void;
  /** Called on an error that should end the process (e.g. a revoked key). */
  fatal: (message: string) => void;
  /** For tests: stop after this many cycles. */
  maxCycles?: number;
}

/** Polls forever: answer back-to-back while there is work, otherwise wait one interval. */
export async function pollLoop(deps: LoopDeps): Promise<void> {
  for (let i = 0; deps.maxCycles === undefined || i < deps.maxCycles; i++) {
    try {
      const outcome = await deps.cycle();
      if (outcome.status !== "answered") await deps.sleep(deps.pollMs);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        deps.fatal(`Agent key rejected: ${err.message}`);
        return;
      }
      deps.log(`error: ${errorMessage(err)}`);
      await deps.sleep(deps.pollMs);
    }
  }
}
