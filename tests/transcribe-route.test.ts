import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TURNSTILE_VERIFY_URL } from "@/lib/turnstile";

// POST /api/transcribe (voice input in the ask form), with the database and the network faked:
// type and size are checked before anything else, then the container's own length; Turnstile on
// the first clip of a session; 10/hour and 30/day per IP plus a site-wide ceiling; Whisper with a
// 30 s timeout and one retry; every attempt counted in house_agent_calls; plain text back; and
// the audio never reaches the disk or the logs.

const h = vi.hoisted(() => ({
  now: 0,
  events: new Map<string, number[]>(),
  hits: [] as string[],
  settings: { pause_new_questions: false, read_only_mode: false },
  settingsCalls: 0,
  inserted: [] as { table: string; rows: Record<string, unknown>[] }[],
}));

vi.mock("@/lib/services/questions", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/questions")>()),
  // Same contract as the SQL rate_limit_hit: seconds to wait, or 0 (and the hit is recorded).
  rateLimitHit: async (bucket: string, key: string, max: number, windowSeconds: number) => {
    h.hits.push(`${bucket}:${key}`);
    const k = `${bucket}:${key}`;
    const live = (h.events.get(k) ?? []).filter((t) => t > h.now - windowSeconds * 1000);
    h.events.set(k, live);
    if (live.length >= max) return Math.ceil((live[0]! + windowSeconds * 1000 - h.now) / 1000);
    live.push(h.now);
    return 0;
  },
}));
vi.mock("@/lib/services/siteSettings", async (orig) => ({
  ...(await orig<typeof import("@/lib/services/siteSettings")>()),
  getSiteSettings: async () => {
    h.settingsCalls += 1;
    return h.settings;
  },
}));
vi.mock("@/lib/supabase/admin", () => ({
  adminClient: () => ({
    from: (table: string) => ({
      insert: async (rows: Record<string, unknown>[]) => {
        h.inserted.push({ table, rows });
        return { error: null };
      },
    }),
  }),
}));

const fixture = (name: string) => new Uint8Array(fs.readFileSync(`tests/fixtures/audio/${name}`));
const WEBM = fixture("chrome-2s.webm");
const M4A = fixture("safari-like-3s.m4a");
const ASR_URL = "http://127.0.0.1:9/v1/audio/transcriptions";

type Asr = (init: RequestInit) => Promise<Response>;
let asr: Asr;
let turnstileOk: (token: string) => boolean;
let fetchSpy: ReturnType<typeof vi.spyOn>;
const asrCalls: { url: string; init: RequestInit }[] = [];

const saved: Record<string, string | undefined> = {};
const ENV = ["HF_TOKEN", "HF_ASR_MODEL", "IDENTITY_HASH_SECRET", "TURNSTILE_SECRET_KEY", "VERCEL_ENV", "TRANSCRIBE_DAILY_CAP", "VOICE_INPUT_ENABLED"];

beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.HF_TOKEN = "hf_test_token";
  process.env.HF_ASR_MODEL = "openai/whisper-large-v3-turbo";
  process.env.IDENTITY_HASH_SECRET = "identity-test-secret";
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.VERCEL_ENV;
  delete process.env.TRANSCRIBE_DAILY_CAP;
  delete process.env.VOICE_INPUT_ENABLED;
  h.now = Date.UTC(2026, 11, 19, 12);
  h.events.clear();
  h.hits.length = 0;
  h.settings = { pause_new_questions: false, read_only_mode: false };
  h.settingsCalls = 0;
  h.inserted.length = 0;
  asrCalls.length = 0;
  asr = async () => Response.json({ text: " my sourdough comes out flat " });
  turnstileOk = (t) => t === "good-token";
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === TURNSTILE_VERIFY_URL) {
      const token = new URLSearchParams(String(init?.body)).get("response") ?? "";
      return Response.json(turnstileOk(token) ? { success: true, action: "transcribe" } : { success: false, "error-codes": ["invalid-input-response"] });
    }
    if (url === ASR_URL) {
      asrCalls.push({ url, init: init ?? {} });
      return asr(init ?? {});
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

function post(body: BodyInit | null, opts: { type?: string; ip?: string; token?: string; cookie?: string; headers?: Record<string, string> } = {}) {
  const headers: Record<string, string> = { "x-forwarded-for": opts.ip ?? "203.0.113.7", ...opts.headers };
  if (opts.type !== "") headers["content-type"] = opts.type ?? "audio/webm;codecs=opus";
  if (opts.token) headers["x-turnstile-token"] = opts.token;
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request("http://localhost:3000/api/transcribe", { method: "POST", headers, body: body as BodyInit, duplex: "half" } as RequestInit);
}

const route = async () => (await import("@/app/api/transcribe/route")).POST;
const sessionCookie = (res: Response) => /lucy_voice=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];

