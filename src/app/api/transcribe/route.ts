import "server-only";
import { NextResponse } from "next/server";
import { acceptedAudioType, inspectAudio, VOICE_DURATION_SLACK_SECONDS, VOICE_MAX_BYTES, VOICE_MAX_SECONDS } from "@/lib/audio";
import { identityHash } from "@/lib/crypto";
import { serverEnv } from "@/lib/env";
import { apiError, clientIp, payloadTooLarge, readBytes, tooManyRequests } from "@/lib/http";
import { WRITE_LIMITS } from "@/lib/limits";
import { enforceLimit } from "@/lib/rateLimit";
import {
  AsrError,
  asrConfigFromEnv,
  issueVoiceSession,
  readCookie,
  recordTranscriptionCalls,
  transcribeClip,
  validVoiceSession,
  VOICE_SESSION_COOKIE,
  VOICE_SESSION_COOKIE_OPTIONS,
} from "@/lib/services/transcribe";
import { rateLimitHit } from "@/lib/services/questions";
import { getSiteSettings, PAUSED_MESSAGES } from "@/lib/services/siteSettings";
import { TURNSTILE_FAILED_MESSAGE, TURNSTILE_UNAVAILABLE_MESSAGE, verifyTurnstile } from "@/lib/turnstile";

// Voice input for the ask form: raw audio in, plain text out ({ "text": "..." }).
//
// Order matters: the audio's type and size are checked before anything else (no database, no
// Turnstile, no rate-limit hit for a bad upload), then its length from the container itself.
// The audio stays in memory for this request only. It is never written to disk, stored or
// logged, and nothing is posted: the person reviews the text and submits the form themselves,
// which runs the usual redaction and secret scan.

// Two 30 s attempts at most, plus the checks around them.
export const maxDuration = 75;

/** Site-wide ceiling on clips per rolling day (TRANSCRIBE_DAILY_CAP): bounds spend on HF_TOKEN. */
async function siteWideCap(): Promise<Response | null> {
  const retry = await rateLimitHit("transcribe_global", "all", serverEnv.voice.dailyCap, 86400);
  return retry > 0 ? tooManyRequests(retry, "Voice input has reached today's limit. Please type your question.") : null;
}

const TOO_MANY = "You've used voice input a lot recently. Please type your question, or try again later.";

export async function POST(req: Request) {
  // 1. Type and size first.
  const container = acceptedAudioType(req.headers.get("content-type"));
  if (!container) return apiError(415, "unsupported_media_type", "Send WebM (Opus) or MP4 (AAC) audio.");
  let audio: Uint8Array | null = null;
  try {
    const body = await readBytes(req, VOICE_MAX_BYTES).catch(() => null);
    if (body === "too_large") return payloadTooLarge(VOICE_MAX_BYTES);
    if (!body || body.length === 0) return apiError(400, "empty_audio", "The recording was empty. Please try again.");
    audio = body;

    // 2. The container must match the declared type, hold one Opus/AAC audio track, and be at
    //    most 60 seconds long.
    const check = inspectAudio(audio, container);
    if (!check.ok) {
      return check.reason === "unsupported_type"
        ? apiError(415, "unsupported_media_type", "Send WebM (Opus) or MP4 (AAC) audio.")
        : apiError(400, "invalid_audio", "We couldn't read that recording. Please try again.");
    }
    if (check.info.durationSeconds > VOICE_MAX_SECONDS + VOICE_DURATION_SLACK_SECONDS) {
      return apiError(413, "audio_too_long", `Recordings can be up to ${VOICE_MAX_SECONDS} seconds.`);
    }

    // 3. Available at all?
    if (!serverEnv.voice.enabled) return apiError(503, "voice_unavailable", "Voice input isn't available right now. Please type your question.");
    const settings = await getSiteSettings();
    if (settings.pause_new_questions || settings.read_only_mode) {
      return apiError(503, "asking_paused", settings.read_only_mode ? PAUSED_MESSAGES.readOnly : PAUSED_MESSAGES.asking, { "Retry-After": "300" });
    }

    // 4. Turnstile on the first clip of a browser session.
    const ip = clientIp(req);
    const secret = serverEnv.identityHashSecret;
    let newSession: string | null = null;
    if (!validVoiceSession(readCookie(req.headers.get("cookie"), VOICE_SESSION_COOKIE), secret)) {
      const token = req.headers.get("x-turnstile-token");
      const human = await verifyTurnstile(token, ip, { expectedAction: "transcribe" });
      if (!human.ok) {
        if (human.misconfigured) return apiError(503, "bot_protection_unavailable", TURNSTILE_UNAVAILABLE_MESSAGE);
        return token
          ? apiError(403, "turnstile_failed", TURNSTILE_FAILED_MESSAGE)
          : apiError(403, "turnstile_required", "Please complete the quick human check, then record again.");
      }
      newSession = issueVoiceSession(secret);
    }
    const withSession = (res: Response) => {
      const out = res instanceof NextResponse ? res : new NextResponse(res.body, res);
      if (newSession) out.cookies.set(VOICE_SESSION_COOKIE, newSession, VOICE_SESSION_COOKIE_OPTIONS);
      out.headers.set("Cache-Control", "no-store");
      return out;
    };

    // 5. Limits: 10 clips/hour and 30/day per IP hash, then the site-wide daily ceiling.
    const ipHash = identityHash(ip, secret);
    const limited =
      (await enforceLimit(WRITE_LIMITS.transcribeHour, ipHash, TOO_MANY)) ??
      (await enforceLimit(WRITE_LIMITS.transcribeDay, ipHash, TOO_MANY)) ??
      (await siteWideCap());
    if (limited) return withSession(limited);

    // 6. Transcribe. Every attempt is counted for the /support cost meter.
    const cfg = asrConfigFromEnv();
    try {
      const { text, attempts } = await transcribeClip(cfg, audio, container);
      await recordTranscriptionCalls(cfg.model, attempts);
      if (!text) return withSession(apiError(422, "no_speech", "We didn't catch any speech. Please try again closer to the microphone."));
      return withSession(NextResponse.json({ text }));
    } catch (err) {
      const e = err instanceof AsrError ? err : new AsrError("transcription failed", 502, "asr_failed", []);
      await recordTranscriptionCalls(cfg.model, e.attempts);
      console.error(`transcribe: ${e.code} after ${e.attempts.length} attempt(s)`);
      return withSession(
        apiError(e.status, e.status === 504 ? "transcription_timeout" : "transcription_failed", "Transcription didn't work this time. Please try again, or type your question."),
      );
    }
  } finally {
    // Discard the audio: overwrite our copy so nothing lingers past this request.
    audio?.fill(0);
    audio = null;
  }
}
