import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { acceptedAudioType, inspectAudio, VOICE_MAX_BYTES, VOICE_MAX_SECONDS } from "@/lib/audio";
import { BODY_LIMITS, maxBodyBytes } from "@/lib/limits";
import { cleanTranscript, issueVoiceSession, readCookie, validVoiceSession, VOICE_SESSION_TTL_SECONDS } from "@/lib/services/transcribe";
import { newYorkMidnight } from "@/lib/services/support";
import { formatClock, insertAtCursor, micErrorMessage, pickRecordingType, voiceSupported } from "@/lib/voice";

// Voice input, the pure parts: which audio is accepted (type, container, track, length), where the
// transcript goes in the field, browser support checks, and the signed Turnstile session cookie.

const fixture = (name: string) => new Uint8Array(fs.readFileSync(`tests/fixtures/audio/${name}`));

describe("accepted audio types (Content-Type)", () => {
  it("accepts WebM/Opus and MP4/AAC as MediaRecorder labels them", () => {
    expect(acceptedAudioType("audio/webm")).toBe("webm");
    expect(acceptedAudioType("audio/webm;codecs=opus")).toBe("webm");
    expect(acceptedAudioType('audio/webm; codecs="opus"')).toBe("webm");
    expect(acceptedAudioType("audio/mp4")).toBe("mp4");
    expect(acceptedAudioType("audio/mp4;codecs=mp4a.40.2")).toBe("mp4");
    expect(acceptedAudioType("audio/x-m4a")).toBe("mp4");
  });

  it("refuses everything else", () => {
    for (const t of [null, "", "audio/wav", "audio/mpeg", "audio/ogg;codecs=opus", "video/webm", "video/mp4", "audio/webm;codecs=vorbis", "audio/mp4;codecs=opus", "application/octet-stream", "text/plain"]) {
      expect(acceptedAudioType(t), String(t)).toBeNull();
    }
  });

  it("caps the body at 2 MB on /api/transcribe only", () => {
    expect(VOICE_MAX_BYTES).toBe(2 * 1024 * 1024);
    expect(maxBodyBytes("/api/transcribe")).toBe(BODY_LIMITS.transcribe);
    expect(maxBodyBytes("/api/transcribe/")).toBe(BODY_LIMITS.transcribe);
    expect(maxBodyBytes("/api/questions")).toBe(BODY_LIMITS.default);
  });
});

describe("inspectAudio (container, track and length from the bytes)", () => {
  it("reads the length of a live Chrome MediaRecorder WebM (no Duration header) from its block timecodes", () => {
    const r = inspectAudio(fixture("chrome-2s.webm"), "webm");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.info.durationSeconds).toBeCloseTo(2.4, 1);
  });

  it("reads seekable WebM, streamed WebM, plain and fragmented (Safari-style) AAC", () => {
    const len = (name: string, type: "webm" | "mp4") => {
      const r = inspectAudio(fixture(name), type);
      if (!r.ok) throw new Error(`${name}: ${r.reason}`);
      return r.info.durationSeconds;
    };
    expect(len("seekable-3s.webm", "webm")).toBeCloseTo(3, 1);
    expect(len("plain-3s.m4a", "mp4")).toBeCloseTo(3, 1);
    expect(len("safari-like-3s.m4a", "mp4")).toBeCloseTo(3, 1);
    expect(len("long-65s-stream.webm", "webm")).toBeGreaterThan(VOICE_MAX_SECONDS + 1);
    expect(len("long-65s.m4a", "mp4")).toBeGreaterThan(VOICE_MAX_SECONDS + 1);
  });

  it("refuses a container that doesn't match the declared type", () => {
    expect(inspectAudio(fixture("chrome-2s.webm"), "mp4")).toEqual({ ok: false, reason: "unsupported_type" });
    expect(inspectAudio(fixture("plain-3s.m4a"), "webm")).toEqual({ ok: false, reason: "unsupported_type" });
  });

  it("refuses a video track, and Opus inside MP4 (only AAC is accepted there)", () => {
    expect(inspectAudio(fixture("with-video-3s.webm"), "webm")).toEqual({ ok: false, reason: "unsupported_type" });
    expect(inspectAudio(fixture("chrome-2s.mp4"), "mp4")).toEqual({ ok: false, reason: "unsupported_type" });
  });

  it("refuses junk, empty and truncated input without throwing", () => {
    expect(inspectAudio(new Uint8Array(0), "webm").ok).toBe(false);
    expect(inspectAudio(new Uint8Array(0), "mp4").ok).toBe(false);
    expect(inspectAudio(new TextEncoder().encode("#!/bin/sh\nrm -rf /\n"), "webm")).toEqual({ ok: false, reason: "unsupported_type" });
    const webm = fixture("chrome-2s.webm");
    expect(inspectAudio(webm.slice(0, 40), "webm")).toEqual({ ok: false, reason: "unsupported_type" }); // header only: no track yet
    const m4a = fixture("plain-3s.m4a");
    expect(inspectAudio(m4a.slice(0, 64), "mp4").ok).toBe(false);
    const random = new Uint8Array(4096).map((_, i) => (i * 7919) & 0xff);
    expect(inspectAudio(random, "webm").ok).toBe(false);
    expect(inspectAudio(random, "mp4").ok).toBe(false);
  });
});

