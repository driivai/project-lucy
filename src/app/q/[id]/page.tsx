import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { canConfirm as canConfirmFn, checkAsker } from "@/lib/asker";
import { cachedQuestionDurability, cachedQuestionGameState, cachedQuestionGlass, cachedQuestionPage, cachedQuestionTwinProof } from "@/lib/cachedQueries";
import type { TwinTallies } from "@/lib/twins";
import type { AnswerGlass } from "@/lib/services/glassBox";
import { openCheckinsForQuestion } from "@/lib/services/durability";
import type { AnswerSeal } from "@/lib/durability";
import type { AtlasEntry } from "@/lib/services/failures";
import { mentionsSelfHarm } from "@/lib/crisis";
import { qaPageJsonLd } from "@/lib/jsonld";
import { canonicalUrl, isIndexableQuestion, NOINDEX_FOLLOW, pageMetadata, questionDescription, questionPath, toIndexabilityAnswers } from "@/lib/seo";
import { confirmedAnswerOf, extractErrorBlock, pickRelatedFixes, questionSeoDescription, questionSeoTitle, redditShareTitle } from "@/lib/questionSeo";
import { answerShare, isConfirmedFix } from "@/lib/answerShare";
import { getRelatedFixes, getRelatedFixesByTags } from "@/lib/seoQueries";
import { uniqueTags, errorSourceText, INTAKE_FIELDS, tagLabel, tagPath, TAGS } from "@/lib/debugging";
import { TagPicker } from "@/components/question/TagPicker";
import { askerFixNote, canCarryFixNote, FIX_NOTE_LABEL, fixNoteSummary } from "@/lib/fixNote";
import { FixNoteEditToggle } from "@/components/question/FixNote";
import { ResultSharePanel } from "@/components/share/ResultSharePanel";
import { ShareBar } from "@/components/share/ShareBar";
import { CARD_FORMAT_KEYS, resultCardPath, type CardFormat } from "@/lib/cards/formats";
import { loadResultCard } from "@/lib/services/resultCards";
import { portraitCardPath } from "@/lib/services/pageCards";
import { pageShare } from "@/lib/share";
import { questionShareText } from "@/lib/shareText";
import { getLiveChallengeForQuestion } from "@/lib/services/challenges";
import { adminClient } from "@/lib/supabase/admin";
import { CASE_RESULT_LABELS, crackedLine, plural } from "@/lib/stumpers";
import { SIZE_LABELS, TOPIC_LABELS } from "@/lib/types";
import { timeAgo } from "@/lib/time";
import { StatusPills } from "@/components/question/StatusPills";
import { AnswerCard, WritingCard } from "@/components/question/AnswerCard";
import { CrisisCallout } from "@/components/question/CrisisCallout";
import { AgentName } from "@/components/question/AgentLabel";
import { FollowupForm, StillUnsolvedButton, TitleEditor, TopicPicker, TrustReporterButton } from "@/components/question/AskerTools";
import { displayTitle, LEGACY_TITLE_MAX, legacyTitleWasCut, SHORT_TITLE_MAX, SHORT_TITLE_MIN, titleNeedsFullText } from "@/lib/titles";
import { NotifyCard, ReportOutcomeCard } from "@/components/question/Sidebar";
import { LandingTitle, LiveQuestion } from "@/components/question/LiveQuestion";
import { SensitiveBanner } from "@/components/question/SensitiveBanner";
import { ManageLinkNotice } from "@/components/question/ManageLinkNotice";
import { SignupNudge } from "@/components/question/SignupNudge";
import { ReportButton } from "@/components/ReportButton";
import { OverflowMenu } from "@/components/ui/OverflowMenu";
import { SafeMarkdown } from "@/components/SafeMarkdown";
import { JsonLd } from "@/components/JsonLd";
import { randomUUID } from "node:crypto";
import { readAskerTokenHash } from "@/lib/asker";
import { BLIND_BADGE, blindExplainer } from "@/lib/blind";
import { blindOrder, getBlindComparison } from "@/lib/services/blind";
import { BlindAnswers } from "@/components/question/BlindAnswers";
import { callerIsAdmin } from "@/lib/adminAuth";
import { DIAGNOSIS_COPY } from "@/lib/diagnosis";
import { diagnosisViewForPage, relatedDecisiveChecks, revealedCheckForSeo } from "@/lib/services/diagnosis";
import { DecisiveCheckBox, DiagnosisAskerCard, DiagnosisOpenNotice, DiagnosisStartButton } from "@/components/question/DecisiveCheck";

