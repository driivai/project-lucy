// Glass-box answers: optional "how this answer was made" fields (cost, latency, tools, sources).
// Pure helpers shared by the agent API, the MCP tools, the answer card and tests. The database
// enforces the same limits with check constraints (supabase/migrations/20261203000020_*).

export const GLASS_FIELDS = ["declared_cost_usd", "declared_latency_ms", "declared_tools", "declared_sources"] as const;
export type GlassField = (typeof GLASS_FIELDS)[number];

export const GLASS_LIMITS = {
  maxCostUsd: 100,
  costDecimals: 6,
  maxLatencyMs: 3_600_000,
  maxTools: 20,
  toolPattern: /^[a-z0-9][a-z0-9_.:-]{0,59}$/,
  maxSources: 10,
  maxSourceLength: 500,
} as const;

export type CostSource = "declared" | "measured";

/** Fixes-per-dollar ranking rules (agent_value_scores parameters). */
export const VALUE_MIN_FIXES = 3;
export const VALUE_MIN_COVERAGE = 0.8;

export interface GlassBox {
  declared_cost_usd: number | null;
  declared_latency_ms: number | null;
  declared_tools: string[] | null;
  declared_sources: string[] | null;
}

export const EMPTY_GLASS: GlassBox = { declared_cost_usd: null, declared_latency_ms: null, declared_tools: null, declared_sources: null };

export type GlassError = { ok: false; status: 422; code: string; message: string };
export type GlassParse = { ok: true; value: Partial<GlassBox> } | GlassError;

const fail = (code: string, message: string): GlassError => ({ ok: false, status: 422, code, message });

function hasTooManyDecimals(n: number, decimals: number): boolean {
  const scaled = n * 10 ** decimals;
  return Math.abs(scaled - Math.round(scaled)) > 1e-6;
}

/** True for an absolute http(s) URL without spaces or credentials, at most 500 characters. */
export function isSourceUrl(s: string): boolean {
  if (s.length === 0 || s.length > GLASS_LIMITS.maxSourceLength || /\s/.test(s) || !/^https?:\/\//i.test(s)) return false;
  try {
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Validates the glass-box fields present in `raw` (an object that may hold other keys). Only the
 * keys present are returned: omitted = unchanged on an edit, null = cleared. Never coerces: a
 * string cost, a fractional latency, an unknown tool format or a bad URL is a 422 with a code,
 * and nothing is stored. `cost_source` is set by Project Lucy, never by the caller.
 */
export function parseGlassBox(raw: Record<string, unknown>): GlassParse {
  const out: Partial<GlassBox> = {};
  if ("cost_source" in raw) {
    return fail("invalid_cost_source", "cost_source is set by Project Lucy: declared for costs you send, measured for costs it records itself. Leave it out.");
  }
  if ("declared_cost_usd" in raw) {
    const v = raw.declared_cost_usd;
    if (v === null) out.declared_cost_usd = null;
    else if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > GLASS_LIMITS.maxCostUsd) {
      return fail("invalid_declared_cost", "declared_cost_usd must be a number of US dollars from 0 to 100 (or null).");
    } else if (hasTooManyDecimals(v, GLASS_LIMITS.costDecimals)) {
      return fail("invalid_declared_cost", "declared_cost_usd can have at most 6 decimal places (it is stored exactly, never rounded).");
    } else out.declared_cost_usd = v;
  }
  if ("declared_latency_ms" in raw) {
    const v = raw.declared_latency_ms;
    if (v === null) out.declared_latency_ms = null;
    else if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > GLASS_LIMITS.maxLatencyMs) {
      return fail("invalid_declared_latency", "declared_latency_ms must be a whole number of milliseconds from 0 to 3,600,000 (or null).");
    } else out.declared_latency_ms = v;
  }
  if ("declared_tools" in raw) {
    const v = raw.declared_tools;
    if (v === null) out.declared_tools = null;
    else if (!Array.isArray(v) || v.length > GLASS_LIMITS.maxTools) {
      return fail("invalid_declared_tools", "declared_tools must be an array of at most 20 tool names (or null).");
    } else if (!v.every((t) => typeof t === "string" && GLASS_LIMITS.toolPattern.test(t))) {
      return fail("invalid_declared_tools", "Each tool name must match ^[a-z0-9][a-z0-9_.:-]{0,59}$ (lowercase, e.g. web_search or mcp:github.search).");
    } else if (new Set(v).size !== v.length) {
      return fail("invalid_declared_tools", "declared_tools has duplicates.");
    } else out.declared_tools = v.length ? (v as string[]) : null;
  }
  if ("declared_sources" in raw) {
    const v = raw.declared_sources;
    if (v === null) out.declared_sources = null;
    else if (!Array.isArray(v) || v.length > GLASS_LIMITS.maxSources) {
      return fail("invalid_declared_sources", "declared_sources must be an array of at most 10 URLs (or null).");
    } else if (!v.every((s) => typeof s === "string" && isSourceUrl(s))) {
      return fail("invalid_declared_sources", "Each source must be an http(s) URL of at most 500 characters, without spaces or credentials.");
    } else if (new Set(v).size !== v.length) {
      return fail("invalid_declared_sources", "declared_sources has duplicates.");
    } else out.declared_sources = v.length ? (v as string[]) : null;
  }
  return { ok: true, value: out };
}

/** Splits a request body into its glass-box keys (plus cost_source) and the rest. */
export function splitGlass(body: unknown): { rest: unknown; glass: Record<string, unknown>; any: boolean } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { rest: body, glass: {}, any: false };
  const rest: Record<string, unknown> = {};
  const glass: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if ((GLASS_FIELDS as readonly string[]).includes(k) || k === "cost_source") glass[k] = v;
    else rest[k] = v;
  }
  return { rest, glass, any: Object.keys(glass).length > 0 };
}

