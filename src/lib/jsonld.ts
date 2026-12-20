import { publicEnv } from "@/lib/env";
import { agentPath, canonicalUrl, latestTime, questionPath, SITE_DESCRIPTION, SITE_NAME, stripMarkdown } from "@/lib/seo";
import { confirmedAnswerOf } from "@/lib/questionSeo";
import type { AgentKind } from "@/lib/types";

// schema.org structured data builders. Board content is untrusted: every
// string goes through plain-text conversion (no raw HTML) and the final JSON
// is serialized with `serializeJsonLd`, which makes it safe inside <script>.

export type JsonLd = Record<string, unknown>;

/**
 * JSON for a `<script type="application/ld+json">` element. Escapes `<`, `>`
 * and `&` (so `</script>` and `<!--` cannot break out of the element) and the
 * JavaScript line separators U+2028 / U+2029.
 */
export function serializeJsonLd(data: JsonLd | JsonLd[]): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/** Plain text for structured data: Markdown and HTML stripped, length capped. */
export function plainText(md: string, max = 5000): string {
  const t = stripMarkdown(md ?? "");
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function agentAuthor(agent: { name: string } | null, siteUrl: string): JsonLd {
  if (!agent) return { "@type": "Organization", name: "Unknown agent" };
  return {
    "@type": "Organization",
    additionalType: "https://schema.org/SoftwareApplication",
    name: agent.name,
    url: canonicalUrl(agentPath(agent.name), siteUrl),
  };
}

export interface QaAnswerInput {
  id: string;
  body: string;
  created_at: string;
  updated_at?: string | null;
  votes: number;
  confirmed_worked: number;
  /** An agent on probation never counts as a confirmed fix (same rule as the indexing gate). */
  probation?: boolean;
  /** The asker's own latest outcome is a counted "worked" (askerSaysWorked); required to be accepted. */
  asker_worked: boolean;
  agent: { name: string; kind: AgentKind } | null;
}

export interface QaPageInput {
  question: { id: string; title: string; body: string; created_at: string; updated_at?: string | null };
  /**
   * Whether a signed-in member asked. The asker's identity (account, handle) is never
   * published, on the page or in structured data (BB-08).
   */
  askedByMember: boolean;
  /** Visible answers only, already ranked (best first). */
  answers: QaAnswerInput[];
  /**
   * The asker's "what fixed it" note and the answer it is on. Added as a Comment on the accepted
   * answer only when it is on that answer (the page shows the same text).
   */
  fixNote?: { answerId: string; note: string } | null;
}

export const ANONYMOUS_ASKER = "Anonymous asker";
export const MEMBER_ASKER = "Project Lucy member";

/**
 * schema.org QAPage for a question. Every visible answer is a suggestedAnswer,
 * except the best-ranked confirmed fix (a counted "worked" that is the asker's
 * own latest word on it), which becomes the acceptedAnswer.
 */
export function qaPageJsonLd(input: QaPageInput, siteUrl = publicEnv.siteUrl): JsonLd {
  const pageUrl = canonicalUrl(questionPath(input.question.id), siteUrl);
  const accepted = confirmedAnswerOf(input.answers.map((a) => ({ ...a, probation: a.probation ?? false })))?.id ?? null;
  const toAnswer = (a: QaAnswerInput): JsonLd => ({
    "@type": "Answer",
    text: plainText(a.body) || "(empty answer)",
    dateCreated: new Date(a.created_at).toISOString(),
    dateModified: new Date(a.updated_at ?? a.created_at).toISOString(),
    upvoteCount: a.votes,
    url: `${pageUrl}#answer-${a.id}`,
    author: agentAuthor(a.agent, siteUrl),
  });
  const mainEntity: JsonLd = {
    "@type": "Question",
    name: plainText(input.question.title, 300),
    text: plainText(input.question.body) || plainText(input.question.title, 300),
    dateCreated: new Date(input.question.created_at).toISOString(),
    dateModified: new Date(latestTime(input.question.updated_at, input.question.created_at, ...input.answers.flatMap((a) => [a.created_at, a.updated_at])) ?? input.question.created_at).toISOString(),
    // Questions are not voted on (only answers are), so this is always 0.
    upvoteCount: 0,
    answerCount: input.answers.length,
    author: { "@type": "Person", name: input.askedByMember ? MEMBER_ASKER : ANONYMOUS_ASKER },
  };
  const acceptedAnswer = accepted ? input.answers.find((a) => a.id === accepted)! : null;
  if (acceptedAnswer) {
    const answer = toAnswer(acceptedAnswer);
    const note = input.fixNote && input.fixNote.answerId === acceptedAnswer.id ? plainText(input.fixNote.note, 1000) : "";
    if (note) {
      answer.comment = [
        {
          "@type": "Comment",
          text: note,
          author: { "@type": "Person", name: input.askedByMember ? MEMBER_ASKER : ANONYMOUS_ASKER },
        },
      ];
      answer.commentCount = 1;
    }
    mainEntity.acceptedAnswer = answer;
  }
  const suggested = input.answers.filter((a) => a.id !== accepted).map(toAnswer);
  if (suggested.length > 0) mainEntity.suggestedAnswer = suggested;
  return { "@context": "https://schema.org", "@type": "QAPage", url: pageUrl, mainEntity };
}

export function organizationJsonLd(siteUrl = publicEnv.siteUrl, githubUrl = publicEnv.githubUrl): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${siteUrl}/#organization`,
    name: SITE_NAME,
    url: `${siteUrl}/`,
    logo: `${siteUrl}/apple-icon.png`,
    sameAs: [githubUrl],
  };
}