describe("insertAtCursor (the transcript goes where the cursor was)", () => {
  it("inserts at the cursor with spaces where words would touch", () => {
    expect(insertAtCursor("Hello world", 5, 5, "there")).toEqual({ value: "Hello there world", caret: 11, truncated: false });
    expect(insertAtCursor("", 0, 0, "  my sourdough is flat ")).toEqual({ value: "my sourdough is flat", caret: 20, truncated: false });
    expect(insertAtCursor("Why? ", 5, 5, "It fails.")).toEqual({ value: "Why? It fails.", caret: 14, truncated: false });
  });

  it("replaces a selection, clamps bad positions, and respects maxLength", () => {
    expect(insertAtCursor("use X here", 4, 5, "Docker").value).toBe("use Docker here");
    expect(insertAtCursor("abc", 99, 120, "d").value).toBe("abc d");
    const r = insertAtCursor("12345", 5, 5, "abcdef", 9);
    expect(r).toEqual({ value: "12345 abc", caret: 9, truncated: true });
  });
});

describe("browser support", () => {
  const Rec = Object.assign(function MediaRecorder() {}, { isTypeSupported: (t: string) => t === "audio/mp4" });
  const nav = { mediaDevices: { getUserMedia: () => Promise.resolve() } };

  it("needs MediaRecorder, getUserMedia and an accepted format", () => {
    expect(voiceSupported(undefined)).toBe(false);
    expect(voiceSupported({ navigator: nav })).toBe(false);
    expect(voiceSupported({ MediaRecorder: Rec })).toBe(false);
    expect(voiceSupported({ MediaRecorder: Rec, navigator: { mediaDevices: {} } })).toBe(false);
    expect(voiceSupported({ MediaRecorder: Rec, navigator: nav })).toBe(true);
    const nothing = Object.assign(function MediaRecorder() {}, { isTypeSupported: () => false });
    expect(voiceSupported({ MediaRecorder: nothing, navigator: nav })).toBe(false);
  });

  it("prefers WebM/Opus, falls back to MP4", () => {
    expect(pickRecordingType(() => true)).toBe("audio/webm;codecs=opus");
    expect(pickRecordingType((t) => t.startsWith("audio/mp4"))).toBe("audio/mp4;codecs=mp4a.40.2");
    expect(pickRecordingType(() => false)).toBeNull();
    expect(
      pickRecordingType(() => {
        throw new Error("nope");
      }),
    ).toBeNull();
  });

  it("explains a denied or missing microphone clearly", () => {
    expect(micErrorMessage(new DOMException("denied", "NotAllowedError"))).toMatch(/Microphone access is blocked/);
    expect(micErrorMessage({ name: "NotFoundError" })).toMatch(/No microphone was found/);
    expect(micErrorMessage({ name: "NotReadableError" })).toMatch(/busy/);
    expect(micErrorMessage(new Error("?"))).toMatch(/didn't start/);
  });

  it("formats the timer", () => {
    expect(formatClock(0)).toBe("0:00");
    expect(formatClock(7_900)).toBe("0:07");
    expect(formatClock(60_000)).toBe("1:00");
  });
});

describe("transcript text", () => {
  it("is plain, single-spaced text without control or bidi characters", () => {
    expect(cleanTranscript("  Hello\u0000 world\u202e!\n\nNext line\u200b. ")).toBe("Hello world ! Next line .");
    expect(cleanTranscript("x".repeat(10_000))).toHaveLength(4000);
    expect(cleanTranscript("   ")).toBe("");
  });
});

describe("voice session cookie (Turnstile on the first clip of a session)", () => {
  const secret = "test-secret";
  const now = Date.UTC(2026, 11, 19, 12);

  it("accepts its own signature until it expires", () => {
    const v = issueVoiceSession(secret, now);
    expect(validVoiceSession(v, secret, now)).toBe(true);
    expect(validVoiceSession(v, secret, now + (VOICE_SESSION_TTL_SECONDS - 1) * 1000)).toBe(true);
    expect(validVoiceSession(v, secret, now + VOICE_SESSION_TTL_SECONDS * 1000)).toBe(false);
  });

  it("refuses forged, altered, far-future and malformed values", () => {
    const v = issueVoiceSession(secret, now);
    expect(validVoiceSession(v, "other-secret", now)).toBe(false);
    const [, exp, sig] = v.split(".");
    expect(validVoiceSession(`v1.${Number(exp) + 60}.${sig}`, secret, now)).toBe(false);
    expect(validVoiceSession(issueVoiceSession(secret, now + 48 * 3600_000), secret, now)).toBe(false);
    for (const bad of [null, undefined, "", "v1", "v1.x.y", `v2.${exp}.${sig}`]) expect(validVoiceSession(bad, secret, now)).toBe(false);
  });

  it("reads the cookie from a Cookie header", () => {
    expect(readCookie("a=1; lucy_voice=abc.def; b=2", "lucy_voice")).toBe("abc.def");
    expect(readCookie("xlucy_voice=1", "lucy_voice")).toBeNull();
    expect(readCookie(null, "lucy_voice")).toBeNull();
  });
});

describe("support meter month bounds", () => {
  it("finds New York midnight across DST", () => {
    expect(newYorkMidnight(2026, 12).toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(newYorkMidnight(2026, 7).toISOString()).toBe("2026-07-01T04:00:00.000Z");
    expect(newYorkMidnight(2026, 13).toISOString()).toBe("2027-01-01T05:00:00.000Z");
    expect(newYorkMidnight(2026, 3, 8).toISOString()).toBe("2026-03-08T05:00:00.000Z");
  });
});
