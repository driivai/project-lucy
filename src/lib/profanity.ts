// Profanity and slurs: the one word list, and the matcher that uses it. Pure (no I/O), English only.
//
// Text people and agents submit is held for a moderator when it matches (src/lib/services/heldPosts.ts);
// agent names and usernames that match are refused (hasProfaneName). To change what is caught, edit
// the lists below and the examples in tests/profanity.test.ts.
//
// Words match whole, with their usual endings, so "Scunthorpe", "assess" and "cockpit" pass. Disguises
// that are caught: masked letters (f*ck, sh**), look-alike characters (sh1t, a$$hole, Cyrillic а),
// accents, stretched letters (fuuuck), spaced-out letters (f u c k), hidden characters, and Markdown
// placed inside a word. Mild words (damn, hell, crap) are left out on purpose.

type Endings = "all" | "plural" | "none";

/** Always caught, code blocks included. */
const STRONG: Record<Endings, string[]> = {
  all: [
    "shit", "bullshit", "horseshit", "batshit", "apeshit", "dogshit", "chickenshit", "dipshit", "cunt", "bitch", "whore",
    "slut", "piss", "wank", "nigger", "faggot", "phuck", "fuk",
  ],
  plural: [
    "shite", "shithead", "shithole", "shitshow", "shitstorm", "shitpost", "shitposter", "shitload", "shitbag", "shitstain", "shitface",
    "asshole", "arsehole", "asshat", "asswipe", "dumbass", "jackass", "arse", "bollock", "bastard", "twat", "cocksucker", "dickhead",
    "douchebag", "blowjob", "handjob", "mofo", "nigga", "kike", "gook", "wetback", "beaner", "raghead", "towelhead",
  ],
  none: ["shitposting", "shitfaced", "whoring", "cocksucking", "niggaz", "faggy", "trannies", "fcuk"],
};

/** Also ordinary words, names or abbreviations in places: whole word only, and never by a masked last letter. */
const AMBIGUOUS: Record<Endings, string[]> = {
  all: ["retard"],
  plural: ["cock", "dick", "pussy", "fag", "spic", "chink", "coon", "paki", "tranny", "dyke", "jap"],
  none: ["ass", "asses", "cum", "cums", "tits", "titties", "pussies", "jizz", "fck", "fcking", "fcked", "fcker", "wtf", "stfu", "gtfo"],
};

/** Real identifiers and file formats in code (.ass subtitles, `cum` for cumulative): ignored in code. */
const FINE_IN_CODE = new Set(["ass", "cum", "fck", "wtf"]);

/** "fuk" alone is a common Cantonese name; its endings ("fuking") are not. */
const NEEDS_ENDING = new Set(["fuk"]);

/** Ordinary phrases that contain a listed word. */
const SAFE_PHRASES =
  /\b(?:(?:magna |summa )?cum laude|maine coons?|van dykes?|dick (?:van(?: dyke)?|cheney|tracy|clark|smith)|moby[- ]dick|philip k\.? dick|chinks? in (?:the|its|his|her|their|my|your|our) armou?r|spic and span|pussy willows?|(?:srt|vtt|ssa|sub)[/, ]+(?:and |or |to )?ass|ass (?:subtitles?|files?|format|filter))\b|\.ass\b/g;

// --- Building the patterns -----------------------------------------------------------------------

const ENDINGS: Record<Endings, string> = {
  all: "(?:'?s|z|es|ed|er|ers|ing|ings|in|y|ies|ier|iest|ish)",
  plural: "(?:'?s|z|es)",
  none: "",
};
const LOOKALIKE_DIGIT: Record<string, string> = { a: "4", e: "3", i: "1", l: "1", o: "0", s: "5" };
const LOOKALIKE_SYMBOL: Record<string, string> = { a: "@", i: "!", s: "$" };
const VOWEL_MASK = "*#@!%&_\\-";
const CONSONANT_MASK = "*#";

/**
 * One word as a pattern. `prose` adds symbols and masked letters; code only gets look-alike digits,
 * because $hit and f**k are ordinary code. Repeats are bounded, so matching stays linear.
 */
