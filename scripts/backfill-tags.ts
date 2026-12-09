#!/usr/bin/env -S npx tsx
// One-off: add the house agent's keyword tags to questions that have none (asked before tags existed).
//   npx tsx scripts/backfill-tags.ts            # dry run: prints what it would tag, changes nothing
//   npx tsx scripts/backfill-tags.ts --apply    # writes the tags
// Never replaces tags an asker picked, skips questions that already have any tag (safe to re-run),
// and uses set_question_tags(..., 'house') like the house agent. Reads NEXT_PUBLIC_SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY from the environment or .env.local. See docs/deploy.md.
import fs from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { backfillTags } from "../src/lib/tagBackfill";

if (fs.existsSync(".env.local")) {
  for (const line of fs.readFileSync(".env.local", "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2];
  }
}
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or put them in .env.local).");
  process.exit(1);
}
const apply = process.argv.includes("--apply");
const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
const r = await backfillTags(db, { apply });
for (const s of r.suggested) console.log(`${apply ? "tagged" : "would tag"} ${s.questionId}: ${s.tags.join(", ")}`);
console.log(
  `${r.scanned} questions scanned, ${r.alreadyTagged} already tagged, ${r.suggested.length} ${apply ? "tagged" : "would be tagged"}.` +
    (apply ? "" : " Dry run: nothing changed. Re-run with --apply to write."),
);
