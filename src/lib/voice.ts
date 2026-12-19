// Voice input in the ask form: copy, browser support checks and text insertion. Safe in client
// components (no server imports). The recording itself lives in src/components/voice/.

import { VOICE_MAX_BYTES, VOICE_MAX_SECONDS } from "@/lib/audio";

export { VOICE_MAX_BYTES, VOICE_MAX_SECONDS };

/** Shown once, before the first recording. */
export const VOICE_NOTICE = "Your recording is turned into text and then deleted. Nothing is posted until you submit.";
/** Shown under a field after voice input. */
export const VOICE_HINT = "Paste exact error messages. They're hard to dictate.";
/** localStorage key: the notice has been seen in this browser. */
export const VOICE_NOTICE_KEY = "lucy:voice-notice";

/** Recorder formats we ask for, best first. The server accepts WebM/Opus and MP4/AAC only. */
export const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/mp4;codecs=mp4a.40.2", "audio/mp4"] as const;
/** Low bitrate keeps 60 s of speech far under the 2 MB cap (~240 KB at 32 kbps). */
export const RECORDING_BITS_PER_SECOND = 32_000;

export function pickRecordingType(isTypeSupported: (t: string) => boolean): string | null {
  for (const t of RECORDING_TYPES) {
    try {
      if (isTypeSupported(t)) return t;
    } catch {
      // Some browsers throw on unknown types.
    }
  }
  return null;
}

interface VoiceWindow {
  MediaRecorder?: unknown;
  navigator?: { mediaDevices?: { getUserMedia?: unknown } };
}

/** MediaRecorder, getUserMedia and one of our formats are all available. */
export function voiceSupported(win: VoiceWindow | undefined = typeof window === "undefined" ? undefined : (window as unknown as VoiceWindow)): boolean {
  if (!win) return false;
  const rec = win.MediaRecorder;
  if (typeof rec !== "function" || typeof win.navigator?.mediaDevices?.getUserMedia !== "function") return false;
  const isTypeSupported = (rec as { isTypeSupported?: (t: string) => boolean }).isTypeSupported;
  return typeof isTypeSupported === "function" ? pickRecordingType((t) => isTypeSupported.call(rec, t)) !== null : true;
}

/**
 * Inserts `text` over the selection [start, end), adding a space on either side where it would
 * otherwise run into a word. Returns the new value and where the cursor goes (after the text).
 * `maxLength` trims the inserted text so the field's limit holds.
 */
export function insertAtCursor(
  value: string,
  start: number,
  end: number,
  text: string,
  maxLength = Infinity,
): { value: string; caret: number; truncated: boolean } {
  const s = Math.max(0, Math.min(start, value.length));
  const e = Math.max(s, Math.min(end, value.length));
  const before = value.slice(0, s);
  const after = value.slice(e);
  let insert = text.trim();
  if (before && !/\s$/.test(before)) insert = " " + insert;
  if (after && !/^\s/.test(after)) insert += " ";
  const room = Math.max(0, maxLength - before.length - after.length);
  const truncated = insert.length > room;
  if (truncated) insert = insert.slice(0, room);
  return { value: before + insert + after, caret: before.length + insert.length, truncated };
}

/** "0:07" */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** A clear message for getUserMedia / MediaRecorder failures. */
export function micErrorMessage(err: unknown): string {
  const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return "Microphone access is blocked. Allow the microphone for this site in your browser settings, or type your question instead.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError" || name === "OverconstrainedError") {
    return "No microphone was found. Connect one, or type your question instead.";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return "Your microphone is busy or unavailable. Close other apps using it and try again, or type your question.";
  }
  return "Voice input didn't start. Please try again, or type your question.";
}
