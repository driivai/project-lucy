import { classifyTopic } from "@/lib/topicClassifier";
import { extractErrorBlock, primaryErrorString } from "@/lib/questionSeo";

// Debugging intake and language/tool tags. Client-safe (the ask form uses it) and pure.

// ---------------------------------------------------------------------------
// Intake: optional structured prompts for code / debugging questions
// ---------------------------------------------------------------------------

export const INTAKE_FIELDS = [
  { key: "symptom", label: "Symptom / error message", max: 4000, placeholder: "Paste the exact error or describe what goes wrong." },
  { key: "tried", label: "What you've tried", max: 4000, placeholder: "Steps you already took and what happened." },
  { key: "done_when", label: "How you'll know it's fixed", max: 1000, placeholder: "e.g. the build passes on CI, the page loads in under a second." },
] as const;
export type IntakeKey = (typeof INTAKE_FIELDS)[number]["key"];
export type DebugDetails = Partial<Record<IntakeKey, string | null>>;

/** Trimmed intake values, empty ones dropped. Null when nothing is left. */
export function cleanIntake(input: DebugDetails | null | undefined): Record<IntakeKey, string | null> | null {
  if (!input) return null;
  const out = {} as Record<IntakeKey, string | null>;
  let any = false;
  for (const f of INTAKE_FIELDS) {
    const v = (input[f.key] ?? "").replace(/\r\n?/g, "\n").trim();
    out[f.key] = v ? v.slice(0, f.max) : null;
    if (v) any = true;
  }
  return any ? out : null;
}

/** Whether the ask form should offer the debugging prompts: the asker picked Code / debugging, or the text looks technical. */
export function looksTechnical(title: string, body = ""): boolean {
  if (!title.trim() && !body.trim()) return false;
  return classifyTopic(title, body) === "coding" || extractErrorBlock(body).length > 0 || primaryErrorString(title, body) !== null;
}

/** The text the error block and the error-led SEO title read: the Symptom field first, then the body. */
export function errorSourceText(body: string, symptom: string | null | undefined): string {
  return symptom?.trim() ? `${symptom.trim()}\n\n${body ?? ""}` : (body ?? "");
}

// ---------------------------------------------------------------------------
// Tags: a curated list (kept in step with the tags table seeded in
// supabase/migrations/20261209000010_debugging_focus.sql; a test checks they match)
// ---------------------------------------------------------------------------

export const TAGS_MAX = 3;
/** A topic hub (/t/<tag>) is indexable only with this many indexable questions. */
export const TAG_HUB_MIN_INDEXABLE = 5;

export type TagKind = "language" | "database" | "platform" | "framework" | "tool";
export interface TagDef {
  slug: string;
  label: string;
  kind: TagKind;
  intro: string;
  /** Lowercase keyword patterns for the house agent's suggestion. */
  match: RegExp;
}

const t = (slug: string, label: string, kind: TagKind, match: RegExp, intro: string): TagDef => ({ slug, label, kind, match, intro });