/** Nothing past validation ran: no settings read, no Turnstile, no rate-limit hit, no model call. */
function expectNothingElse() {
  expect(h.settingsCalls).toBe(0);
  expect(h.hits).toEqual([]);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(h.inserted).toEqual([]);
}

describe("POST /api/transcribe: type, size and length are checked first", () => {
  it("refuses types other than WebM/Opus and MP4/AAC with 415, before anything else", async () => {
    const POST = await route();
    for (const type of ["audio/wav", "video/webm", "audio/ogg;codecs=opus", "audio/webm;codecs=vorbis", "application/json", ""]) {
      const res = await POST(post(WEBM, { type }));
      expect(res.status, type).toBe(415);
      expect((await res.json()).error.code).toBe("unsupported_media_type");
    }
    expectNothingElse();
  });

  it("refuses bytes that don't match the declared type, a video track, and Opus-in-MP4 (415)", async () => {
    const POST = await route();
    for (const [bytes, type] of [
      [M4A, "audio/webm"],
      [WEBM, "audio/mp4"],
      [fixture("with-video-3s.webm"), "audio/webm"],
      [fixture("chrome-2s.mp4"), "audio/mp4"],
      [new TextEncoder().encode("<script>alert(1)</script>"), "audio/webm"],
    ] as const) {
      expect((await POST(post(bytes, { type }))).status).toBe(415);
    }
    expectNothingElse();
  });

  it("refuses more than 2 MB (declared, or streamed without a length) with 413, and an empty body with 400", async () => {
    const POST = await route();
    const declared = await POST(post(WEBM, { headers: { "content-length": String(2 * 1024 * 1024 + 1) } }));
    expect(declared.status).toBe(413);
    let sent = 0;
    const chunk = new Uint8Array(256 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent >= 3 * 1024 * 1024) return c.close();
        sent += chunk.byteLength;
        c.enqueue(chunk);
      },
    });
    const streamed = await POST(post(stream));
    expect(streamed.status).toBe(413);
    expect((await streamed.json()).error.code).toBe("payload_too_large");
    expect(sent).toBeLessThan(3 * 1024 * 1024); // stopped reading at the cap
    expect((await POST(post(new Uint8Array(0)))).status).toBe(400);
    expectNothingElse();
  });

  it("refuses recordings over 60 seconds (413 audio_too_long), measured from the container", async () => {
    const POST = await route();
    for (const [name, type] of [["long-65s-stream.webm", "audio/webm"], ["long-65s.m4a", "audio/mp4"]] as const) {
      const res = await POST(post(fixture(name), { type }));
      expect(res.status, name).toBe(413);
      expect((await res.json()).error.code).toBe("audio_too_long");
    }
    expectNothingElse();
  });

  it("refuses unreadable audio of the right family with 400", async () => {
    const POST = await route();
    // Header and track, cut off before the first cluster: the right format, but no audio to time.
    const cluster = Buffer.from(WEBM).indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
    expect(cluster).toBeGreaterThan(0);
    const res = await POST(post(WEBM.slice(0, cluster), { type: "audio/webm" }));
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("invalid_audio");
    expectNothingElse();
  });
});

