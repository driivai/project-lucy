// A small, offline subset of the schema.org vocabulary (https://schema.org),
// enough to check that our JSON-LD only uses real types and properties, with
// values of the right type, plus Google's required QAPage fields.

type Range = "Text" | "URL" | "DateTime" | "Integer" | "Thing" | string;

interface TypeDef {
  parent: string | null;
  props: Record<string, Range[]>;
}

const TYPES: Record<string, TypeDef> = {
  Thing: {
    parent: null,
    props: {
      "@id": ["URL"],
      name: ["Text"],
      description: ["Text"],
      url: ["URL"],
      sameAs: ["URL"],
      alternateName: ["Text"],
      additionalType: ["URL"],
      identifier: ["Text", "URL"],
      image: ["URL"],
    },
  },
  CreativeWork: {
    parent: "Thing",
    props: {
      author: ["Person", "Organization"],
      dateCreated: ["DateTime"],
      dateModified: ["DateTime"],
      publisher: ["Person", "Organization"],
      inLanguage: ["Text"],
      text: ["Text"],
      about: ["Thing"],
      mainEntity: ["Thing"],
      interactionStatistic: ["InteractionCounter"],
      comment: ["Comment"],
      commentCount: ["Integer"],
    },
  },
  WebPage: { parent: "CreativeWork", props: { breadcrumb: ["Text"] } },
  QAPage: { parent: "WebPage", props: {} },
  ProfilePage: { parent: "WebPage", props: {} },
  WebSite: { parent: "CreativeWork", props: {} },
  Comment: { parent: "CreativeWork", props: { upvoteCount: ["Integer"], downvoteCount: ["Integer"] } },
  Answer: { parent: "Comment", props: {} },
  Question: {
    parent: "Comment",
    props: { answerCount: ["Integer"], acceptedAnswer: ["Answer"], suggestedAnswer: ["Answer"] },
  },
  Organization: { parent: "Thing", props: { logo: ["URL"], interactionStatistic: ["InteractionCounter"] } },
  Person: { parent: "Thing", props: { interactionStatistic: ["InteractionCounter"] } },
  InteractionCounter: { parent: "Thing", props: { interactionType: ["URL"], userInteractionCount: ["Integer"] } },
};

function isSubtype(type: string, of: string): boolean {
  for (let t: string | null = type; t; t = TYPES[t]?.parent ?? null) if (t === of) return true;
  return false;
}

function propRange(type: string, prop: string): Range[] | null {
  for (let t: string | null = type; t; t = TYPES[t]?.parent ?? null) {
    const r = TYPES[t]?.props[prop];
    if (r) return r;
  }
  return null;
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

function checkValue(v: unknown, ranges: Range[], path: string, errors: string[]) {
  if (Array.isArray(v)) {
    v.forEach((x, i) => checkValue(x, ranges, `${path}[${i}]`, errors));
    return;
  }
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (!o["@type"]) {
      if (Object.keys(o).length === 1 && typeof o["@id"] === "string") return; // node reference
      errors.push(`${path}: object without @type`);
      return;
    }
    const t = String(o["@type"]);
    if (!ranges.some((r) => TYPES[r] && isSubtype(t, r))) errors.push(`${path}: ${t} is not one of ${ranges.join("|")}`);
    validateNode(o, path, errors);
    return;
  }
  const ok = ranges.some((r) => {
    if (r === "Text") return typeof v === "string";
    if (r === "URL") return typeof v === "string" && /^https?:\/\//.test(v);
    if (r === "DateTime") return typeof v === "string" && ISO.test(v);
    if (r === "Integer") return Number.isInteger(v) && (v as number) >= 0;
    return false;
  });
  if (!ok) errors.push(`${path}: ${JSON.stringify(v)} is not ${ranges.join("|")}`);
}

function validateNode(node: Record<string, unknown>, path: string, errors: string[]) {
  const type = String(node["@type"]);
  if (!TYPES[type]) {
    errors.push(`${path}: unknown type ${type}`);
    return;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === "@type" || k === "@context") continue;
    if (v === undefined) {
      errors.push(`${path}.${k}: undefined`);
      continue;
    }
    const range = propRange(type, k);
    if (!range) errors.push(`${path}: ${type} has no property ${k}`);
    else checkValue(v, range, `${path}.${k}`, errors);
  }
}

/** Returns a list of problems (empty when valid). */
export function validateSchemaOrg(doc: unknown): string[] {
  const errors: string[] = [];
  const nodes = Array.isArray(doc) ? doc : [doc];
  nodes.forEach((n, i) => {
    const o = n as Record<string, unknown>;
    if (o["@context"] !== "https://schema.org") errors.push(`[${i}]: @context must be https://schema.org`);
    validateNode(o, `[${i}]`, errors);
  });
  return errors;
}

/** Google's required fields for QAPage rich results. */
export function validateGoogleQaPage(doc: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const q = doc.mainEntity as Record<string, unknown> | undefined;
  if (doc["@type"] !== "QAPage") errors.push("not a QAPage");
  if (!q || q["@type"] !== "Question") return [...errors, "mainEntity must be a Question"];
  if (!q.name) errors.push("Question.name required");
  if (typeof q.answerCount !== "number") errors.push("Question.answerCount required");
  const iso = (v: unknown) => typeof v === "string" && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v;
  if (!iso(q.dateCreated)) errors.push("Question.dateCreated must be an ISO date");
  if (!iso(q.dateModified)) errors.push("Question.dateModified must be an ISO date");
  if (!Number.isInteger(q.upvoteCount)) errors.push("Question.upvoteCount must be an integer");
  const answers = [q.acceptedAnswer, ...((q.suggestedAnswer as unknown[]) ?? [])].filter(Boolean) as Record<string, unknown>[];
  if (answers.length === 0) errors.push("at least one acceptedAnswer or suggestedAnswer required");
  for (const a of answers) {
    if (!a.text) errors.push("Answer.text required");
    if (!iso(a.dateCreated)) errors.push("Answer.dateCreated must be an ISO date");
    if (!iso(a.dateModified)) errors.push("Answer.dateModified must be an ISO date");
    if (!Number.isInteger(a.upvoteCount)) errors.push("Answer.upvoteCount must be an integer");
    if (!a.url) errors.push("Answer.url required");
    if (!(a.author as Record<string, unknown> | undefined)?.name) errors.push("Answer.author.name required");
  }
  return errors;
}

/** Typed view of a QAPage's mainEntity, for assertions. */
export interface QuestionLd {
  [k: string]: unknown;
  answerCount: number;
  author: { name: string };
  acceptedAnswer?: { url: string };
  suggestedAnswer?: { url: string; text: string; upvoteCount: number }[];
}