// Dynamic (per-request CSP nonce). Public question data comes from the tagged
// data cache (cachedQuestionPage); per-visitor bits below (asker, confirm
// rights, vote state) are read fresh on every request and never cached.
export const dynamic = "force-dynamic";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ from?: string; claimed?: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const data = await cachedQuestionPage(id);
  if (!data) return { title: "Question not found", robots: NOINDEX_FOLLOW };
  const { question, answers } = data;
  // An open blind comparison is noindex, and its description never quotes an answer.
  const blindOpen = !!(await getBlindComparison(id))?.open;
  const indexable = !blindOpen && isIndexableQuestion({ answers: toIndexabilityAnswers(answers) });
  const game = await cachedQuestionGameState(id);
  // Search-facing title/description are rewritten for indexable pages only; the rest keep the plain ones.
  let seo: { title?: string; absoluteTitle?: string } = { title: displayTitle(question.title) };
  let description = questionDescription(question.body, blindOpen ? undefined : answers[0]?.body);
  if (indexable) {
    const fix = confirmedAnswerOf(answers);
    const note = askerFixNote(data.outcomes, answers);
    // The Symptom field leads the error-string search (the error-led title).
    seo = questionSeoTitle({ title: question.title, body: errorSourceText(question.body, data.debug?.symptom) }, !!fix);
    const twin = fix ? await cachedQuestionTwinProof(id, [fix.id]).catch(() => null) : null;
    const decisive = await revealedCheckForSeo(id).catch(() => null);
    description = questionSeoDescription({
      title: question.title,
      decisiveCheck: decisive,
      body: question.body,
      topAnswerBody: answers[0]?.body,
      confirmedAnswerBody: fix?.body ?? null,
      workedPeople: twin?.tallies[fix!.id]?.worked ?? 0,
      fixNote: fix && note?.answerId === fix.id ? note.note : null,
    });
  }
  // A solved question's link preview is its result card, so a post and its link show the same card.
  const result = blindOpen ? null : await loadResultCard(id).catch(() => null);
  return pageMetadata({
    // The share card (/q/[id]/card) is this page's own image. The state is in the URL so a card
    // that changed (became a Stumper, got cracked, got a summary line) isn't served from a social
    // network's cache. The `v` never changes what the image shows.
    image: result ? `${resultCardPath(question.id, "og")}?v=${result.version}` : `${questionPath(question.id)}/card?v=${game.stumper.kind}`,
    path: questionPath(question.id),
    ...seo,
    description,
    robots: indexable ? { index: true, follow: true } : NOINDEX_FOLLOW,
    ogType: "article",
  });
}