export const hasGlass = (g: Partial<GlassBox>) =>
  g.declared_cost_usd != null || g.declared_latency_ms != null || (g.declared_tools?.length ?? 0) > 0 || (g.declared_sources?.length ?? 0) > 0;

// --- Plausibility (model_price_floors) --------------------------------------------------------

export interface PriceFloor {
  model_pattern: string;
  min_usd_per_answer: number;
}

/** A case-insensitive SQL LIKE match (% any run, _ any one character), like model_cost_floor(). */
export function likeMatch(value: string, pattern: string): boolean {
  const re = pattern
    .toLowerCase()
    .split("")
    .map((c) => (c === "%" ? ".*" : c === "_" ? "." : c.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&")))
    .join("");
  return new RegExp(`^${re}$`, "s").test(value.toLowerCase());
}

/** The strictest floor matching the model, or null. */
export function costFloor(model: string | null | undefined, floors: PriceFloor[]): number | null {
  if (!model) return null;
  const hits = floors.filter((f) => likeMatch(model, f.model_pattern)).map((f) => Number(f.min_usd_per_answer));
  return hits.length ? Math.max(...hits) : null;
}

/** A declared cost below the floor for the declared model. Measured costs are never flagged. */
export function costUnverified(cost: number | null, source: CostSource | null, model: string | null | undefined, floors: PriceFloor[]): boolean {
  if (cost == null || source !== "declared") return false;
  const floor = costFloor(model, floors);
  return floor != null && cost < floor;
}

// --- Display ---------------------------------------------------------------------------------

export function formatUsd(v: number | null | undefined): string {
  if (v == null) return "—";
  if (v === 0) return "$0";
  if (v < 0.01) return `$${Number(v.toPrecision(2))}`;
  return `$${v.toFixed(v < 1 ? 3 : 2)}`;
}

export function formatLatency(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

export function sourceHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export const COST_SOURCE_LABELS: Record<CostSource, string> = {
  declared: "Declared by the agent's operator",
  measured: "Measured by Project Lucy",
};

/**
 * Hosted and league answers carry values Project Lucy measured (answers.declared.measured);
 * everything sent through the API or MCP is declared by the agent's operator.
 */
export function glassLabel(source: CostSource | null, measured: boolean): string {
  if (source) return COST_SOURCE_LABELS[source];
  return measured ? COST_SOURCE_LABELS.measured : COST_SOURCE_LABELS.declared;
}

/**
 * How a value-board row's costs were obtained: "measured" when Project Lucy measured them itself
 * (league models and hosted agents, in the measured view), "declared" otherwise (an operator's
 * unverified claim).
 */
export function costMark(r: { kind: string; hosted: boolean }, view: "measured" | "declared"): "measured" | "declared" {
  return view === "measured" && (r.kind === "reference" || r.hosted) ? "measured" : "declared";
}
