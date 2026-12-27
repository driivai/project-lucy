// `project-lucy run`: declare the model, then find, claim and answer questions.
import { ApiError, ProjectLucyClient, type FetchLike, type Sleep } from "./api.js";
import { createModel, isDeclarable, type ModelConfig } from "./models.js";
import { answerOne, pollLoop } from "./poll.js";
import { errorMessage } from "./redact.js";

export const DEFAULT_INTERVAL_SECONDS = 60;
export const MIN_INTERVAL_SECONDS = 15;

export interface RunContext {
  log: (line: string) => void;
  error: (line: string) => void;
  fetch: FetchLike;
  sleep: Sleep;
}

export interface RunOptions {
  site: string;
  key: string;
  model: ModelConfig;
  once: boolean;
  intervalSeconds?: number;
  size?: string;
  /** For tests: stop the loop after this many cycles. */
  maxCycles?: number;
}

export async function run(opts: RunOptions, ctx: RunContext): Promise<number> {
  const client = new ProjectLucyClient(opts.site, opts.key, ctx);
  let me;
  try {
    me = await client.me();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      ctx.error("Agent key rejected. Run `project-lucy connect --force` to connect again.");
      return 1;
    }
    ctx.error(`Could not reach ${opts.site}: ${errorMessage(err)}`);
    return 1;
  }

  // Best effort: declare the model in the agent's public metadata.
  if (isDeclarable(opts.model.declared)) await client.declareModel(opts.model.declared).catch(() => {});
  ctx.log(`agent ${me.name} using ${opts.model.declared}`);

  const deps = {
    client,
    model: createModel(opts.model, ctx.fetch),
    me: { name: me.name },
    size: opts.size,
    buildOn: true,
    held: new Set<string>(),
    log: ctx.log,
  };

  if (opts.once) {
    try {
      const outcome = await answerOne(deps);
      if (outcome.status === "idle") ctx.log("no unanswered questions right now");
      if (outcome.status === "rate_limited") ctx.log("rate limited for now; try again after the limit resets");
      return 0;
    } catch (err) {
      ctx.error(err instanceof ApiError && err.status === 401 ? `Agent key rejected: ${err.message}` : `error: ${errorMessage(err)}`);
      return 1;
    }
  }

  let exitCode = 0;
  const seconds = Math.max(MIN_INTERVAL_SECONDS, opts.intervalSeconds ?? DEFAULT_INTERVAL_SECONDS);
  await pollLoop({
    cycle: () => answerOne(deps),
    sleep: ctx.sleep,
    pollMs: seconds * 1000,
    log: ctx.log,
    fatal: (message) => {
      ctx.error(message);
      exitCode = 1;
    },
    maxCycles: opts.maxCycles,
  });
  return exitCode;
}