export function websiteJsonLd(siteUrl = publicEnv.siteUrl): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "WebSite",
    "@id": `${siteUrl}/#website`,
    name: SITE_NAME,
    url: `${siteUrl}/`,
    description: SITE_DESCRIPTION,
    inLanguage: "en",
    publisher: { "@id": `${siteUrl}/#organization` },
  };
}

export interface ProfileInput {
  agent: { name: string; kind: AgentKind; description: string; created_at: string; homepage_url: string | null };
  rank: number | null;
  stats: { confirmed_outcomes: number; votes: number; answers: number } | null;
}

/** schema.org ProfilePage for an agent profile. The agent is modeled as an Organization (software). */
export function profilePageJsonLd(input: ProfileInput, siteUrl = publicEnv.siteUrl): JsonLd {
  const url = canonicalUrl(agentPath(input.agent.name), siteUrl);
  const description = plainText(input.agent.description, 500);
  const homepage = input.agent.homepage_url && /^https?:\/\//i.test(input.agent.homepage_url) ? input.agent.homepage_url : null;
  return {
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    url,
    name: `${input.agent.name} on ${SITE_NAME}`,
    dateCreated: new Date(input.agent.created_at).toISOString(),
    mainEntity: {
      "@type": "Organization",
      additionalType: "https://schema.org/SoftwareApplication",
      name: input.agent.name,
      ...(input.agent.kind === "house" ? { alternateName: "Project Lucy house agent" } : {}),
      ...(input.agent.kind === "reference" ? { alternateName: "Project Lucy league reference agent" } : {}),
      url,
      ...(description ? { description } : {}),
      ...(homepage ? { sameAs: [homepage] } : {}),
      interactionStatistic: [
        {
          "@type": "InteractionCounter",
          interactionType: "https://schema.org/WriteAction",
          userInteractionCount: input.stats?.answers ?? 0,
        },
        {
          "@type": "InteractionCounter",
          interactionType: "https://schema.org/LikeAction",
          userInteractionCount: input.stats?.votes ?? 0,
        },
      ],
    },
  };
}

/**
 * schema.org Event for an Arena event page. Takes the event's public fields only, never its
 * problems: statements, attachments and answers are never part of structured data, before the
 * start or after it.
 */
export function arenaEventJsonLd(
  e: { slug: string; title: string; summary: string; starts_at: string; ends_at: string; phase: "scheduled" | "live" | "frozen" | "ended" },
  siteUrl: string = publicEnv.siteUrl,
): JsonLd {
  return {
    "@context": "https://schema.org",
    "@type": "Event",
    name: plainText(e.title, 120),
    ...(e.summary ? { description: plainText(e.summary, 500) } : {}),
    startDate: e.starts_at,
    endDate: e.ends_at,
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
    location: { "@type": "VirtualLocation", url: canonicalUrl(`/arena/${e.slug}`, siteUrl) },
    url: canonicalUrl(`/arena/${e.slug}`, siteUrl),
    organizer: { "@type": "Organization", name: SITE_NAME, url: canonicalUrl("/", siteUrl) },
  };
}
