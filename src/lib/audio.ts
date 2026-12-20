// Voice input: what /api/transcribe accepts, checked from the bytes themselves. Pure functions,
// no I/O: the audio is only ever an in-memory Uint8Array and nothing here logs or stores it.
//
// Accepted: what MediaRecorder produces in current browsers for speech.
//   audio/webm with an Opus track (Chrome, Edge, Firefox)
//   audio/mp4 with an AAC (mp4a) track (Safari)
// Anything else, a video track included, is refused.

import { BODY_LIMITS } from "@/lib/limits";

export const VOICE_MAX_SECONDS = 60;
export const VOICE_MAX_BYTES = BODY_LIMITS.transcribe;
/** Encoders stop a frame or two after the 60 s timer fires; allow that much over. */
export const VOICE_DURATION_SLACK_SECONDS = 1;

export type AudioContainer = "webm" | "mp4";

/** "audio/webm;codecs=opus" -> "webm"; null for any type we don't accept. */
export function acceptedAudioType(contentType: string | null | undefined): AudioContainer | null {
  if (!contentType) return null;
  const [base, ...params] = contentType.toLowerCase().split(";").map((s) => s.trim());
  const codecs = params.find((p) => p.startsWith("codecs="))?.slice("codecs=".length).replace(/"/g, "").trim();
  if (base === "audio/webm") return !codecs || codecs === "opus" ? "webm" : null;
  if (base === "audio/mp4" || base === "audio/x-m4a" || base === "audio/m4a") {
    return !codecs || /^mp4a(\.40\.\d+)?$/.test(codecs) ? "mp4" : null;
  }
  return null;
}

export interface AudioInfo {
  container: AudioContainer;
  /** Seconds, from the container's own timing. */
  durationSeconds: number;
}

export type AudioCheck = { ok: true; info: AudioInfo } | { ok: false; reason: "unsupported_type" | "unreadable" };

/** Reads the container: it must match the declared type, hold one Opus/AAC audio track and no video. */
export function inspectAudio(bytes: Uint8Array, declared: AudioContainer): AudioCheck {
  try {
    const parsed = declared === "webm" ? parseWebm(bytes) : parseMp4(bytes);
    if (parsed === "wrong_format") return { ok: false, reason: "unsupported_type" };
    if (parsed === null) return { ok: false, reason: "unreadable" };
    return { ok: true, info: { container: declared, durationSeconds: parsed } };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}

// --- WebM (Matroska/EBML) ---------------------------------------------------------------------

const EBML = 0x1a45dfa3;
const DOC_TYPE = 0x4282;
const SEGMENT = 0x18538067;
const INFO = 0x1549a966;
const TIMECODE_SCALE = 0x2ad7b1;
const DURATION = 0x4489;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const TRACK_TYPE = 0x83;
const CODEC_ID = 0x86;
const CLUSTER = 0x1f43b675;
const CLUSTER_TIMECODE = 0xe7;
const SIMPLE_BLOCK = 0xa3;
const BLOCK_GROUP = 0xa0;
const BLOCK = 0xa1;
/** Elements we descend into instead of skipping. Unknown-size (live) Segment and Cluster work too. */
const WEBM_MASTERS = new Set([SEGMENT, INFO, TRACKS, TRACK_ENTRY, CLUSTER, BLOCK_GROUP]);

function readVint(b: Uint8Array, pos: number, keepMarker: boolean): { value: number; length: number; unknown: boolean } | null {
  const first = b[pos];
  if (first === undefined || first === 0) return null;
  const length = Math.clz32(first) - 23; // leading zeros within the byte, plus one
  if (length < 1 || length > 8 || pos + length > b.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const byte = b[pos + i]!;
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

function readUint(b: Uint8Array, pos: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i++) v = v * 256 + b[pos + i]!;
  return v;
}

function readFloat(b: Uint8Array, pos: number, size: number): number {
  const view = new DataView(b.buffer, b.byteOffset + pos, size);
  return size === 4 ? view.getFloat32(0) : size === 8 ? view.getFloat64(0) : NaN;
}

const ascii = (b: Uint8Array, pos: number, size: number) => String.fromCharCode(...b.subarray(pos, pos + size));

/** Seconds, "wrong_format" when it isn't WebM, or null when it can't be read. */
function parseWebm(b: Uint8Array): number | "wrong_format" | null {
  const headerId = readVint(b, 0, true);
  if (!headerId || headerId.value !== EBML) return "wrong_format";
  const headerSize = readVint(b, headerId.length, false);
  if (!headerSize || headerSize.unknown) return null;
  const headerEnd = headerId.length + headerSize.length + headerSize.value;
  let docType = "";
  for (let p = headerId.length + headerSize.length; p < headerEnd; ) {
    const id = readVint(b, p, true);
    const size = id && readVint(b, p + id.length, false);
    if (!id || !size) return null;
    const data = p + id.length + size.length;
    if (id.value === DOC_TYPE) docType = ascii(b, data, size.value);
    p = data + size.value;
  }
  if (docType !== "webm") return "wrong_format";

  let scale = 1_000_000; // ns per timecode tick (the WebM default)
  let declared = 0;
  let clusterTime = 0;
  let maxTicks = 0;
  let blocks = 0;
  const tracks: { type: number; codec: string }[] = [];
  let entry: { type: number; codec: string } | null = null;

  for (let p = headerEnd; p < b.length; ) {
    const id = readVint(b, p, true);
    const size = id && readVint(b, p + id.length, false);
    if (!id || !size) break; // truncated tail: keep what we have
    const data = p + id.length + size.length;
    if (WEBM_MASTERS.has(id.value)) {
      if (id.value === TRACK_ENTRY) {
        entry = { type: 0, codec: "" };
        tracks.push(entry);
      }
      p = data; // descend
      continue;
    }
    if (size.unknown) return null;
    const end = data + size.value;
    if (id.value === TIMECODE_SCALE && end <= b.length) scale = readUint(b, data, size.value);
    else if (id.value === DURATION && end <= b.length) declared = readFloat(b, data, size.value);
    else if (id.value === TRACK_TYPE && entry && end <= b.length) entry.type = readUint(b, data, size.value);
    else if (id.value === CODEC_ID && entry && end <= b.length) entry.codec = ascii(b, data, size.value);
    else if (id.value === CLUSTER_TIMECODE && end <= b.length) clusterTime = readUint(b, data, size.value);
    else if (id.value === SIMPLE_BLOCK || id.value === BLOCK) {
      const track = readVint(b, data, false);
      if (track && data + track.length + 2 <= b.length) {
        const rel = new DataView(b.buffer, b.byteOffset + data + track.length, 2).getInt16(0);
        maxTicks = Math.max(maxTicks, clusterTime + rel);
        blocks += 1;
      }
    }
    p = end;
  }

  // One Opus audio track (TrackType 2), nothing else.
  if (tracks.length !== 1 || tracks[0]!.type !== 2 || tracks[0]!.codec !== "A_OPUS") return "wrong_format";
  if (!(scale > 0)) return null;
  const fromBlocks = blocks > 0 ? (maxTicks * scale) / 1e9 : 0;
  const fromHeader = Number.isFinite(declared) && declared > 0 ? (declared * scale) / 1e9 : 0;
  const seconds = Math.max(fromBlocks, fromHeader);
  return blocks > 0 || fromHeader > 0 ? seconds : null;
}

// --- MP4 (ISO BMFF) ----------------------------------------------------------------------------

const MP4_CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "mvex", "moof", "traf"]);

interface Mp4State {
  movieScale: number;
  movieDuration: number;
  mediaScale: number;
  mediaDuration: number;
  sttsTotal: number;
  handlers: string[];
  sampleEntries: string[];
  defaultSampleDuration: number;
  fragmentEnd: number;
  // Per traf:
  trafDefault: number;
  trafBase: number | null;
  trafSum: number;
}

/** Seconds, "wrong_format" when it isn't an AAC-in-MP4 audio file, or null when unreadable. */
function parseMp4(b: Uint8Array): number | "wrong_format" | null {
  if (b.length < 8 || ascii(b, 4, 4) !== "ftyp") return "wrong_format";
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const s: Mp4State = {
    movieScale: 0,
    movieDuration: 0,
    mediaScale: 0,
    mediaDuration: 0,
    sttsTotal: 0,
    handlers: [],
    sampleEntries: [],
    defaultSampleDuration: 0,
    fragmentEnd: 0,
    trafDefault: 0,
    trafBase: null,
    trafSum: 0,
  };
  let nextFragmentStart = 0;

  const u32 = (p: number) => view.getUint32(p);
  const u64 = (p: number) => view.getUint32(p) * 2 ** 32 + view.getUint32(p + 4);

  const walk = (start: number, end: number) => {
    for (let p = start; p + 8 <= end; ) {
      let size = u32(p);
      const type = ascii(b, p + 4, 4);
      let header = 8;
      if (size === 1) {
        size = u64(p + 8);
        header = 16;
      } else if (size === 0) size = end - p;
      if (size < header) throw new Error("bad box");
      const boxEnd = Math.min(p + size, end);
      const d = p + header; // payload
      if (MP4_CONTAINERS.has(type)) {
        if (type === "traf") {
          s.trafDefault = s.defaultSampleDuration;
          s.trafBase = null;
          s.trafSum = 0;
        }
        walk(d, boxEnd);
        if (type === "traf") {
          const startAt = s.trafBase ?? nextFragmentStart;
          nextFragmentStart = startAt + s.trafSum;
          s.fragmentEnd = Math.max(s.fragmentEnd, nextFragmentStart);
        }
      } else if (type === "mvhd" || type === "mdhd") {
        const v1 = b[d] === 1;
        const scale = u32(d + (v1 ? 20 : 12));
        const dur = v1 ? u64(d + 24) : u32(d + 16);
        const known = v1 ? dur < 2 ** 53 : dur !== 0xffffffff;
        if (type === "mvhd") {
          s.movieScale = scale;
          s.movieDuration = known ? dur : 0;
        } else {
          s.mediaScale = scale;
          s.mediaDuration = known ? dur : 0;
        }
      } else if (type === "hdlr") {
        s.handlers.push(ascii(b, d + 8, 4));
      } else if (type === "stsd") {
        const count = u32(d + 4);
        for (let i = 0, q = d + 8; i < count && q + 8 <= boxEnd; i++) {
          s.sampleEntries.push(ascii(b, q + 4, 4));
          q += u32(q);
        }
      } else if (type === "stts") {
        const count = u32(d + 4);
        for (let i = 0; i < count && d + 16 + i * 8 <= boxEnd; i++) s.sttsTotal += u32(d + 8 + i * 8) * u32(d + 12 + i * 8);
      } else if (type === "trex") {
        s.defaultSampleDuration = u32(d + 12);
      } else if (type === "tfhd") {
        const flags = u32(d) & 0xffffff;
        let q = d + 8;
        if (flags & 0x1) q += 8;
        if (flags & 0x2) q += 4;
        if (flags & 0x8) s.trafDefault = u32(q);
      } else if (type === "tfdt") {
        s.trafBase = b[d] === 1 ? u64(d + 4) : u32(d + 4);
      } else if (type === "trun") {
        const flags = u32(d) & 0xffffff;
        const count = u32(d + 4);
        let q = d + 8;
        if (flags & 0x1) q += 4;
        if (flags & 0x4) q += 4;
        const per = [0x100, 0x200, 0x400, 0x800].filter((f) => flags & f).length * 4;
        if (flags & 0x100) {
          for (let i = 0; i < count && q + 4 <= boxEnd; i++, q += per) s.trafSum += u32(q);
        } else {
          s.trafSum += count * s.trafDefault;
        }
      }
      p = p + size;
    }
  };
  walk(0, b.length);

  // Exactly one track, and it is AAC audio.
  if (s.handlers.length !== 1 || s.handlers[0] !== "soun" || s.sampleEntries.length !== 1 || s.sampleEntries[0] !== "mp4a") return "wrong_format";
  const candidates: number[] = [];
  if (s.movieScale > 0 && s.movieDuration > 0) candidates.push(s.movieDuration / s.movieScale);
  if (s.mediaScale > 0) {
    if (s.mediaDuration > 0) candidates.push(s.mediaDuration / s.mediaScale);
    if (s.sttsTotal > 0) candidates.push(s.sttsTotal / s.mediaScale);
    if (s.fragmentEnd > 0) candidates.push(s.fragmentEnd / s.mediaScale);
  }
  return candidates.length ? Math.max(...candidates) : null;
}