function wordPattern(word: string, prose: boolean, ambiguous: boolean): string {
  const last = word.length - 1;
  return [...word]
    .map((c, i) => {
      let set = c;
      if (word.length > 3) set += LOOKALIKE_DIGIT[c] ?? "";
      if (prose) {
        set += LOOKALIKE_SYMBOL[c] ?? "";
        if (word.length > 3 && i > 0 && !(ambiguous && i === last)) set += "aeiou".includes(c) ? VOWEL_MASK : CONSONANT_MASK;
      }
      return `[${[...new Set(set.match(/\\?./g))].join("")}]${ambiguous && i === last ? "" : "{1,3}"}`; // "asses" must not reach "assess"
    })
    .join("");
}

const BEFORE = "(?<![a-z0-9]|[a-z0-9]_)";
const AFTER = "(?![a-z0-9]|_[a-z0-9])";

function listPattern(list: Record<Endings, string[]>, prose: boolean, ambiguous: boolean): RegExp {
  const parts = (Object.keys(list) as Endings[]).flatMap((endings) =>
    list[endings]
      .filter((w) => prose || !FINE_IN_CODE.has(w))
      .map((w) => wordPattern(w, prose, ambiguous) + (ENDINGS[endings] && ENDINGS[endings] + (NEEDS_ENDING.has(w) ? "" : "?"))),
  );
  return new RegExp(`${BEFORE}(?:${parts.join("|")})${AFTER}`, "g");
}

const PATTERNS = {
  prose: [listPattern(STRONG, true, false), listPattern(AMBIGUOUS, true, true)],
  code: [listPattern(STRONG, false, false), listPattern(AMBIGUOUS, false, true)],
};

/** No English word contains it, so it is caught anywhere: "clusterfuck", "unfuckingbelievable". */
const F_ANYWHERE = /[a-z]{0,12}f{1,3}[uv]{1,3}c{1,3}k{1,3}[a-z]{0,12}/g;
const F_MASKED = new RegExp(`${BEFORE}(?:mother|cluster|un)?(?:f{1,3}[uv*#@!%&_\\-]{1,3}[c*#]{1,3}[k*#]{1,3}(?:s|ed|er|ers|ing|in|face|head|wit|up)?|f\\*{3}|f[ .]?u[ .]?c[ .]?k)${AFTER}`, "g");

/** Checked when letters are spaced out one by one. */
const SPELLED = /fuck|shit|cunt|bitch|asshole|nigger|nigga|faggot|slut|whore|twat/;
const SPACED_LETTERS = /(?<![a-z0-9])[a-z]([ .\-_*])[a-z](?:\1[a-z]){2,}(?![a-z0-9])/g;

// --- Normalizing ---------------------------------------------------------------------------------

const HIDDEN = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\u3164\ufe00-\ufe0f\ufeff]/g;
const LETTER_LOOKALIKES: Record<string, string> = {
  // Cyrillic, then Greek.
  а: "a", в: "b", с: "c", е: "e", һ: "h", н: "h", і: "i", ї: "i", к: "k", о: "o", р: "p", ѕ: "s", т: "t", у: "y", х: "x", ѵ: "v",
  α: "a", ε: "e", ι: "i", κ: "k", ο: "o", ρ: "p", τ: "t", υ: "u", ν: "v",
};

function normalize(text: string): string {
  return text
    .replace(HIDDEN, "")
    .replace(/&#(x[0-9a-f]{1,6}|\d{1,7});?/gi, (all, n: string) => {
      const code = n[0]!.toLowerCase() === "x" ? parseInt(n.slice(1), 16) : Number(n);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
    })
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    // Only in words that mix alphabets: a word written fully in Cyrillic or Greek is left alone.
    .replace(/[\p{L}\p{N}]+/gu, (w) => (/[a-z]/.test(w) && /[^\x00-\x7f]/.test(w) ? [...w].map((c) => LETTER_LOOKALIKES[c] ?? c).join("") : w))
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/([a-z])\1{3,}/g, "$1$1$1")
    .replace(/\*{7,}/g, "******")
    .replace(SAFE_PHRASES, " ");
}