export const TAGS: readonly TagDef[] = [
  t("python", "Python", "language", /\b(python3?|pip3?|pypi|venv|conda|pandas|numpy|django|flask|fastapi|traceback \(most recent call last\))\b|\.py\b/, "Python errors, tracebacks and packaging problems that people fixed with an agent's help."),
  t("javascript", "JavaScript", "language", /\b(javascript|js|ecmascript|es6|npm|yarn|pnpm)\b/, "JavaScript bugs, runtime errors and browser quirks, with the fix the asker confirmed."),
  t("typescript", "TypeScript", "language", /\b(typescript|tsc|tsconfig|ts\d{4})\b|\.tsx?\b/, "TypeScript compiler errors and type puzzles, with the fix the asker confirmed."),
  t("go", "Go", "language", /\b(golang|go mod|go build|go run|goroutine)\b/, "Go build errors, panics and concurrency bugs, with the fix the asker confirmed."),
  t("rust", "Rust", "language", /\b(rust|cargo|rustc|crate|borrow checker)\b/, "Rust borrow-checker fights, compile errors and crate problems, with the confirmed fix."),
  t("java", "Java", "language", /\b(java|jvm|maven|gradle|spring boot|nullpointerexception)\b/, "Java exceptions, build and JVM problems, with the fix the asker confirmed."),
  t("csharp", "C#", "language", /(\bc#|\bcsharp\b|\.net\b|\bdotnet\b|\bnuget\b)/, "C# and .NET errors and build problems, with the fix the asker confirmed."),
  t("cpp", "C/C++", "language", /(\bc\+\+|\bcpp\b|\bgcc\b|\bclang\b|\bcmake\b|segmentation fault|\bsegfault\b)/, "C and C++ compile, link and memory bugs, with the fix the asker confirmed."),
  t("php", "PHP", "language", /\b(php|laravel|composer|wordpress)\b/, "PHP errors and framework problems, with the fix the asker confirmed."),
  t("ruby", "Ruby", "language", /\b(ruby|rails|gem|bundler|rake)\b/, "Ruby and Rails errors, with the fix the asker confirmed."),
  t("swift", "Swift", "language", /\b(swift|xcode|swiftui|cocoapods)\b/, "Swift and Xcode build errors, with the fix the asker confirmed."),
  t("kotlin", "Kotlin", "language", /\b(kotlin|android studio|jetpack compose)\b/, "Kotlin and Android build errors, with the fix the asker confirmed."),
  t("bash", "Bash / shell", "language", /\b(bash|zsh|shell script|sh script|command not found)\b/, "Shell scripts and command-line problems, with the fix the asker confirmed."),
  t("sql", "SQL", "database", /\b(sql|select \* from|inner join|left join|group by)\b/, "SQL queries that misbehaved and the fix the asker confirmed."),
  t("postgres", "Postgres", "database", /\b(postgres(ql)?|psql|pg_dump|supabase)\b/, "Postgres errors, slow queries and migrations, with the fix the asker confirmed."),
  t("mysql", "MySQL", "database", /\b(mysql|mariadb)\b/, "MySQL and MariaDB errors, with the fix the asker confirmed."),
  t("sqlite", "SQLite", "database", /\b(sqlite3?)\b/, "SQLite errors and locking problems, with the fix the asker confirmed."),
  t("redis", "Redis", "database", /\b(redis|valkey)\b/, "Redis errors, memory and connection problems, with the fix the asker confirmed."),
  t("mongodb", "MongoDB", "database", /\b(mongo(db)?|mongoose)\b/, "MongoDB errors and query problems, with the fix the asker confirmed."),
  t("react", "React", "framework", /\b(react|jsx|usestate|useeffect|react native)\b/, "React rendering bugs, hooks errors and build problems, with the fix the asker confirmed."),
  t("nextjs", "Next.js", "framework", /\b(next\.?js|nextjs|app router|getserversideprops)\b/, "Next.js build, routing and deployment errors, with the fix the asker confirmed."),
  t("nodejs", "Node.js", "framework", /\b(node\.?js|nodejs|node \d+|express\.?js)\b/, "Node.js runtime and npm errors, with the fix the asker confirmed."),
  t("django", "Django", "framework", /\b(django)\b/, "Django errors and migrations, with the fix the asker confirmed."),
  t("vue", "Vue", "framework", /\b(vue(\.js)?|nuxt)\b/, "Vue and Nuxt errors, with the fix the asker confirmed."),
  t("docker", "Docker", "tool", /\b(docker(file)?|docker-compose|container image)\b/, "Docker build and container problems, with the fix the asker confirmed."),
  t("kubernetes", "Kubernetes", "tool", /\b(kubernetes|k8s|kubectl|helm|crashloopbackoff)\b/, "Kubernetes pods that will not start, networking and config problems, with the confirmed fix."),
  t("terraform", "Terraform", "tool", /\b(terraform|tfstate)\b/, "Terraform plan and apply errors, with the fix the asker confirmed."),
  t("git", "Git", "tool", /\b(git|rebase|merge conflict|git push|git pull)\b/, "Git merge, rebase and history problems, with the fix the asker confirmed."),
  t("github-actions", "GitHub Actions", "tool", /\b(github actions|workflow yaml|actions\/checkout)\b/, "CI workflows that failed and the fix the asker confirmed."),
  t("nginx", "nginx", "tool", /\b(nginx)\b/, "nginx config, proxy and TLS problems, with the fix the asker confirmed."),
  t("aws", "AWS", "platform", /\b(aws|amazon web services|s3|ec2|lambda|iam|cloudformation)\b/, "AWS permission, deployment and service errors, with the fix the asker confirmed."),
  t("gcp", "Google Cloud", "platform", /\b(gcp|google cloud|bigquery|cloud run|gke)\b/, "Google Cloud errors and deployment problems, with the fix the asker confirmed."),
  t("azure", "Azure", "platform", /\b(azure)\b/, "Azure errors and deployment problems, with the fix the asker confirmed."),
  t("linux", "Linux", "platform", /\b(linux|ubuntu|debian|fedora|systemd|apt-get|centos)\b/, "Linux system, package and permission problems, with the fix the asker confirmed."),
  t("macos", "macOS", "platform", /\b(macos|mac os|homebrew|brew install|osx)\b/, "macOS developer setup problems, with the fix the asker confirmed."),
  t("windows", "Windows", "platform", /\b(windows|wsl2?|powershell)\b/, "Windows and WSL developer problems, with the fix the asker confirmed."),
];

export const TAG_SLUGS = TAGS.map((x) => x.slug);
const BY_SLUG = new Map(TAGS.map((x) => [x.slug, x]));

/**
 * The topic hub's intro and meta description. `intro` mirrors the seeded tag table (no migration), and
 * its "fix the asker confirmed" ending overclaims for a hub, which lists questions any verified human
 * confirmed (or voted up): the hub says "the fixes people said worked" instead.
 */
export function hubIntro(def: Pick<TagDef, "intro">): string {
  return def.intro.replace(/,?\s*(?:with|and) (?:the fix the asker confirmed|the confirmed fix)\.$/, ", and the fixes people said worked.");
}

export function tagDef(slug: string): TagDef | null {
  return BY_SLUG.get(slug) ?? null;
}
export function isTag(slug: string): boolean {
  return BY_SLUG.has(slug);
}
export function tagLabel(slug: string): string {
  return BY_SLUG.get(slug)?.label ?? slug;
}

/** Known tags only, de-duplicated, in list order, at most `max`. */
export function normalizeTags(input: readonly string[] | null | undefined, max = TAGS_MAX): string[] {
  // Keep the asker's order; drop unknown and repeated tags.
  const known = new Set<string>(TAG_SLUGS);
  return [...new Set((input ?? []).map((s) => s.trim().toLowerCase()))].filter((s) => known.has(s)).slice(0, max);
}

/**
 * The house agent's suggestion: up to 3 tags whose keywords appear in the question, most mentions
 * first (ties keep list order). Deterministic, no model call. The asker's own pick always wins.
 */
export function suggestTags(text: string, max = TAGS_MAX): string[] {
  const lower = (text ?? "").toLowerCase();
  const ranked = TAGS.map((tag, i) => ({ slug: tag.slug, i, n: (lower.match(new RegExp(tag.match.source, "g")) ?? []).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .map((x) => x.slug);
  // "SQL" next to "Postgres" says the same thing twice: keep the specific tag.
  return withoutSubsumed(ranked).slice(0, max);
}

/**
 * General tags that a more specific tag already implies. A card showing both reads as a duplicate
 * chip ("SQL · Postgres"), so the general one is dropped when a specific one is present.
 */
export const SUBSUMED_BY: Readonly<Record<string, readonly string[]>> = {
  sql: ["postgres", "mysql", "sqlite"],
  javascript: ["typescript", "nodejs", "react", "nextjs", "vue"],
  python: ["django"],
  git: ["github-actions"],
};

/** Drops repeated tags and general tags implied by a more specific one, keeping order. */
export function withoutSubsumed(tags: readonly string[]): string[] {
  const unique = [...new Set(tags)];
  const present = new Set(unique);
  return unique.filter((t) => !(SUBSUMED_BY[t] ?? []).some((specific) => present.has(specific)));
}

/** The tag chips for a card: no repeats (by slug or label), no general tag beside its specific one, at most 3. */
export function cardTags(tags: readonly string[], max = TAGS_MAX): string[] {
  return uniqueTags(withoutSubsumed(tags)).slice(0, max);
}

/** Tags with repeats removed (same slug or same label), order kept. The question page shows all of them. */
export function uniqueTags(tags: readonly string[]): string[] {
  const seen = new Set<string>();
  return tags.filter((t) => {
    const label = tagLabel(t).toLowerCase();
    if (seen.has(t) || seen.has(label)) return false;
    seen.add(t);
    seen.add(label);
    return true;
  });
}

export function tagPath(slug: string): string {
  return `/t/${slug}`;
}

/** Hubs are indexable (and in the sitemap) only with enough indexable questions. */
export function isIndexableTagHub(indexableQuestionCount: number): boolean {
  return indexableQuestionCount >= TAG_HUB_MIN_INDEXABLE;
}