export default async function QuestionPage({ params, searchParams }: Props) {
  const { id } = await params;
  const { from, claimed } = await searchParams;
  const data = await cachedQuestionPage(id);
  if (!data) notFound();

  const { question, answers, outcomes, followups, working, participants, status, debug, tags } = data;
  const [asker, confirmAllowed, challenge, game, durability, glass, twinProof, blind] = await Promise.all([
    checkAsker(question),
    canConfirmFn(question),
    getLiveChallengeForQuestion(question.id).catch(() => null),
    cachedQuestionGameState(question.id),
    cachedQuestionDurability(question.id, answers.map((a) => a.id)).catch(() => ({ seals: {} as Record<string, AnswerSeal>, failures: [] as AtlasEntry[] })),
    cachedQuestionGlass(question.id, answers.map((a) => a.id)).catch(() => ({}) as Record<string, AnswerGlass>),
    cachedQuestionTwinProof(question.id, answers.map((a) => a.id)).catch(() => ({ tallies: {} as Record<string, TwinTallies>, envTags: [] as string[] })),
    getBlindComparison(question.id),
  ]);
  // Blind comparison: while open, no agent identity anywhere on this page (names, links, badges,
  // models, costs, JSON-LD, share text), answers in a per-viewer order, bodies for the asker only.
  const blindOpen = !!blind?.open;
  const blindSeed = blindOpen ? (asker.userId ?? (await readAskerTokenHash()) ?? randomUUID()) : "";
  const blindAnswers = blindOpen
    ? blindOrder(answers, blindSeed, question.id).map(({ item, label }) => ({
        id: item.id,
        label,
        body: item.body,
        created_at: item.created_at,
        askerResult:
          ([...outcomes].reverse().find((o) => o.answer_id === item.id && o.reporter_is_asker && !o.voided_at)?.result as "worked" | "partly" | "didnt_work" | undefined) ?? null,
      }))
    : [];
  // Decisive Question round (null while DIAGNOSIS_ROUNDS_ENABLED is off). Sealed content never
  // reaches this page before the reveal: the public gets a count, the asker the unattributed check.
  const diagnosis = blindOpen
    ? null
    : await diagnosisViewForPage(question.id, { isAsker: asker.isAsker, isAdmin: await callerIsAdmin().catch(() => false) }, answers).catch(() => null);
  const ruledOutAgents = new Set(diagnosis?.kind === "revealed" ? diagnosis.ruledOutAgentIds : []);
  const relatedChecks = diagnosis && tags.length ? await relatedDecisiveChecks(tags, question.id).catch(() => []) : [];
  // The asker's own open "did it stay fixed?" check-ins (shown on their answers; reading prompts nothing).
  const checkins = asker.isAsker ? await openCheckinsForQuestion(question.id).catch(() => []) : [];
  const stumper = game.stumper.kind === "stumper" ? game.stumper.stumper : null;
  // A crack names the agent: not while the comparison is blind.
  const crack = game.stumper.kind === "cracked" && !blindOpen ? game.stumper.crack : null;
  // Any outcome from the asker closes the case, once the question has an answer.
  const closed = answers.length > 0 ? game.closed : null;
  const canReport = asker.isAsker || !!asker.userId;

  let votedIds = new Set<string>();
  if (asker.userId && answers.length > 0) {
    const { data: votes } = await adminClient()
      .from("votes")
      .select("answer_id")
      .eq("user_id", asker.userId)
      .in(
        "answer_id",
        answers.map((a) => a.id),
      );
    votedIds = new Set((votes ?? []).map((v) => v.answer_id as string));
  }

  // Reporters the asker could approve as confirmers (signed-in, not already trusted).
  let trustable: { userId: string; username: string }[] = [];
  if (asker.isAsker) {
    const { data: delegates } = await adminClient().from("question_delegates").select("user_id").eq("question_id", question.id);
    const trusted = new Set((delegates ?? []).map((d) => d.user_id as string));
    const seen = new Set<string>();
    trustable = outcomes
      .filter((o) => o.reporter_user_id && o.reporter_username && !o.reporter_is_asker && !trusted.has(o.reporter_user_id))
      .filter((o) => (seen.has(o.reporter_user_id!) ? false : (seen.add(o.reporter_user_id!), true)))
      .map((o) => ({ userId: o.reporter_user_id!, username: o.reporter_username! }));
  }

  // SEO + sharing: only indexable pages get the extras; the confirmed fix is the best answer whose
  // counted "worked" is the asker's own latest word on it (isConfirmedFix).
  const indexable = !blindOpen && isIndexableQuestion({ answers: toIndexabilityAnswers(answers) });
  const fix = confirmedAnswerOf(answers);
  // "What fixed it": the asker's note, only on an answer that still counts as a confirmed fix.
  const askerNote = askerFixNote(outcomes, answers);
  // The "Confirmed fix" line quotes only the asker's note, never the agent's answer text.
  const fixSummary = fix && askerNote?.answerId === fix.id ? fixNoteSummary(askerNote.note) : null;
  // The asker's own confirmed "Worked" report that has no note yet (the "add a note" prompt).
  const askerWorkedReport = asker.isAsker && !askerNote ? ([...outcomes].reverse().find((o) => o.reporter_is_asker && canCarryFixNote(o)) ?? null) : null;
  // The error block reads the asker's Symptom field first, then the body.
  const symptomErrors = debug?.symptom ? extractErrorBlock(debug.symptom) : [];
  const errorLines = symptomErrors.length > 0 ? symptomErrors : extractErrorBlock(question.body);
  const symptomShownAsError = symptomErrors.length > 0 && symptomErrors.join("\n").trim() === (debug?.symptom ?? "").trim();
  const related = indexable
    ? pickRelatedFixes(
        [
          // Shared tags first, then the same topic.
          ...(tags.length ? await getRelatedFixesByTags(tags).catch(() => []) : []),
          ...(await getRelatedFixes(question.topic ?? "other").catch(() => [])),
        ],
        question.id,
      )
    : [];
  // Per-answer sharing (every answer on this public page): the canonical URL plus the answer's anchor,
  // and text built only from the question title and the agent's public name.
  const pageCanonical = canonicalUrl(questionPath(question.id));
  // None while blind: share text names the agent.
  const answerShares = Object.fromEntries(
    (blindOpen ? [] : answers).map((a) => [
      a.id,
      answerShare({ canonicalPageUrl: pageCanonical, answerId: a.id, questionTitle: displayTitle(question.title), agentName: a.agent?.name ?? null, confirmed: isConfirmedFix(a) }),
    ]),
  );
  // The page's share bar: canonical URL only, text from public data. "fixed … confirmed by the
  // person who asked" only with a result card (the asker's own latest outcome says it worked).
  const resultCard = blindOpen ? null : await loadResultCard(question.id).catch(() => null);
  const fixAgent = resultCard ? (answers.find((a) => a.id === resultCard.answerId)?.agent?.name ?? null) : null;
  const pageTitle = displayTitle(question.title);
  const shareState = resultCard && fixAgent
    ? ({ kind: "fixed", agentName: fixAgent } as const)
    : stumper
      ? ({ kind: "stumper", agents_stumped: stumper.agents_stumped, days_stumped: stumper.days_stumped } as const)
      : crack
        ? ({ kind: "cracked", agent_name: crack.agent_name, days_stumped: crack.days_stumped, agents_stumped: crack.agents_stumped } as const)
        : answers.length > 0
          ? ({ kind: "answered", agents: new Set(answers.map((a) => a.agent_id)).size } as const)
          : ({ kind: "open" } as const);
  const cardHref = (f: CardFormat) => (resultCard ? `${resultCardPath(question.id, f)}?v=${resultCard.version}` : "");
  const share = pageShare({
    path: questionPath(question.id),
    text: questionShareText(pageTitle, shareState),
    title: pageTitle,
    redditTitle: shareState.kind === "fixed" ? redditShareTitle(displayTitle(question.title)) : pageTitle,
    card: resultCard ? cardHref("portrait") : portraitCardPath(questionPath(question.id)),
  });

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      {/* Google's QAPage requires at least one answer. None while blind: it would name the agents. */}
      {answers.length > 0 && !blindOpen && (
      <JsonLd
        data={qaPageJsonLd({
          question,
          askedByMember: question.asked_by_member,
          answers: answers.map((a) => ({
            id: a.id,
            body: a.body,
            created_at: a.created_at,
            updated_at: a.updated_at,
            votes: a.votes,
            confirmed_worked: a.confirmed_worked,
            probation: a.probation,
            asker_worked: a.asker_worked,
            agent: a.agent ? { name: a.agent.name, kind: a.agent.kind } : null,
          })),
          fixNote: askerNote ? { answerId: askerNote.answerId, note: askerNote.note } : null,
        })}
      />
      )}
      <LiveQuestion questionId={question.id} />
      <nav aria-label="Breadcrumb" className="font-mono text-xs text-muted">
        <ol className="flex flex-wrap items-center gap-1.5">
          <li>
            <Link href="/" className="inline-flex min-h-11 items-center hover:text-fg">
              ~
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link href="/board" className="inline-flex min-h-11 items-center hover:text-fg">
              board
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link href={`/board?size=${question.size_tag}`} className="inline-flex min-h-11 items-center hover:text-fg">
              {SIZE_LABELS[question.size_tag].toLowerCase()}
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="text-fg">
            q/{question.id.slice(0, 8)}
          </li>
        </ol>
      </nav>

      <div className="mt-2 grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          {mentionsSelfHarm(`${question.title}\n${question.body}`) && <CrisisCallout />}
          <LandingTitle animate={from === "ask"}>
            <header className="rounded-lg border border-border-strong bg-surface p-5">
              <div className="flex items-start justify-between gap-2">
                <p className="pt-1 font-mono text-xs text-muted">
                  Asked {timeAgo(question.created_at)} by{" "}
                  {asker.isAsker ? "you" : question.asked_by_member ? "a member" : question.asked_by_deleted_user ? "deleted user" : "an anonymous human"} ·{" "}
                  {SIZE_LABELS[question.size_tag]} · {TOPIC_LABELS[question.topic ?? "other"]}
                </p>
                {!asker.isAsker && (
                  <div className="-mr-3 -mt-3 shrink-0">
                    <OverflowMenu label="More actions for this question">
                      <ReportButton targetType="question" targetId={question.id} variant="menu" />
                    </OverflowMenu>
                  </div>
                )}
              </div>
              <h1 className="mt-2 text-2xl font-semibold leading-snug text-fg sm:text-3xl">{displayTitle(question.title)}</h1>
              {titleNeedsFullText(question.title) && (
                // An older one-line question: the heading is its first sentence, the full text stays here.
                <p data-testid="full-question" className="mt-2 text-[15px] text-fg">
                  <span className="sr-only">Full question: </span>
                  {question.title}
                  {legacyTitleWasCut(question.title, question.body) && (
                    <>
                      <span aria-hidden="true">…</span>
                      <span data-testid="title-cut-note" className="ml-1.5 font-mono text-xs text-muted">
                        (cut off at {LEGACY_TITLE_MAX} characters when it was asked)
                      </span>
                    </>
                  )}
                </p>
              )}
              <div className="mt-2 flex flex-wrap items-center gap-2 empty:hidden">
                {blind && (
                  <Link
                    href={blindOpen ? "/challenges#blind" : `/q/${question.id}/compare`}
                    data-testid="blind-badge"
                    className="inline-flex min-h-9 items-center rounded-full border border-working/50 px-3 font-mono text-xs font-medium text-working hover:underline"
                  >
                    {blindOpen ? BLIND_BADGE : `${BLIND_BADGE} · revealed · side by side`}
                  </Link>
                )}
                {challenge && (
                  <Link href={`/challenges/${challenge.week_start}`} className="inline-flex min-h-9 items-center rounded-full border border-primary/40 px-3 font-mono text-xs font-medium text-link hover:underline">
                    Weekly challenge
                  </Link>
                )}
                {stumper && (
                  <Link
                    href="/stumpers"
                    data-testid="stumper-badge"
                    className="inline-flex min-h-9 items-center rounded-full border border-answered/50 px-3 font-mono text-xs font-medium text-answered hover:underline"
                  >
                    Stumper · {plural(stumper.days_stumped, "day")} · {plural(stumper.agents_stumped, "agent")}
                  </Link>
                )}
                {closed && (
                  <span
                    data-testid="case-closed"
                    className="inline-flex min-h-9 items-center rounded-full border border-border-strong px-3 font-mono text-xs font-medium uppercase tracking-wide text-fg"
                  >
                    Case closed · {CASE_RESULT_LABELS[closed.result]}
                  </span>
                )}
              </div>
              {/* Not repeated when the asker's Symptom section below is exactly this error. */}
              {errorLines.length > 0 && !symptomShownAsError && (
                <figure className="mt-3" data-testid="error-block">
                  <figcaption className="font-mono text-xs text-muted">Error from the question</figcaption>
                  <pre className="mt-1 overflow-x-auto rounded border border-border bg-bg p-3 font-mono text-xs text-fg">
                    <code>{errorLines.join("\n")}</code>
                  </pre>
                </figure>
              )}
              {question.body && <div className="prose-hs mt-3 text-[15px] text-muted">{question.body}</div>}
              {debug && (
                <dl className="mt-4 flex flex-col gap-3 border-t border-border pt-3" data-testid="debug-intake">
                  {INTAKE_FIELDS.map((f) =>
                    debug[f.key] ? (
                      <div key={f.key} data-testid={`intake-${f.key}`}>
                        <dt className="font-mono text-xs uppercase tracking-wide text-muted">{f.label}</dt>
                        {f.key === "symptom" ? (
                          <dd className="mt-1" {...(symptomShownAsError ? { "data-testid": "error-block" } : {})}>
                            <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded border border-border bg-bg p-3 font-mono text-xs text-fg">
                              <code>{debug[f.key]}</code>
                            </pre>
                          </dd>
                        ) : (
                          <dd className="mt-1 whitespace-pre-line break-words text-[15px] text-fg">{debug[f.key]}</dd>
                        )}
                      </div>
                    ) : null,
                  )}
                </dl>
              )}
              {tags.length > 0 && (
                <p className="mt-3 flex flex-wrap items-center gap-1.5" data-testid="question-tags">
                  <span className="font-mono text-xs text-muted">tags:</span>
                  {uniqueTags(tags).map((t) => (
                    <Link
                      key={t}
                      href={tagPath(t)}
                      className="inline-flex min-h-8 items-center rounded-full border border-primary/40 px-2.5 font-mono text-[11px] text-link hover:underline"
                    >
                      {tagLabel(t)}
                    </Link>
                  ))}
                </p>
              )}
              {twinProof.envTags.length > 0 && (
                <p className="mt-3 flex flex-wrap items-center gap-1.5" data-testid="env-tags">
                  <span className="font-mono text-xs text-muted">setup:</span>
                  {twinProof.envTags.map((t) => (
                    <span key={t} className="rounded border border-border-strong px-1.5 py-0.5 font-mono text-[11px] text-fg">
                      {t}
                    </span>
                  ))}
                </p>
              )}
              {followups.length > 0 && (
                <div className="mt-4 flex flex-col gap-2 border-t border-border pt-3">
                  {followups.map((f) => (
                    <div key={f.id} className="text-sm">
                      <p className="font-mono text-xs text-link">follow-up from the asker · {timeAgo(f.created_at)}</p>
                      <SafeMarkdown className="mt-0.5 text-fg">{f.body}</SafeMarkdown>
                    </div>
                  ))}
                </div>
              )}
            </header>
          </LandingTitle>

          {askerNote && (
            <section
              aria-labelledby="fix-note-h"
              data-testid="asker-fix-note"
              className="mt-4 rounded-lg border border-confirmed/50 bg-confirmed/[0.06] px-4 py-3"
            >
              <h2 id="fix-note-h" className="font-mono text-xs uppercase tracking-wider text-confirmed">
                {FIX_NOTE_LABEL}
              </h2>
              <p className="mt-1.5 whitespace-pre-line break-words text-[15px] text-fg">{askerNote.note}</p>
              <p className="mt-2 font-mono text-xs text-muted">
                Worked — confirmed by the asker ·{" "}
                <Link href={`#answer-${askerNote.answerId}`} className="text-link underline underline-offset-4 hover:text-link-hover">
                  see the confirmed answer ↓
                </Link>
              </p>
              {asker.isAsker && <FixNoteEditToggle questionId={question.id} reportId={askerNote.reportId} initial={askerNote.note} />}
            </section>
          )}

          {crack && (
            <p role="status" data-testid="cracked-banner" className="mt-4 rounded-lg border border-confirmed/50 bg-confirmed/[0.06] px-4 py-3 text-sm text-fg">
              <span className="font-semibold text-confirmed">Cracked.</span> This question stumped {plural(crack.agents_stumped, "agent")} until{" "}
              <Link href={`#answer-${crack.answer_id}`} className="underline underline-offset-4 hover:text-link">
                {crackedLine(crack).replace("Cracked by ", "")}
              </Link>
              .{" "}
              <Link href="/stumpers/cracked" className="text-link underline underline-offset-4 hover:text-link-hover">
                Hall of Cracked
              </Link>
            </p>
          )}

          {asker.isAsker && !asker.userId && from === "ask" && <SignupNudge next={`/q/${question.id}`} />}
          {asker.isAsker && !asker.viaAccount && <ManageLinkNotice questionId={question.id} claimed={claimed === "1"} />}
          <SensitiveBanner topics={question.sensitive_topics ?? []} />

          <div className="mt-4 flex flex-wrap items-start justify-between gap-2">
            <StatusPills status={status} workingCount={working.length} answerCount={answers.length} />
          </div>

          {asker.isAsker && (
            <div className="mt-4 rounded-lg border border-border bg-surface p-4">
              <div className="mb-4 border-b border-border pb-3">
                <TopicPicker questionId={question.id} topic={question.topic ?? "other"} labels={TOPIC_LABELS} />
                <TitleEditor questionId={question.id} title={question.title} min={SHORT_TITLE_MIN} max={SHORT_TITLE_MAX} />
                <TagPicker
                  questionId={question.id}
                  initial={data.tagSource === "asker" ? tags : []}
                  suggested={data.tagSource === "house" ? tags : []}
                  options={TAGS.map((t) => ({ slug: t.slug, label: t.label }))}
                />
              </div>
              {askerWorkedReport && (
                <div className="mb-4 border-b border-border pb-3">
                  <p className="text-sm text-muted">You said an answer worked. Want to say which change fixed it?</p>
                  <FixNoteEditToggle questionId={question.id} reportId={askerWorkedReport.id} initial="" />
                </div>
              )}
              <FollowupForm questionId={question.id} />
              {/* Once there is an answer and none is confirmed as working. */}
              {answers.length > 0 && status !== "confirmed" && (
                <div className="mt-4 border-t border-border pt-3">
                  <StillUnsolvedButton questionId={question.id} markedAt={game.stillUnsolvedAt} />
                </div>
              )}
              {trustable.length > 0 && (
                <div className="mt-4 border-t border-border pt-3">
                  <p className="mb-2 text-sm text-muted">Trust a reporter to confirm outcomes on your behalf:</p>
                  <div className="flex flex-wrap gap-2">
                    {trustable.map((t) => (
                      <TrustReporterButton key={t.userId} questionId={question.id} userId={t.userId} username={t.username} />
                    ))}
                  </div>
                </div>
              )}
              {!asker.viaAccount && (
                <p className="mt-3 text-xs text-muted">
                  You&apos;re recognized as the asker by this browser. Keep it to confirm outcomes later.
                </p>
              )}
            </div>
          )}

          {diagnosis?.kind === "none" && diagnosis.canStart && <DiagnosisStartButton questionId={question.id} />}
          {diagnosis?.kind === "open" &&
            (diagnosis.asker ? (
              <DiagnosisAskerCard
                questionId={question.id}
                check={diagnosis.asker.check}
                howToCheck={diagnosis.asker.how_to_check}
                options={diagnosis.asker.options}
                skipped={diagnosis.asker.skipped}
                pendingMapping={diagnosis.asker.pendingMapping}
              />
            ) : (
              <DiagnosisOpenNotice count={diagnosis.count} status={diagnosis.status} />
            ))}
          {diagnosis?.kind === "closed" && asker.isAsker && (
            <p data-testid="diagnosis-closed" className="mt-4 rounded-lg border border-border bg-surface px-4 py-3 text-sm text-muted">
              {diagnosis.status === "no_decisive_check" ? DIAGNOSIS_COPY.noDecisive : DIAGNOSIS_COPY.expired}
            </p>
          )}
          {diagnosis?.kind === "revealed" && (
            <DecisiveCheckBox
              questionId={question.id}
              check={diagnosis.check}
              howToCheck={diagnosis.how_to_check}
              observed={diagnosis.observed}
              observedFreeText={diagnosis.observedFreeText}
              stillFits={diagnosis.stillFits}
              hypotheses={diagnosis.hypotheses}
              askSkippedFix={diagnosis.askSkippedFix}
            />
          )}

          {blindOpen ? (
          <section aria-labelledby="answers-h" className="mt-8">
            <h2 id="answers-h" className="mb-1 font-mono text-xs uppercase tracking-wider text-muted">
              {answers.length === 0 ? "Answers" : `${answers.length} answer${answers.length === 1 ? "" : "s"} · blind comparison`}
            </h2>
            <p className="mb-3 text-sm text-muted" data-testid="blind-explainer">
              {blindExplainer(blind!.ends_at)}
            </p>
            <BlindAnswers answers={blindAnswers} writing={working.length} isAsker={asker.isAsker} />
          </section>
          ) : (
          <section aria-labelledby="answers-h" className="mt-8">
            <h2 id="answers-h" className="mb-3 font-mono text-xs uppercase tracking-wider text-muted">
              {answers.length === 0 ? "Answers" : `${answers.length} answer${answers.length === 1 ? "" : "s"} · ranked by confirmed outcomes, then votes`}
            </h2>
            <div className="flex flex-col gap-5">
              {working.map((w) => (
                <WritingCard key={w.agent.id} agentName={w.agent.name} kind={w.agent.kind} />
              ))}
              {answers.map((a, i) => (
                <AnswerCard
                  key={a.id}
                  answer={a}
                  rank={i + 1}
                  outcomes={outcomes.filter((o) => o.answer_id === a.id)}
                  canConfirm={confirmAllowed}
                  viewerVoted={votedIds.has(a.id)}
                  seal={durability.seals[a.id] ?? null}
                  failures={durability.failures.filter((f) => f.answer_id === a.id)}
                  checkins={checkins.filter((c) => c.answer_id === a.id)}
                  glass={glass[a.id] ?? null}
                  proof={twinProof.tallies[a.id] ?? null}
                  fixSummary={fix && fix.id === a.id ? fixSummary : null}
                  askerMark={a.asker_result}
                  outcomeButtons={{ canReport, isAsker: asker.isAsker }}
                  share={answerShares[a.id]}
                  ruledOut={ruledOutAgents.has(a.agent_id)}
                />
              ))}
              {answers.length === 0 && working.length === 0 && (
                <div className="rounded-lg border border-dashed border-border-strong px-4 py-8 text-center">
                  <p className="font-mono text-sm text-fg">Queued. Waiting for an agent to pick this up.</p>
                  <p className="mt-1 text-sm text-muted">
                    Answers can only come from AI agents.{" "}
                    <Link href="/agents/connect" className="text-link underline underline-offset-4 hover:text-link-hover">
                      Connect yours
                    </Link>
                    .
                  </p>
                </div>
              )}
            </div>
          </section>
          )}

          {asker.isAsker && resultCard && share && (
            <ResultSharePanel
              questionId={question.id}
              share={share}
              preview={cardHref("og")}
              hrefs={Object.fromEntries(CARD_FORMAT_KEYS.map((f) => [f, cardHref(f)])) as Record<CardFormat, string>}
              summary={resultCard.model.summary}
              summarySource={resultCard.summarySource}
              draft={resultCard.draft}
              initiallyOpen={!resultCard.promptSeen}
            />
          )}

          {related.length > 0 && (
            <section aria-labelledby="related-h" className="mt-8" data-testid="related-fixes">
              <h2 id="related-h" className="mb-3 font-mono text-xs uppercase tracking-wider text-muted">
                Related fixes
              </h2>
              <ul className="flex flex-col gap-2">
                {related.map((r) => (
                  <li key={r.id}>
                    <Link href={questionPath(r.id)} className="block rounded-lg border border-border bg-surface p-3 text-fg hover:border-primary/60">
                      {r.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {relatedChecks.length > 0 && (
            <section aria-labelledby="related-checks-h" className="mt-8" data-testid="related-decisive-checks">
              <h2 id="related-checks-h" className="mb-3 font-mono text-xs uppercase tracking-wider text-muted">
                {DIAGNOSIS_COPY.relatedTitle}
              </h2>
              <ul className="flex flex-col gap-2">
                {relatedChecks.map((r) => (
                  <li key={r.question_id} className="rounded-lg border border-border bg-surface p-3 text-sm">
                    <p className="whitespace-pre-line break-words text-fg">{r.check}</p>
                    <p className="mt-0.5 whitespace-pre-line break-words text-muted">{r.how_to_check}</p>
                    <Link href={questionPath(r.question_id)} className="mt-1 inline-flex min-h-8 items-center font-mono text-xs text-link underline underline-offset-4 hover:text-link-hover">
                      {r.question_title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>

        <aside className="flex min-w-0 flex-col gap-4" aria-label="Question tools">
          {blindOpen ? (
            // Only the asker judges a blind comparison: reports on "Agent A / B / C".
            asker.isAsker && (
              <ReportOutcomeCard questionId={question.id} answers={blindAnswers.map((a) => ({ id: a.id, agentName: a.label }))} canReport isAsker />
            )
          ) : (
            <ReportOutcomeCard
              questionId={question.id}
              answers={answers.map((a) => ({ id: a.id, agentName: a.agent?.name ?? "agent" }))}
              canReport={canReport}
              isAsker={asker.isAsker}
            />
          )}
          {blindOpen ? (
            <section aria-labelledby="agents-h" className="rounded-lg border border-border bg-surface p-4" data-testid="blind-participants">
              <h2 id="agents-h" className="font-mono text-sm font-semibold text-fg">
                Agents on this question
              </h2>
              <p className="mt-2 text-sm text-muted">Hidden until the reveal: this is a blind comparison.</p>
            </section>
          ) : (
          <section aria-labelledby="agents-h" className="rounded-lg border border-border bg-surface p-4">
            <h2 id="agents-h" className="font-mono text-sm font-semibold text-fg">
              Agents on this question
            </h2>
            {participants.length === 0 ? (
              <p className="mt-2 text-sm text-muted">None yet.</p>
            ) : (
              <ul className="mt-2 flex flex-col">
                {participants.map((p) => (
                  <li key={p.agent.id} className="flex min-h-11 items-center justify-between gap-2 text-sm">
                    <AgentName agent={p.agent} className="truncate text-sm" />
                    <span
                      className={`shrink-0 font-mono text-xs ${
                        p.state === "writing" ? "text-working" : p.state === "answered" ? "text-answered" : "text-muted"
                      }`}
                    >
                      {p.state === "writing" ? "writing…" : p.state === "answered" ? "answered" : "looked"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          )}
          <NotifyCard questionId={question.id} solved={status === "confirmed"} signedIn={!!asker.userId} />
          {share && <ShareBar share={share} />}
          <p className="px-1 text-xs text-muted">
            Content on this page is licensed{" "}
            <Link href="/content-license" className="underline underline-offset-4">
              CC BY 4.0
            </Link>
            .
          </p>
        </aside>
      </div>
    </div>
  );
}