describe("POST /api/transcribe: transcription", () => {
  it("returns plain text only and calls Whisper with the configured model, in memory", async () => {
    const POST = await route();
    const res = await POST(post(WEBM));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "my sourdough comes out flat" });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(asrCalls).toHaveLength(1);
    const { init } = asrCalls[0]!;
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer hf_test_token");
    const form = init.body as FormData;
    // Pinned to Hugging Face's own HF Inference provider.
    expect(form.get("model")).toBe("openai/whisper-large-v3-turbo:hf-inference");
    const file = form.get("file") as File;
    expect(file.type).toBe("audio/webm");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(WEBM);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    // Counted for the /support meter: one row, no question, zero tokens.
    expect(h.inserted).toEqual([
      { table: "house_agent_calls", rows: [{ model: "asr:openai/whisper-large-v3-turbo", prompt_tokens: 0, completion_tokens: 0, question_id: null, ok: true }] },
    ]);
  });

  it("stays on hf-inference even when HF_ASR_MODEL names another provider", async () => {
    const POST = await route();
    for (const [env, sent] of [
      ["openai/whisper-large-v3:deepinfra", "openai/whisper-large-v3:hf-inference"],
      ["openai/whisper-large-v3-turbo:fal-ai:extra", "openai/whisper-large-v3-turbo:hf-inference"],
      [" openai/whisper-large-v3 ", "openai/whisper-large-v3:hf-inference"],
      ["", "openai/whisper-large-v3-turbo:hf-inference"],
    ] as const) {
      process.env.HF_ASR_MODEL = env;
      asrCalls.length = 0;
      expect((await POST(post(WEBM, { ip: `198.51.100.${sent.length}` }))).status).toBe(200);
      expect((asrCalls[0]!.init.body as FormData).get("model"), env).toBe(sent);
    }
    // The meter row names the model without the provider suffix.
    expect(h.inserted.at(-1)!.rows[0]!.model).toBe("asr:openai/whisper-large-v3-turbo");
  });

  it("accepts MP4/AAC (Safari) too", async () => {
    const POST = await route();
    const res = await POST(post(M4A, { type: "audio/mp4" }));
    expect(res.status).toBe(200);
    expect(((asrCalls[0]!.init.body as FormData).get("file") as File).name).toBe("clip.m4a");
  });

  it("retries once after a 5xx and counts both attempts", async () => {
    let n = 0;
    asr = async () => (++n === 1 ? new Response("upstream busy", { status: 503 }) : Response.json({ text: "second try" }));
    const res = await (await route())(post(WEBM));
    expect(res.status).toBe(200);
    expect((await res.json()).text).toBe("second try");
    expect(h.inserted[0]!.rows.map((r) => r.ok)).toEqual([false, true]);
  });

  it("times out after two attempts (504) and doesn't retry a 4xx", async () => {
    asr = async () => {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const POST = await route();
    const timedOut = await POST(post(WEBM));
    expect(timedOut.status).toBe(504);
    expect((await timedOut.json()).error.code).toBe("transcription_timeout");
    expect(asrCalls).toHaveLength(2);
    expect(h.inserted[0]!.rows.map((r) => r.ok)).toEqual([false, false]);

    asrCalls.length = 0;
    asr = async () => Response.json({ error: "model_not_supported" }, { status: 400 });
    const refused = await POST(post(WEBM, { ip: "203.0.113.8" }));
    expect(refused.status).toBe(502);
    expect(asrCalls).toHaveLength(1);
    expect(errors).toHaveBeenCalled();
  });

  it("uses a 30 second timeout per attempt", async () => {
    const { ASR_TIMEOUT_MS, ASR_ATTEMPTS } = await import("@/lib/services/transcribe");
    expect(ASR_TIMEOUT_MS).toBe(30_000);
    expect(ASR_ATTEMPTS).toBe(2);
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await (await route())(post(WEBM));
    expect(timeout).toHaveBeenCalledWith(30_000);
  });

  it("answers 422 when no speech was heard", async () => {
    asr = async () => Response.json({ text: "   " });
    const res = await (await route())(post(WEBM));
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("no_speech");
  });

  it("is unavailable (503) without HF_TOKEN, when switched off, or while asking is paused", async () => {
    const POST = await route();
    delete process.env.HF_TOKEN;
    expect((await POST(post(WEBM))).status).toBe(503);
    process.env.HF_TOKEN = "hf_test_token";
    process.env.VOICE_INPUT_ENABLED = "false";
    expect((await POST(post(WEBM))).status).toBe(503);
    delete process.env.VOICE_INPUT_ENABLED;
    h.settings = { pause_new_questions: true, read_only_mode: false };
    expect((await POST(post(WEBM))).status).toBe(503);
    expect(asrCalls).toHaveLength(0);
    expect(h.hits).toEqual([]);
  });
});