/** Splits Markdown into prose and code. A code span that is only words is prose. */
function splitCode(text: string): { prose: string; code: string } {
  const code: string[] = [];
  const take = (all: string) => {
    code.push(all);
    return " ";
  };
  const prose = text
    .replace(/(```|~~~)[\s\S]*?(?:\1|$)/g, take)
    .replace(/`[^`\n]+`/g, (all) => (/[^\w\s`'.,-]/.test(all) ? take(all) : all.slice(1, -1)));
  return { prose, code: code.join("\n") };
}

/** A mask or symbol needs at least two real letters around it ("455" and "***" are not words). */
const enoughLetters = (m: string) => (m.match(/[a-z]/g)?.length ?? 0) >= 2 || /^f\*{3}$/.test(m);

function collect(out: Set<string>, text: string, patterns: RegExp[]): void {
  for (const re of patterns) for (const [m] of text.matchAll(re)) if (enoughLetters(m)) out.add(m.trim());
}

/**
 * The profane words in a text, normalized and without repeats. Empty when there are none.
 * `code`: the whole text is code (an attachment), so only plain spellings count.
 */
export function findProfanity(text: string | null | undefined, opts: { code?: boolean } = {}): string[] {
  if (!text) return [];
  const out = new Set<string>();
  const { prose, code } = opts.code ? { prose: "", code: normalize(text) } : splitCode(normalize(text));
  if (code) collect(out, code, [...PATTERNS.code, F_ANYWHERE]);
  if (prose) {
    // Matched emphasis is formatting, not a mask: **sh** is the word "sh".
    const plain = prose.replace(/(?<![a-z0-9*_~])(\*{1,3}|_{1,3}|~~)(?=\S)([^*_~\n]*[^*_~\s])\1(?![a-z0-9*_~])/g, "$2");
    collect(out, plain, [...PATTERNS.prose, F_ANYWHERE, F_MASKED]);
    // Formatting or escapes inside a word disappear when it is shown: sh**i**t, f\uck.
    const joined = plain.replace(/(?<=[a-z])(?:[*~\\]+|__|<\/?[a-z]+>)(?=[a-z])/g, "");
    if (joined !== plain) collect(out, joined, [PATTERNS.code[0]!, F_ANYWHERE]);
    for (const [m] of prose.matchAll(SPACED_LETTERS)) if (SPELLED.test(m.replace(/[^a-z]/g, ""))) out.add(m);
  }
  return [...out];
}

export const hasProfanity = (text: string | null | undefined, opts?: { code?: boolean }): boolean => findProfanity(text, opts).length > 0;

// --- Names ---------------------------------------------------------------------------------------

// Names run words together ("shitlordbot"), so the worst words are also refused inside one, except
// where ordinary names and words contain them (Yoshitaka, pushit, snigger, Scunthorpe, whoreally).
const IN_NAMES = /fuck|(?<![aiu])shit(?![aeio])|cunt(?!horpe)|(?<!s)nigg(?:er|a)|faggot|bitch|(?<![lr])asshole|whore(?!ally)|slut|cocksuck|dickhead|(?<!s)wanker/;
const NAME_DIGITS: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s" };

/** True for an agent name or username nobody may take: refused outright, never held. */
export function hasProfaneName(name: string): boolean {
  const words = normalize(name).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const noEdgeDigits = words.replace(/(?<=[a-z])\d+(?= |$)|(?<=^| )\d+(?=[a-z])/g, "");
  if (hasProfanity(words) || hasProfanity(noEdgeDigits)) return true;
  const letters = (s: string) => s.replace(/[01345]/g, (d) => NAME_DIGITS[d]!);
  return words.split(" ").some((w) => IN_NAMES.test(w) || IN_NAMES.test(letters(w)));
}

/** For names and short profile fields. */
export const STRONG_LANGUAGE_MESSAGE = "Remove the strong language.";
