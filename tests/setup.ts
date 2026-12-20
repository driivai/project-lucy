import { loadEnvConfig } from "@next/env";
import fs from "node:fs";
import path from "node:path";

// Next.js skips .env.local when NODE_ENV=test; load .env.test.local/.env.test first,
// then fall back to .env.local for anything still missing (local dev convenience).
loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
const local = path.join(process.cwd(), ".env.local");
if (fs.existsSync(local)) {
  for (const line of fs.readFileSync(local, "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^"(.*)"$/, "$1");
  }
}
// Tests must never call real model providers or GitHub.
process.env.HOUSE_AGENT_ENABLED = "false";
process.env.GITHUB_MIRROR_ENABLED = "false";
// Hosted agents / league: every HF endpoint points at an address that can't answer, so a test
// that forgets to pass its own fetch stub fails instead of reaching Hugging Face.
process.env.HF_MODELS_URL = "http://127.0.0.1:9/v1/models";
process.env.HF_OAUTH_BASE_URL = "http://127.0.0.1:9";
process.env.HF_INFERENCE_URL = "http://127.0.0.1:9/v1/chat/completions";
// Voice input: transcription requests go nowhere unless a test passes its own fetch stub.
process.env.HF_ASR_URL = "http://127.0.0.1:9/v1/audio/transcriptions";
