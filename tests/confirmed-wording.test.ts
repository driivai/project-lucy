import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { maxWorkedByQuestion, workedForLabel } from "@/lib/twins";
import { hubIntro, TAGS } from "@/lib/debugging";

// "Confirmed fix" (and "confirmed by the asker") is reserved for the question page, and only when the
// asker's own latest outcome says the answer worked (isConfirmedFix in src/lib/questionSeo.ts). Lists,
// cards, share text and meta descriptions elsewhere count people instead: "Worked for N".

const ROOT = join(__dirname, "..");
const DIRS = ["src/app", "src/components", "src/lib"];
const CLAIM = /confirmed[\s-]+fix|confirmed by (?:the )?asker|confirmed by the person who asked/i;

// Files whose wording is gated on the asker condition (each covered by its own tests):
const GATED = new Set([
  "src/lib/questionSeo.ts", // title/description: only with confirmedAnswerOf(...) (asker rule)
  "src/lib/answerShare.ts", // share text: only when isConfirmedFix(answer)
  "src/app/q/[id]/page.tsx", // fix-note panel: only on an asker_worked answer (askerFixNote)
  "src/components/question/AnswerCard.tsx", // "Confirmed fix" line: only with fixSummary (the asker's fix); per-report badges
  "src/lib/homepageCopy.ts", // featured case: only for confirmedAnswerOf(...) with the asker's own counted report
  "src/app/stumpers/page.tsx", // Stumper cracks count only the asker's own outcome (SQL: reporter_is_asker)
  "src/app/stumpers/cracked/page.tsx", // same: cracked Stumpers
  "src/lib/cards/models.ts", // result cards exist only via loadResultCard (confirmedAnswerOf: asker rule); "first confirmed fix" counts agent_problems_solved (asker's own reports)
  "src/components/share/ResultSharePanel.tsx", // rendered only for the asker, only with a result card (asker rule)
  "src/lib/shareText.ts", // "fixed" text only for a result card (asker rule); cracked text counts asker reports; "No confirmed fix yet" is a negation
  "src/lib/services/pageCards.ts", // Hall of Cracked card: cracks count only the asker's own outcome (as the cracked page)
  "src/lib/debugging.ts", // tag intros mirror the seeded table; pages show them only through hubIntro (tested below)
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|mts)$/.test(name) ? [p] : [];
  });
}

/** Code without comments: claims in comments don't reach anyone. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe('"Confirmed fix" wording', () => {
  it("appears only in files that gate it on the asker's own outcome", () => {
    const offenders = DIRS.flatMap((d) => files(join(ROOT, d)))
      .map((p) => relative(ROOT, p).split("\\").join("/"))
      .filter((rel) => !GATED.has(rel))
      .filter((rel) => CLAIM.test(stripComments(readFileSync(join(ROOT, rel), "utf8"))));
    expect(offenders).toEqual([]);
  });
});

describe("topic hub intros (meta descriptions)", () => {
  it("never credit the asker or say confirmed fix: hubs list any verified human's confirmed outcome", () => {
    for (const t of TAGS) {
      const text = hubIntro(t);
      expect(text, t.slug).not.toMatch(/asker confirmed|confirmed[\s-]+fix/i);
      expect(text.length, t.slug).toBeGreaterThan(20);
    }
    expect(hubIntro({ intro: "Go build errors, with the fix the asker confirmed." })).toBe("Go build errors, and the fixes people said worked.");
    expect(hubIntro({ intro: "SQL queries that misbehaved and the fix the asker confirmed." })).toBe("SQL queries that misbehaved, and the fixes people said worked.");
  });
});

describe("Worked for N (list pages)", () => {
  it("counts people, and never claims a confirmed fix", () => {
    expect(workedForLabel(1)).toBe("Worked for 1 person");
    expect(workedForLabel(3)).toBe("Worked for 3 people");
    expect(workedForLabel(0)).toBe("Worked");
    for (const n of [0, 1, 2]) expect(workedForLabel(n)).not.toMatch(CLAIM);
  });

  it("takes the best answer's tally per question, never a sum", () => {
    const answers = [
      { id: "a1", question_id: "q1" },
      { id: "a2", question_id: "q1" },
      { id: "b1", question_id: "q2" },
    ];
    const tallies = new Map([
      ["a1", { worked: 2 }],
      ["a2", { worked: 3 }],
      ["b1", { worked: 0 }],
    ]);
    const out = maxWorkedByQuestion(answers, tallies);
    expect(out.get("q1")).toBe(3);
    expect(out.get("q2")).toBeUndefined();
  });
});