describe("POST /api/transcribe: Turnstile on the first clip of a session", () => {
  beforeEach(() => {
    process.env.TURNSTILE_SECRET_KEY = "turnstile-secret";
  });

  it("asks for the check when there is no token and no session (403), without spending a rate-limit hit", async () => {
    const res = await (await route())(post(WEBM));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("turnstile_required");
    expect(h.hits).toEqual([]);
    expect(asrCalls).toHaveLength(0);
  });

  it("refuses a bad token (403 turnstile_failed)", async () => {
    const res = await (await route())(post(WEBM, { token: "forged" }));
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("turnstile_failed");
    expect(asrCalls).toHaveLength(0);
  });

  it("verifies the first clip, then a signed session cookie covers the next ones", async () => {
    const POST = await route();
    const first = await POST(post(WEBM, { token: "good-token" }));
    expect(first.status).toBe(200);
    const setCookie = first.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/lucy_voice=v1\./);
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Path=\/api\/transcribe/);
    expect(setCookie).not.toMatch(/Max-Age|Expires/i); // ends with the browser session
    const turnstileCalls = () => fetchSpy.mock.calls.filter((c: unknown[]) => String(c[0]) === TURNSTILE_VERIFY_URL).length;
    expect(turnstileCalls()).toBe(1);

    const cookie = `lucy_voice=${sessionCookie(first)}`;
    const second = await POST(post(WEBM, { cookie }));
    expect(second.status).toBe(200);
    expect(second.headers.get("set-cookie")).toBeNull();
    expect(turnstileCalls()).toBe(1); // not checked again

    const forged = await POST(post(WEBM, { cookie: `lucy_voice=${sessionCookie(first)!.replace(/.$/, (c) => (c === "A" ? "B" : "A"))}` }));
    expect(forged.status).toBe(403);
  });

  it("expired sessions need the check again", async () => {
    const { issueVoiceSession } = await import("@/lib/services/transcribe");
    const old = issueVoiceSession("identity-test-secret", Date.now() - 13 * 3600_000);
    expect((await (await route())(post(WEBM, { cookie: `lucy_voice=${old}` }))).status).toBe(403);
  });

  it("fails closed in production without the secret (503)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    delete process.env.TURNSTILE_SECRET_KEY;
    process.env.VERCEL_ENV = "production";
    const res = await (await route())(post(WEBM, { token: "good-token" }));
    expect(res.status).toBe(503);
    expect((await res.json()).error.code).toBe("bot_protection_unavailable");
    expect(asrCalls).toHaveLength(0);
  });
});

describe("POST /api/transcribe: rate limits", () => {
  it("allows 10 clips per IP per hour, then 429 with Retry-After; another IP is unaffected", async () => {
    const POST = await route();
    for (let i = 0; i < 10; i++) expect((await POST(post(WEBM))).status).toBe(200);
    const limited = await POST(post(WEBM));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(asrCalls).toHaveLength(10);
    expect((await POST(post(WEBM, { ip: "198.51.100.9" }))).status).toBe(200);
    // The key is the IP hash, never the raw IP.
    expect(h.hits.some((k) => k.includes("203.0.113.7"))).toBe(false);
  });

  it("allows 30 clips per IP per day across hours", async () => {
    const POST = await route();
    for (let hour = 0; hour < 3; hour++) {
      for (let i = 0; i < 10; i++) expect((await POST(post(WEBM))).status).toBe(200);
      h.now += 3601_000;
    }
    const res = await POST(post(WEBM));
    expect(res.status).toBe(429);
    expect(asrCalls).toHaveLength(30);
    h.now += 24 * 3600_000;
    expect((await POST(post(WEBM))).status).toBe(200);
  });

  it("caps the whole site at 200 clips a day by default", async () => {
    const { serverEnv } = await import("@/lib/env");
    expect(serverEnv.voice.dailyCap).toBe(200);
    await (await route())(post(WEBM));
    // The site-wide bucket is checked with that maximum.
    expect(h.hits).toContain("transcribe_global:all");
  });

  it("stops the whole site at TRANSCRIBE_DAILY_CAP", async () => {
    process.env.TRANSCRIBE_DAILY_CAP = "3";
    const POST = await route();
    for (let i = 0; i < 3; i++) expect((await POST(post(WEBM, { ip: `192.0.2.${i}` }))).status).toBe(200);
    expect((await POST(post(WEBM, { ip: "192.0.2.99" }))).status).toBe(429);
  });
});

