"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";
import {
  insertAtCursor,
  micErrorMessage,
  pickRecordingType,
  RECORDING_BITS_PER_SECOND,
  VOICE_MAX_BYTES,
  VOICE_MAX_SECONDS,
  VOICE_NOTICE_KEY,
  voiceSupported,
} from "@/lib/voice";

// Voice input for the ask form. One recorder shared by every mic button in the form: tap to
// record, tap to stop (60 s cap). The clip goes to /api/transcribe and the text is inserted at the
// cursor of the field the button belongs to. Nothing is ever submitted from here.
//
// The audio exists only in this hook's memory (chunks, then one Blob) until the request is made;
// it is dropped as soon as the response arrives, or when recording is cancelled.

type Field = HTMLInputElement | HTMLTextAreaElement;

export interface VoiceTarget {
  /** The field the text goes into. */
  ref: React.RefObject<Field | null>;
  /** Current value and setter of the controlled field. */
  getValue: () => string;
  setValue: (value: string) => void;
  /** "the full question", "the title": used in announcements. */
  name: string;
}

export type VoicePhase = "idle" | "notice" | "starting" | "recording" | "transcribing";

const noop = () => () => {};

function readNoticeSeen(): boolean {
  try {
    return window.localStorage.getItem(VOICE_NOTICE_KEY) === "1";
  } catch {
    return false;
  }
}

