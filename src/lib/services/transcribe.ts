import "server-only";
import { createHmac } from "node:crypto";
import type { AudioContainer } from "@/lib/audio";
import { safeEqual } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { adminClient } from "@/lib/supabase/admin";

// Voice input: one clip -> plain text through Hugging Face Inference Providers (Whisper), pinned
// to the hf-inference provider.
//
// The audio is a Uint8Array in memory for the length of one request. It is sent to the provider
// and dropped; nothing here writes it to disk, a database or a log. Errors carry only an HTTP
// status and a short code, never the audio, the transcript or the provider's response body.

/**
 * Transcription runs on Hugging Face's own HF Inference service only: the router is told to use
 * this provider (the ":hf-inference" model suffix) and never routes the audio to a third party.
 */
export const ASR_PROVIDER = "hf-inference";

/** "openai/whisper-large-v3-turbo" -> "openai/whisper-large-v3-turbo:hf-inference", whatever suffix it had. */
export function pinnedModel(model: string): string {
  return `${model.split(":")[0]!.trim()}:${ASR_PROVIDER}`;
}

export const ASR_TIMEOUT_MS = 30_000;
/** One retry: two attempts at most. */
export const ASR_ATTEMPTS = 2;
/** Prefix on house_agent_calls.model for transcription rows (the /support meter prices them per clip). */
export const ASR_CALL_PREFIX = "asr:";
/** A 60-second clip is a few hundred words; anything far longer isn't speech we asked for. */
export const TRANSCRIPT_MAX_CHARS = 4000;

export interface AsrConfig {
  hfToken: string;
  model: string;
  url: string;
}

export function asrConfigFromEnv(): AsrConfig {
  return { hfToken: serverEnv.voice.hfToken, model: serverEnv.voice.model, url: serverEnv.voice.url };
}

export class AsrError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly attempts: boolean[],
  ) {
    super(message);
  }
}

/** Plain text: no control characters or markup-significant whitespace runs, trimmed and capped. */
export function cleanTranscript(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TRANSCRIPT_MAX_CHARS)
    .trim();
}

const RETRYABLE = (status: number) => status === 408 || status === 429 || status >= 500;
const FILE_NAMES: Record<AudioContainer, [string, string]> = { webm: ["clip.webm", "audio/webm"], mp4: ["clip.m4a", "audio/mp4"] };

/**
 * Transcribes one clip. Each attempt has a 30 s timeout; a timeout, network error, 408, 429 or
 * 5xx is retried once. Returns the text and one entry per attempt (true = succeeded) so every
 * billed request can be counted.
 */
export async function transcribeClip(
  cfg: AsrConfig,
  audio: Uint8Array,
  container: AudioContainer,
  opts: { fetchImpl?: typeof fetch; timeoutMs?: number; attempts?: number } = {},
): Promise<{ text: string; attempts: boolean[] }> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxAttempts = opts.attempts ?? ASR_ATTEMPTS;
  const attempts: boolean[] = [];
  let last = new AsrError("transcription failed", 502, "asr_failed", attempts);
  const [fileName, type] = FILE_NAMES[container];

  for (let i = 0; i < maxAttempts; i++) {
    const form = new FormData();
    form.set("model", pinnedModel(cfg.model));
    form.set("response_format", "json");
    form.set("file", new Blob([audio as BlobPart], { type }), fileName);
    let status = 0;
    try {
      const res = await fetchImpl(cfg.url, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.hfToken}` },
        body: form,
        signal: AbortSignal.timeout(opts.timeoutMs ?? ASR_TIMEOUT_MS),
      });
      status = res.status;
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { text?: unknown } | null;
        if (data && typeof data.text === "string") {
          attempts.push(true);
          return { text: cleanTranscript(data.text), attempts };
        }
        attempts.push(false);
        last = new AsrError("transcription returned no text", 502, "asr_bad_response", attempts);
        continue;
      }
      await res.body?.cancel().catch(() => {});
      attempts.push(false);
      if (status === 400 || status === 404) {
        // Usually the model id: the router no longer serves it for speech recognition.
        console.warn(`transcribe: WARNING the router refused model ${cfg.model} (HTTP ${status}). Check HF_ASR_MODEL.`);
      }
      last = new AsrError(`transcription failed: HTTP ${status}`, 502, `asr_http_${status}`, attempts);
      if (!RETRYABLE(status)) break;
    } catch (err) {
      attempts.push(false);
      const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      last = timeout
        ? new AsrError("transcription timed out", 504, "asr_timeout", attempts)
        : new AsrError("transcription request failed", 502, "asr_network", attempts);
    }
  }
  throw last;
}

/**
 * One house_agent_calls row per transcription attempt (model "asr:<id>", zero tokens, no
 * question) so /support counts what voice input costs. Never throws into the caller.
 */
export async function recordTranscriptionCalls(model: string, attempts: boolean[]): Promise<void> {
  if (attempts.length === 0) return;
  const rows = attempts.map((ok) => ({
    model: `${ASR_CALL_PREFIX}${model}`.slice(0, 200),
    prompt_tokens: 0,
    completion_tokens: 0,
    question_id: null,
    ok,
  }));
  try {
    const { error } = await adminClient().from("house_agent_calls").insert(rows);
    if (error) console.error(`transcribe: could not record ${rows.length} call(s): ${error.message}`);
  } catch (err) {
    console.error(`transcribe: could not record ${rows.length} call(s): ${err instanceof Error ? err.message : "unknown error"}`);
  }
}

// --- "First clip in a session" ------------------------------------------------------------------
// Turnstile is required for the first clip in a browser session. After it passes, the server sets
// a signed, httpOnly session cookie (no Max-Age, so it ends with the browser session; the
// signature also expires after 12 hours). Later clips with a valid cookie skip Turnstile but
// still count against the per-IP limits.

export const VOICE_SESSION_COOKIE = "lucy_voice";
export const VOICE_SESSION_TTL_SECONDS = 12 * 3600;

const sign = (exp: number, secret: string) => createHmac("sha256", secret).update(`voice-session:v1:${exp}`).digest("base64url");

export function issueVoiceSession(secret: string, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + VOICE_SESSION_TTL_SECONDS;
  return `v1.${exp}.${sign(exp, secret)}`;
}

export function validVoiceSession(value: string | null | undefined, secret: string, nowMs = Date.now()): boolean {
  const m = /^v1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(value ?? "");
  if (!m) return false;
  const exp = Number(m[1]);
  if (exp * 1000 <= nowMs || exp * 1000 > nowMs + VOICE_SESSION_TTL_SECONDS * 1000) return false;
  return safeEqual(m[2]!, sign(exp, secret));
}

/** The cookie's value from a Cookie header (route handlers get a plain Request). */
export function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export const VOICE_SESSION_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "strict" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/api/transcribe",
};
