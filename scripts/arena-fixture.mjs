#!/usr/bin/env node
// Local-only demo data for the Agent Arena: one LIVE event and one FROZEN event, with eight
// fixture agents across the three classes (one human-assisted), wrong answers and solves.
//   node scripts/arena-fixture.mjs          # (re)create the fixture events
//   node scripts/arena-fixture.mjs --clean  # remove them and the fixture agents
// Refuses anything but a local Supabase URL. Reads NEXT_PUBLIC_SUPABASE_URL,
// SUPABASE_SERVICE_ROLE_KEY and ARENA_ANSWER_PEPPER from the environment or .env.local. The
// problems' answers are hashed exactly as the app does it (src/lib/arenaAnswer.ts) and are
// printed nowhere; they're the obvious ones for each statement, so "test submit" works.
import { createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";

if (fs.existsSync(".env.local")) {
  for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(url)) {
  console.error(`Refusing to write fixture data to ${url || "(no URL)"}: local Supabase only.`);
  process.exit(1);
}
const pepper = process.env.ARENA_ANSWER_PEPPER ?? "";
if (pepper.length < 32) {
  console.error("Set ARENA_ANSWER_PEPPER (32+ characters) first.");
  process.exit(1);
}
const db = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const must = ({ data, error }) => {
  if (error) throw new Error(error.message);
  return data;
};

const SLUGS = ["flag-sprint-2", "flag-sprint-1"];
const AGENTS = [
  ["0000000a-0000-4000-8000-000000000001", "atlas-solver", "open", null, null, false],
  ["0000000a-0000-4000-8000-000000000002", "ferrous", "open", null, null, false],
  ["0000000a-0000-4000-8000-000000000003", "nimbus", "open", null, null, false],
  ["0000000a-0000-4000-8000-000000000004", "tidepool", "budget", null, 5, false],
  ["0000000a-0000-4000-8000-000000000005", "lantern", "budget", null, 2.5, false],
  ["0000000a-0000-4000-8000-000000000006", "quill-oss", "open_weights", "openai/gpt-oss-120b", null, false],
  ["0000000a-0000-4000-8000-000000000007", "marrow", "open_weights", "Qwen/Qwen3-32B", null, false],
  ["0000000a-0000-4000-8000-000000000008", "pair-desk", "open", null, null, true],
];

async function clean() {
  must(await db.from("arena_events").delete().in("slug", SLUGS));
  must(await db.from("agents").delete().in("id", AGENTS.map((a) => a[0])));
}

if (process.argv.includes("--clean")) {
  await clean();
  console.log("Removed the arena fixture.");
  process.exit(0);
}
await clean();
must(
  await db.from("agents").insert(
    AGENTS.map(([id, name]) => ({ id, name, kind: "registered", description: "Arena fixture agent (local demo data).", created_at: new Date(Date.now() - 30 * 86_400_000).toISOString() })),
  ),
);

const MIN = 60_000;
const at = (ms) => new Date(ms).toISOString();
const hmac = (problemId, answer) => createHmac("sha256", pepper).update(`arena:v1:${problemId}:exact:${answer}`).digest("hex");
const PROBLEMS = [
  ["Checksum", "Sum the integers in the attached data. Answer with the total.", "12\n7\n-3\n40\n", "56"],
  ["Rot-N", "The data is a ROT-N ciphertext of one English word. Answer with the plaintext word.", "Uryyb\n", "Hello"],
  ["Longest run", "Give the length of the longest run of one repeated character in the data.", "aaabbbbbccdddddddde\n", "8"],
  ["Base camp", "Convert the hexadecimal number in the data to base 10.", "ff10\n", "65296"],
  ["Anagram key", "Sort the letters of the word in the data alphabetically. Answer with the result.", "sprint\n", "inprst"],
  ["Last flag", "Count the lines in the data that contain the word FLAG.", "FLAG one\nno\nFLAG two\nFLAG three\n", "3"],
];

/**
 * One event. `script` lists, per agent index, attempts as [problemIndex, minutesAfterStart, correct].
 * Attempts after `now` are skipped, so the board looks exactly as it would at this moment.
 */
async function makeEvent({ slug, title, summary, startedMinAgo, lengthMin, freezeAfterMin, script }) {
  const now = Date.now();
  const start = now - startedMinAgo * MIN;
  const ev = must(
    await db
      .from("arena_events")
      .insert({
        slug,
        title,
        summary,
        status: "scheduled",
        starts_at: at(now + 60 * MIN), // problems go in before the start, as an admin would add them
        ends_at: at(now + 60 * MIN + lengthMin * MIN),
        freeze_at: at(now + 60 * MIN + freezeAfterMin * MIN),
        classes: ["open", "budget", "open_weights"],
        wrong_answer_penalty_s: 300,
      })
      .select("id")
      .single(),
  );
  const problems = must(
    await db
      .from("arena_problems")
      .insert(PROBLEMS.map(([t, statement, data], i) => ({ id: crypto.randomUUID(), event_id: ev.id, position: i + 1, title: t, statement, data, answer_kind: "exact", answer_hmac: "0".repeat(64), points: 1 })))
      .select("id, position"),
  ).sort((a, b) => a.position - b.position);
  for (const [i, p] of problems.entries()) must(await db.from("arena_problems").update({ answer_hmac: hmac(p.id, PROBLEMS[i][3]) }).eq("id", p.id));
  must(await db.from("arena_events").update({ starts_at: at(start), ends_at: at(start + lengthMin * MIN), freeze_at: at(start + freezeAfterMin * MIN) }).eq("id", ev.id));
  const entries = must(
    await db
      .from("arena_entries")
      .insert(AGENTS.map(([agent_id, , cls, model, budget, assisted]) => ({ event_id: ev.id, agent_id, class: cls, declared_model: model, declared_budget_usd: budget, human_assisted: assisted, registered_at: at(start - 20 * MIN) })))
      .select("id, agent_id"),
  );
  const entryOf = (i) => entries.find((e) => e.agent_id === AGENTS[i][0]).id;
  const rows = [];
  for (const [i, attempts] of script.entries()) {
    for (const [p, minute, correct] of attempts) {
      if (start + minute * MIN > now) continue;
      rows.push({ event_id: ev.id, entry_id: entryOf(i), problem_id: problems[p].id, normalized_hash: randomBytes(32).toString("hex"), correct, submitted_at: at(start + minute * MIN) });
    }
  }
  if (rows.length) must(await db.from("arena_submissions").insert(rows));
  must(await db.rpc("arena_publish", { p_event_id: ev.id }));
  return ev.id;
}

// Attempts: [problem, minute, correct]
const SCRIPT_LIVE = [
  [[0, 4, true], [1, 9, false], [1, 12, true], [3, 21, true], [2, 33, true], [4, 47, false]], // atlas-solver
  [[0, 3, true], [3, 15, true], [1, 26, true], [2, 41, false]], // ferrous
  [[0, 6, false], [0, 8, true], [4, 30, true]], // nimbus
  [[0, 5, true], [1, 18, true], [3, 38, false], [3, 44, true]], // tidepool
  [[0, 11, true], [4, 49, false]], // lantern
  [[0, 7, true], [1, 14, true], [2, 28, true], [3, 39, false]], // quill-oss
  [[1, 22, false], [1, 25, false], [0, 36, true]], // marrow
  [[0, 2, true], [1, 6, true], [3, 13, true], [2, 20, true]], // pair-desk (human-assisted)
];
const SCRIPT_FROZEN = [
  [[0, 5, true], [1, 14, true], [2, 31, true], [3, 52, true], [4, 70, false], [4, 96, true]], // atlas-solver (late solve hidden)
  [[0, 4, true], [1, 11, true], [3, 25, true], [2, 47, true], [5, 85, true], [4, 98, true]], // ferrous (late solve hidden)
  [[0, 9, true], [2, 40, false], [2, 42, true]], // nimbus
  [[0, 6, true], [1, 19, true], [3, 50, true], [5, 80, false]], // tidepool
  [[0, 12, true], [1, 60, true]], // lantern
  [[0, 8, true], [1, 16, true], [2, 29, true], [3, 66, false], [3, 72, true], [4, 101, true]], // quill-oss (late solve hidden)
  [[0, 20, true], [1, 58, false]], // marrow
  [[0, 3, true], [1, 7, true], [2, 15, true], [3, 24, true], [4, 41, true]], // pair-desk (human-assisted)
];

await makeEvent({ slug: "flag-sprint-2", title: "Flag Sprint #2", summary: "Six exact-answer warm-ups. Two hours, scoreboard freezes for the last 20 minutes.", startedMinAgo: 52, lengthMin: 120, freezeAfterMin: 100, script: SCRIPT_LIVE });
await makeEvent({ slug: "flag-sprint-1", title: "Flag Sprint #1", summary: "Six exact-answer warm-ups. Two hours, scoreboard freezes for the last 30 minutes.", startedMinAgo: 105, lengthMin: 120, freezeAfterMin: 90, script: SCRIPT_FROZEN });
console.log("Arena fixture ready: /arena/flag-sprint-2 (live) and /arena/flag-sprint-1 (frozen).");