export function useVoiceInput(enabled: boolean, targets: Record<string, VoiceTarget>) {
  // False on the server and before hydration, so the buttons never render where they can't work.
  const supported = useSyncExternalStore(noop, () => voiceSupported(), () => false) && enabled;
  const [phase, setPhase] = useState<VoicePhase>("idle");
  const [target, setTarget] = useState<string | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<{ target: string; message: string } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [used, setUsed] = useState<string[]>([]);
  // Turnstile: shown for the first clip of a session, and again if the server asks for it.
  const [needsCheck, setNeedsCheck] = useState(true);
  const turnstileRef = useRef<TurnstileHandle>(null);
  const tokenRef = useRef("");
  const tokenWaiters = useRef<((t: string) => void)[]>([]);
  const needsCheckRef = useRef(needsCheck);
  needsCheckRef.current = needsCheck;

  const targetsRef = useRef(targets);
  targetsRef.current = targets;
  const rec = useRef<{
    recorder: MediaRecorder;
    stream: MediaStream;
    chunks: Blob[];
    type: string;
    cancelled: boolean;
    timer: ReturnType<typeof setInterval>;
    audioCtx: AudioContext | null;
    raf: number;
    startedAt: number;
  } | null>(null);
  const focused = useRef(new WeakSet<Field>());
  const pendingCaret = useRef<{ key: string; caret: number; value: string } | null>(null);

  // After the render that shows inserted text: focus the field with the cursor after the text.
  useEffect(() => {
    const p = pendingCaret.current;
    const el = p && targetsRef.current[p.key]?.ref.current;
    if (!p || !el || el.value !== p.value) return;
    pendingCaret.current = null;
    el.focus();
    try {
      el.setSelectionRange(p.caret, p.caret);
    } catch {
      // Some input types don't support selection.
    }
  });

  const announce = useCallback((msg: string) => {
    // Clear first so the same message is announced again.
    setAnnouncement("");
    requestAnimationFrame(() => setAnnouncement(msg));
  }, []);

  // Remember which fields have had focus: a field that never did gets text appended at the end.
  useEffect(() => {
    const els = Object.values(targets)
      .map((t) => t.ref.current)
      .filter((el): el is Field => !!el);
    const onFocus = (e: Event) => focused.current.add(e.currentTarget as Field);
    els.forEach((el) => el.addEventListener("focus", onFocus));
    return () => els.forEach((el) => el.removeEventListener("focus", onFocus));
  });

  const onTurnstileToken = useCallback((t: string) => {
    tokenRef.current = t;
    if (t) {
      tokenWaiters.current.splice(0).forEach((resolve) => resolve(t));
    }
  }, []);

  const waitForToken = useCallback((timeoutMs = 15000): Promise<string> => {
    if (!TURNSTILE_SITE_KEY) return Promise.resolve("");
    if (tokenRef.current) return Promise.resolve(tokenRef.current);
    return new Promise((resolve) => {
      const done = (t: string) => {
        clearTimeout(timer);
        resolve(t);
      };
      const timer = setTimeout(() => {
        tokenWaiters.current = tokenWaiters.current.filter((w) => w !== done);
        resolve("");
      }, timeoutMs);
      tokenWaiters.current.push(done);
    });
  }, []);

  const teardown = useCallback(() => {
    const r = rec.current;
    if (!r) return;
    clearInterval(r.timer);
    cancelAnimationFrame(r.raf);
    r.stream.getTracks().forEach((t) => t.stop());
    void r.audioCtx?.close().catch(() => {});
    setLevel(0);
  }, []);

  const insert = useCallback(
    (key: string, text: string) => {
      const t = targetsRef.current[key];
      const el = t?.ref.current;
      if (!t || !el) return;
      const value = t.getValue();
      const wasFocused = focused.current.has(el);
      const start = wasFocused ? (el.selectionStart ?? value.length) : value.length;
      const end = wasFocused ? (el.selectionEnd ?? start) : value.length;
      const max = el.maxLength > 0 ? el.maxLength : Infinity;
      const out = insertAtCursor(value, start, end, text, max);
      t.setValue(out.value);
      setUsed((u) => (u.includes(key) ? u : [...u, key]));
      // The cursor goes right after the inserted text, once React has rendered the new value.
      pendingCaret.current = { key, caret: out.caret, value: out.value };
      announce(
        `Transcript inserted into ${t.name}${out.truncated ? ", shortened to fit" : ""}. Review and edit it before you post. Nothing has been posted.`,
      );
    },
    [announce],
  );

  const send = useCallback(
    async (key: string, blob: Blob) => {
      setPhase("transcribing");
      announce("Transcribing…");
      let body: Blob | null = blob;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          const headers: Record<string, string> = { "content-type": body!.type };
          if (needsCheckRef.current) {
            const token = await waitForToken();
            if (token) headers["x-turnstile-token"] = token;
          }
          const res = await fetch("/api/transcribe", { method: "POST", headers, body });
          const data = (await res.json().catch(() => null)) as { text?: string; error?: { code?: string; message?: string } } | null;
          // A token is single use: whatever happened, don't send this one again.
          if (headers["x-turnstile-token"]) {
            tokenRef.current = "";
            turnstileRef.current?.reset();
          }
          const code = data?.error?.code;
          const turnstileProblem = code === "turnstile_required" || code === "turnstile_failed";
          // These answers come after the server's Turnstile check, so this session is verified now.
          if (res.ok || ([422, 429, 502, 504].includes(res.status) && !turnstileProblem)) {
            needsCheckRef.current = false;
            setNeedsCheck(false);
          }
          if (res.ok && typeof data?.text === "string") {
            insert(key, data.text);
            return;
          }
          if (turnstileProblem && attempt === 0) {
            needsCheckRef.current = true;
            setNeedsCheck(true);
            continue;
          }
          throw new Error(data?.error?.message ?? "Transcription didn't work this time. Please try again, or type your question.");
        }
      } catch (err) {
        const message = err instanceof Error && err.message && !/fetch|network/i.test(err.message) ? err.message : "Network error. Please try again, or type your question.";
        setError({ target: key, message });
        announce(message);
      } finally {
        body = null; // drop the recording
        setPhase("idle");
        setTarget(null);
      }
    },
    [announce, insert, waitForToken],
  );

  const start = useCallback(
    async (key: string) => {
      setError(null);
      setTarget(key);
      setPhase("starting");
      const type = pickRecordingType((t) => MediaRecorder.isTypeSupported?.(t) ?? false);
      if (!type) {
        setPhase("idle");
        setError({ target: key, message: "This browser can't record audio in a format we accept. Please type your question." });
        return;
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      } catch (err) {
        const message = micErrorMessage(err);
        setPhase("idle");
        setTarget(null);
        setError({ target: key, message });
        announce(message);
        return;
      }
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: RECORDING_BITS_PER_SECOND });
      } catch (err) {
        stream.getTracks().forEach((t) => t.stop());
        const message = micErrorMessage(err);
        setPhase("idle");
        setTarget(null);
        setError({ target: key, message });
        return;
      }
      const chunks: Blob[] = [];
      const startedAt = Date.now();
      const state = {
        recorder,
        stream,
        chunks,
        type: (recorder.mimeType || type).toLowerCase().startsWith("audio/") ? recorder.mimeType || type : type,
        cancelled: false,
        timer: setInterval(() => {
          const ms = Date.now() - startedAt;
          setElapsedMs(ms);
          if (ms >= VOICE_MAX_SECONDS * 1000 && recorder.state === "recording") recorder.stop();
        }, 200),
        audioCtx: null as AudioContext | null,
        raf: 0,
        startedAt,
      };
      rec.current = state;
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };
      recorder.onstop = () => {
        teardown();
        rec.current = null;
        if (state.cancelled) {
          chunks.length = 0;
          setPhase("idle");
          setTarget(null);
          return;
        }
        const blob = new Blob(chunks, { type: state.type });
        chunks.length = 0;
        if (blob.size === 0) {
          setPhase("idle");
          setTarget(null);
          setError({ target: key, message: "Nothing was recorded. Please try again." });
          return;
        }
        if (blob.size > VOICE_MAX_BYTES) {
          setPhase("idle");
          setTarget(null);
          setError({ target: key, message: "That recording is too large. Please try a shorter one." });
          return;
        }
        void send(key, blob);
      };

      // Level meter (visual only). Optional: without Web Audio the bars just stay still.
      try {
        const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctx) {
          const ctx = new Ctx();
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 512;
          ctx.createMediaStreamSource(stream).connect(analyser);
          const buf = new Uint8Array(analyser.fftSize);
          const tick = () => {
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (const v of buf) sum += ((v - 128) / 128) ** 2;
            setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 4));
            state.raf = requestAnimationFrame(tick);
          };
          state.audioCtx = ctx;
          state.raf = requestAnimationFrame(tick);
        }
      } catch {
        // No level meter.
      }

      setElapsedMs(0);
      recorder.start(1000);
      setPhase("recording");
      announce(`Recording. Up to ${VOICE_MAX_SECONDS} seconds. Press the microphone button again to stop.`);
    },
    [announce, send, teardown],
  );

  /** The mic button for `key` was pressed. */
  const toggle = useCallback(
    (key: string) => {
      if (phase === "recording") {
        if (target === key) rec.current?.recorder.stop();
        return;
      }
      if (phase !== "idle" && phase !== "notice") return;
      if (phase === "notice" && target === key) return;
      if (!readNoticeSeen()) {
        setError(null);
        setTarget(key);
        setPhase("notice");
        return;
      }
      void start(key);
    },
    [phase, target, start],
  );

  const acceptNotice = useCallback(() => {
    try {
      window.localStorage.setItem(VOICE_NOTICE_KEY, "1");
    } catch {
      // Private mode: the notice shows again next time.
    }
    if (target) void start(target);
  }, [target, start]);

  /** Escape while recording, or "Not now" on the notice: throw the recording away. */
  const cancel = useCallback(() => {
    const r = rec.current;
    if (r) {
      r.cancelled = true;
      if (r.recorder.state !== "inactive") r.recorder.stop();
      else teardown();
      announce("Recording discarded.");
      return;
    }
    if (phase === "notice") {
      setPhase("idle");
      setTarget(null);
    }
  }, [announce, phase, teardown]);

  // Stop the microphone if the form goes away mid-recording.
  useEffect(
    () => () => {
      const r = rec.current;
      if (r) {
        r.cancelled = true;
        if (r.recorder.state !== "inactive") r.recorder.stop();
        clearInterval(r.timer);
        cancelAnimationFrame(r.raf);
        r.stream.getTracks().forEach((t) => t.stop());
      }
    },
    [],
  );

  return {
    supported,
    phase,
    target,
    elapsedMs,
    level,
    error,
    announcement,
    used,
    toggle,
    acceptNotice,
    cancel,
    /** Render a Turnstile widget (action "transcribe") while this is true. */
    showTurnstile: supported && needsCheck && phase !== "idle",
    turnstileRef,
    onTurnstileToken,
  };
}

export type VoiceInput = ReturnType<typeof useVoiceInput>;
