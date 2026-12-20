#!/usr/bin/env node
// Measures speech-to-text through the Hugging Face router, the way /api/transcribe calls it:
// which providers serve each model, latency per clip, and what came back.
//
//   HF_TOKEN=hf_... node scripts/measure-asr.mjs clip.webm [model ...] [--runs 5]
//
// Defaults to HF_ASR_MODEL (or openai/whisper-large-v3-turbo) on hf-inference, the provider
// /api/transcribe is pinned to. Name another "model:provider" only to compare. The clip is sent
// as-is and never saved.
// Billing per provider: https://huggingface.co/settings/billing (usage appears there within minutes).
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const runsAt = args.indexOf("--runs");
const runs = runsAt >= 0 ? Math.max(1, Number(args.splice(runsAt, 2)[1]) || 5) : 5;
const [file, ...models] = args;
const token = process.env.HF_TOKEN;
if (!file || !token) {
  console.error("Usage: HF_TOKEN=hf_... node scripts/measure-asr.mjs <clip.webm|clip.m4a> [model ...] [--runs N]");
  process.exit(2);
}
if (models.length === 0) models.push(`${(process.env.HF_ASR_MODEL || "openai/whisper-large-v3-turbo").split(":")[0]}:hf-inference`);
const url = process.env.HF_ASR_URL || "https://router.huggingface.co/v1/audio/transcriptions";
const audio = fs.readFileSync(file);
const type = file.endsWith(".webm") ? "audio/webm" : "audio/mp4";

for (const model of models) {
  const id = model.split(":")[0];
  const meta = await fetch(`https://huggingface.co/api/models/${id}?expand[]=inferenceProviderMapping`).then((r) => r.json()).catch(() => ({}));
  const live = Object.entries(meta.inferenceProviderMapping ?? {})
    .filter(([, m]) => m.status === "live" && m.task === "automatic-speech-recognition")
    .map(([p]) => p);
  console.log(`\n${model}\n  providers (live, ASR): ${live.join(", ") || "none"}`);
  const times = [];
  for (let i = 0; i < runs; i++) {
    const form = new FormData();
    form.set("model", model);
    form.set("response_format", "json");
    form.set("file", new Blob([audio], { type }), path.basename(file));
    const t0 = performance.now();
    const res = await fetch(url, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: form, signal: AbortSignal.timeout(30_000) }).catch((e) => e);
    const ms = Math.round(performance.now() - t0);
    if (res instanceof Error) {
      console.log(`  run ${i + 1}: ${res.name} after ${ms} ms`);
      continue;
    }
    const body = await res.json().catch(() => null);
    const provider = res.headers.get("x-inference-provider") ?? "?";
    if (res.ok) times.push(ms);
    console.log(`  run ${i + 1}: HTTP ${res.status} in ${ms} ms (provider ${provider})${i === 0 ? `\n    ${JSON.stringify(body).slice(0, 400)}` : ""}`);
  }
  if (times.length) {
    // Successful runs only.
    const s = [...times].sort((a, b) => a - b);
    console.log(`  latency: median ${s[Math.floor(s.length / 2)]} ms, min ${s[0]} ms, max ${s[s.length - 1]} ms over ${s.length} run(s)`);
  }
}
