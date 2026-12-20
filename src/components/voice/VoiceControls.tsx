"use client";

import { useEffect, useRef } from "react";
import { Turnstile } from "@/components/Turnstile";
import { Button } from "@/components/ui/Button";
import { cn } from "@/components/ui/cn";
import { formatClock, VOICE_HINT, VOICE_MAX_SECONDS, VOICE_NOTICE } from "@/lib/voice";
import type { VoiceInput } from "./useVoiceInput";

function MicIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
    </svg>
  );
}

function StopIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" />
    </svg>
  );
}

/** Five bars that follow the microphone level. Decorative: the timer carries the state. */
function LevelMeter({ level }: { level: number }) {
  return (
    <span className="inline-flex h-4 items-end gap-0.5" aria-hidden="true" data-testid="voice-level">
      {[0.15, 0.3, 0.5, 0.7, 0.85].map((t) => (
        <span key={t} className={cn("w-1 rounded-sm transition-[height] duration-75", level >= t ? "bg-danger" : "bg-border-strong")} style={{ height: `${25 + t * 75}%` }} />
      ))}
    </span>
  );
}

/**
 * The mic button for one field, with the timer and level meter while it records. A real toggle
 * button: aria-pressed while recording, Enter/Space to start and stop, Escape to discard.
 */
export function MicButton({ voice, target, label, className }: { voice: VoiceInput; target: string; label: string; className?: string }) {
  if (!voice.supported) return null;
  const mine = voice.target === target;
  const recording = mine && voice.phase === "recording";
  const busy = voice.phase === "transcribing" || voice.phase === "starting" || (voice.phase === "recording" && !mine);
  const statusId = `voice-status-${target}`;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-2", className)}>
      {recording && (
        <span id={statusId} className="inline-flex items-center gap-2 font-mono text-xs text-danger" data-testid={`voice-timer-${target}`}>
          <LevelMeter level={voice.level} />
          <span>
            {formatClock(voice.elapsedMs)} / {formatClock(VOICE_MAX_SECONDS * 1000)}
          </span>
        </span>
      )}
      {mine && voice.phase === "transcribing" && (
        <span id={statusId} className="font-mono text-xs text-muted" data-testid={`voice-transcribing-${target}`}>
          Transcribing…
        </span>
      )}
      <button
        type="button"
        onClick={() => voice.toggle(target)}
        onKeyDown={(e) => {
          if (e.key === "Escape" && recording) {
            e.preventDefault();
            voice.cancel();
          }
        }}
        aria-label={label}
        aria-pressed={recording}
        aria-describedby={mine && voice.phase !== "idle" && voice.phase !== "notice" ? statusId : undefined}
        aria-busy={mine && voice.phase === "transcribing" ? true : undefined}
        disabled={busy}
        title={recording ? "Stop recording (Esc discards)" : label}
        data-testid={`voice-mic-${target}`}
        className={cn(
          "inline-flex h-11 w-11 items-center justify-center rounded-full border transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-50",
          recording ? "border-danger bg-danger/15 text-danger" : "border-border-strong text-muted hover:text-fg",
        )}
      >
        {recording ? <StopIcon className="h-4 w-4" /> : <MicIcon className="h-5 w-5" />}
      </button>
    </span>
  );
}

/** The one-time notice before the first recording, and errors, for one field. */
export function VoiceMessages({ voice, target }: { voice: VoiceInput; target: string }) {
  const startRef = useRef<HTMLButtonElement>(null);
  const showNotice = voice.supported && voice.phase === "notice" && voice.target === target;
  useEffect(() => {
    if (showNotice) startRef.current?.focus();
  }, [showNotice]);
  if (!voice.supported) return null;
  const error = voice.error?.target === target ? voice.error.message : null;
  return (
    <>
      {showNotice && (
        <div role="group" aria-label="Before you record" data-testid={`voice-notice-${target}`} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border-strong bg-bg px-3 py-2 text-sm text-fg">
          <p className="min-w-0 flex-1">{VOICE_NOTICE}</p>
          <span className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={voice.cancel}>
              Not now
            </Button>
            <Button ref={startRef} type="button" size="sm" onClick={voice.acceptNotice}>
              Start recording
            </Button>
          </span>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger" data-testid={`voice-error-${target}`}>
          {error}
        </p>
      )}
    </>
  );
}

/** "Paste exact error messages…", once the field has had voice input. */
export function VoiceHint({ voice, target, className }: { voice: VoiceInput; target: string; className?: string }) {
  if (!voice.supported || !voice.used.includes(target)) return null;
  return (
    <p className={cn("text-xs text-muted", className)} data-testid={`voice-hint-${target}`}>
      {VOICE_HINT}
    </p>
  );
}

/** Screen-reader announcements (recording started, transcript inserted) and the Turnstile check. */
export function VoiceLive({ voice }: { voice: VoiceInput }) {
  if (!voice.supported) return null;
  return (
    <>
      <p role="status" aria-live="polite" className="sr-only" data-testid="voice-live">
        {voice.announcement}
      </p>
      {voice.showTurnstile && <Turnstile ref={voice.turnstileRef} onToken={voice.onTurnstileToken} action="transcribe" />}
    </>
  );
}
