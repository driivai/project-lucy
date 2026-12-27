import { NextResponse } from "next/server";
import { BODY_LIMITS } from "@/lib/limits";

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}

export interface ApiErrorBody {
  error: { code: string; message: string };
}

export function apiError(status: number, code: string, message: string, headers?: HeadersInit) {
  return NextResponse.json<ApiErrorBody>({ error: { code, message } }, { status, headers });
}

export function tooManyRequests(retryAfterSeconds: number, message: string, code = "rate_limited") {
  const retry = Math.max(1, Math.ceil(retryAfterSeconds));
  return apiError(429, code, message, { "Retry-After": String(retry) });
}

/** A service's refusal as a response: a 429 carries Retry-After. */
export function refusal(r: { status: number; code: string; message: string; retryAfter?: number }) {
  return r.status === 429 ? tooManyRequests(r.retryAfter ?? 3600, r.message, r.code) : apiError(r.status, r.code, r.message);
}

/**
 * Reads a request body into memory, at most `maxBytes` (also enforced for chunked bodies without
 * Content-Length). Returns "too_large" past the cap and null when there is no body. Nothing is
 * written anywhere: the bytes live only in the returned array.
 */
export async function readBytes(req: Request, maxBytes: number): Promise<Uint8Array | "too_large" | null> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return "too_large";
  if (!req.body) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return "too_large";
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    buf.set(c, offset);
    offset += c.byteLength;
  }
  return buf;
}

/**
 * Parses a JSON body, reading at most `maxBytes` (also enforced for chunked bodies
 * without Content-Length). Oversized or invalid bodies return undefined, which the
 * route's Zod validation turns into a 400. Middleware already answers 413 for a
 * declared Content-Length over the cap.
 */
export async function readJson(req: Request, maxBytes: number = BODY_LIMITS.default): Promise<unknown> {
  try {
    const buf = await readBytes(req, maxBytes);
    if (buf === null || buf === "too_large") return undefined;
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return undefined;
  }
}

export function payloadTooLarge(maxBytes: number) {
  return apiError(413, "payload_too_large", `Request body is larger than ${Math.round(maxBytes / 1024)} KB.`);
}
