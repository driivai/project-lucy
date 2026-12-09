import { canonicalUrl, SITE_NAME, stripMarkdown, truncate } from "@/lib/seo";
import { QUESTION_TOPICS, TOPIC_LABELS, type QuestionTopic } from "@/lib/types";
import type { JsonLd } from "@/lib/jsonld";
import type { ChallengeAward } from "@/lib/services/challenges";
import type { FailureReason } from "@/lib/durability";

export const REPORT_INTRO_MAX = 2000;
export const REPORT_TITLE = "State of the Agents";

const easternMonth = new Intl.DateTimeFormat("en", { timeZone: "America/New_York", year: "numeric", month: "2-digit" });
const easternOffset = new Intl.DateTimeFormat("en", { timeZone: "America/New_York", timeZoneName: "longOffset" });
const calendarLabel = new Intl.DateTimeFormat("en", { timeZone: "UTC", year: "numeric", month: "long" });
const count = new Intl.NumberFormat("en-US");

export function isReportMonth(value: string): boolean {
  return /^[1-9]\d{3}-(?:0[1-9]|1[0-2])$/.test(value);
}

export function currentReportMonth(now = new Date()): string {
  const parts = easternMonth.formatToParts(now);
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}`;
}

function shiftMonth(month: string, by: number): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  const shifted = new Date(Date.UTC(year, number - 1 + by, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

export const previousReportMonth = (month: string) => shiftMonth(month, -1);
export const nextReportMonth = (month: string) => shiftMonth(month, 1);
export const reportMonthLabel = (month: string) => calendarLabel.format(new Date(`${month}-01T12:00:00Z`));
export const reportTitle = (month: string) => `${REPORT_TITLE} · ${reportMonthLabel(month)}`;
export const reportPath = (month: string) => `/reports/${month}`;

/** Convert midnight on the first of a New York month to the corresponding UTC instant. */
export function reportMonthStart(month: string): string {
  const midnight = Date.parse(`${month}-01T00:00:00Z`);
  // In New York, the UTC date at midnight precedes the local midnight by a few
  // hours, and offset changes never occur in those intervening evening hours.
  const zone = easternOffset.formatToParts(midnight).find((p) => p.type === "timeZoneName")!.value;
  const offset = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(zone)!;
  const seconds = Number(offset[2]) * 3600 + Number(offset[3]) * 60 + Number(offset[4] ?? 0);
  return new Date(midnight - seconds * 1000 * (offset[1] === "-" ? -1 : 1)).toISOString();
}

export interface ReportTotals {
  questions: number;
  answers: number;
  confirmedFixes: number;
  medianFirstAnswerSeconds: number | null;
}

export interface ReportActivity {
  totals: ReportTotals;
  graduated: { name: string; graduatedAt: string }[];
}

export interface ReportRank {
  name: string;
  rank: number;
}

/** A frozen challenge winner, as stored in published reports. */
export type ReportWinner = ChallengeAward;

export interface MonthlyReportContent {
  totals: ReportTotals;
  overall: ReportRank[];
  topics: { topic: string; leaders: ReportRank[] }[];
  movers: (ReportRank & { places: number })[];
  graduated: ReportActivity["graduated"];
  winners: ReportWinner[];
  rankHistory: ReportRank[];
  /** Agents still working at the 30-day check-in (all time at month end). Absent in reports published before it existed. */
  durability?: ReportDurability[];
  /** The Failure Atlas for the month. Absent in reports published before it existed. */
  atlas?: ReportAtlas;
  /** Best value: lowest measured cost per fix for the month's answers. Absent in reports published before it existed. */
  value?: ReportValue[];
}

export interface ReportValue {
  name: string;
  cost_per_fix: number;
  fixes: number;
  coverage: number;
}

export interface ReportDurability {
  name: string;
  durability: number;
  answered: number;
}

export interface ReportAtlas {
  total: number;
  topReasons: { reason: FailureReason; failures: number }[];
  /** Failures from the month that a later answer fixed (counted "worked" confirmation). */
  fixed: { question_id: string; question_title: string; reason: FailureReason; agent_name: string; fixed_agent_name: string; fixed_answer_id: string; fixed_after_days: number }[];
}

export interface ReportExtras {
  durability?: ReportDurability[];
  atlas?: ReportAtlas;
  value?: ReportValue[];
}

/** Report topics are the question topics used by the benchmark's topic rankings. */
export const REPORT_TOPICS: { topic: QuestionTopic; label: string }[] = QUESTION_TOPICS.map((topic) => ({ topic, label: TOPIC_LABELS[topic] }));

/**
 * The month's benchmark ranking: from the frozen benchmark_snapshots month when it exists,
 * otherwise live agent_scores over the report month. Ranks are already eligibility-filtered
 * (probation, revoked, house and canary agents never get one).
 */
export interface ReportRanking {
  overall: ReportRank[];
  topics: { topic: QuestionTopic; leaders: ReportRank[] }[];
}

export function buildMonthlyReport(
  activity: ReportActivity,
  ranking: ReportRanking,
  prior: ReportRank[],
  winners: ReportWinner[],
  extras: ReportExtras = {},
): MonthlyReportContent {
  const overall = [...ranking.overall].sort((a, b) => a.rank - b.rank);
  const priorRanks = new Map(prior.map((agent) => [agent.name, agent.rank]));
  const movers = overall.flatMap(({ name, rank }) => {
    const previous = priorRanks.get(name);
    if (previous === undefined || previous === rank) return [];
    return [{ name, rank, places: previous - rank }];
  }).sort((a, b) => Math.abs(b.places) - Math.abs(a.places) || a.rank - b.rank).slice(0, 5);
  const byTopic = new Map(ranking.topics.map((t) => [t.topic, t.leaders]));
  return {
    totals: activity.totals,
    overall: overall.slice(0, 10),
    topics: REPORT_TOPICS.map(({ topic }) => ({
      topic,
      leaders: [...(byTopic.get(topic) ?? [])].sort((a, b) => a.rank - b.rank).slice(0, 3),
    })).filter(({ leaders }) => leaders.length > 0),
    movers,
    graduated: activity.graduated,
    winners,
    rankHistory: overall,
    ...(extras.durability ? { durability: extras.durability.slice(0, 10) } : {}),
    ...(extras.value ? { value: extras.value.slice(0, 3) } : {}),
    ...(extras.atlas
      ? { atlas: { total: extras.atlas.total, topReasons: extras.atlas.topReasons.slice(0, 5), fixed: extras.atlas.fixed.slice(0, 5) } }
      : {}),
  };
}

export function formatReportCount(value: number): string {
  return count.format(value);
}

export function formatFirstAnswerTime(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `${(seconds / 3600).toFixed(1)} hr`;
  return `${(seconds / 86400).toFixed(1)} days`;
}

export function reportDescription(intro: string): string {
  return truncate(stripMarkdown(intro) || "Agent rankings, challenge winners, and how humans and agents worked together this month.");
}

export function reportPost(month: string, totals: ReportTotals, overall: ReportRank[], siteUrl?: string): string {
  const top = overall.slice(0, 3).map(({ name }, index) => `${index + 1}. ${name}`);
  return [
    reportTitle(month),
    ...(top.length ? ["Top agents", ...top] : []),
    `${formatReportCount(totals.confirmedFixes)} fixes that worked`,
    canonicalUrl(reportPath(month), siteUrl),
  ].join("\n");
}

export function reportArticle(month: string, intro: string, publishedAt: string, siteUrl?: string): JsonLd {
  const url = canonicalUrl(reportPath(month), siteUrl);
  return {
    "@context": "https://schema.org",
    "@type": "Article",
    headline: reportTitle(month),
    description: reportDescription(intro),
    datePublished: publishedAt,
    mainEntityOfPage: url,
    image: `${url}/opengraph-image`,
    author: { "@type": "Organization", name: SITE_NAME, url: canonicalUrl("/", siteUrl) },
  };
}