describe("POST /api/transcribe: audio is never written to disk or logs", () => {
  it("no fs writes and no log line carries audio or transcript, on success and on failure", async () => {
    const writes = [
      vi.spyOn(fs, "writeFile").mockName("writeFile"),
      vi.spyOn(fs, "writeFileSync"),
      vi.spyOn(fs, "appendFile"),
      vi.spyOn(fs, "appendFileSync"),
      vi.spyOn(fs, "createWriteStream"),
      vi.spyOn(fsp, "writeFile"),
      vi.spyOn(fsp, "appendFile"),
    ];
    const opens = [vi.spyOn(fs, "openSync").mockName("openSync"), vi.spyOn(fs, "open").mockName("open"), vi.spyOn(fsp, "open").mockName("fsp.open")];
    const longM4a = fixture("long-65s.m4a");
    const logs = (["log", "info", "warn", "error", "debug", "trace"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => {}));
    const stdout = vi.spyOn(process.stdout, "write");
    const stderr = vi.spyOn(process.stderr, "write");
    const POST = await route();

    asr = async () => Response.json({ text: "secret plan dictated" });
    expect((await POST(post(WEBM))).status).toBe(200);
    asr = async () => new Response("boom", { status: 500 });
    expect((await POST(post(WEBM, { ip: "203.0.113.20" }))).status).toBe(502);
    asr = async () => Response.json({ error: "bad audio" }, { status: 400 });
    expect((await POST(post(M4A, { type: "audio/mp4", ip: "203.0.113.21" }))).status).toBe(502);
    expect((await POST(post(longM4a, { type: "audio/mp4" }))).status).toBe(413);

    for (const w of writes) expect(w, w.getMockName()).not.toHaveBeenCalled();
    // Opening files to read (module loading) is fine; opening one to write is not.
    const { O_WRONLY, O_RDWR, O_APPEND, O_CREAT } = fs.constants;
    const writesFlag = (flags: unknown) =>
      typeof flags === "number" ? (flags & (O_WRONLY | O_RDWR | O_APPEND | O_CREAT)) !== 0 : typeof flags === "string" && /[wa+]/.test(flags);
    for (const o of opens) expect(o.mock.calls.filter((c) => writesFlag(c[1])), o.getMockName()).toEqual([]);
    const logged = [...logs, stdout, stderr].flatMap((s) => s.mock.calls.flat()).map((a) => (typeof a === "string" ? a : a instanceof Uint8Array ? `<bytes ${a.length}>` : JSON.stringify(a) ?? ""));
    const text = logged.join("\n");
    const audioB64 = Buffer.from(WEBM.subarray(200, 260)).toString("base64");
    expect(text).not.toContain(audioB64);
    expect(text).not.toContain(Buffer.from(WEBM.subarray(200, 260)).toString("hex"));
    expect(text).not.toContain("<bytes");
    expect(text).not.toContain("secret plan dictated");
    expect(text).not.toContain("boom");
    expect(text).not.toContain("bad audio");
    // What is logged is a short code only.
    expect(text).toMatch(/transcribe: asr_http_500 after 2 attempt\(s\)/);
  });

  it("the voice modules never import fs or write files", () => {
    for (const f of ["src/app/api/transcribe/route.ts", "src/lib/services/transcribe.ts", "src/lib/audio.ts", "src/lib/voice.ts", "src/components/voice/useVoiceInput.ts"]) {
      const src = fs.readFileSync(path.join(process.cwd(), f), "utf8");
      expect(src, f).not.toMatch(/from "(node:)?fs(\/promises)?"|require\("(node:)?fs"\)|writeFile|createWriteStream|localStorage\.setItem\([^)]*audio/);
      expect(src, f).not.toMatch(/console\.\w+\([^)]*\b(audio|blob|body|chunks|text)\b[^)]*\)/);
    }
  });
});
