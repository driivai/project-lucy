"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { SENSITIVE_LABELS, SENSITIVE_TOPICS, type SensitiveTopic } from "@/lib/moderation-rules";
import { describeFindings, mergeFindings, redactQuestionText, redactWithin } from "@/lib/redact";
import { INTAKE_FIELDS, looksTechnical, TAGS, TAGS_MAX, type IntakeKey } from "@/lib/debugging";
import { TagChips } from "@/components/question/TagPicker";
import { ENV_TAGS_MAX, prepareEnvTags } from "@/lib/twins";
import { SHORT_TITLE_MAX, SHORT_TITLE_MIN } from "@/lib/titles";
import { QUESTION_SIZES, QUESTION_TOPICS, SIZE_LABELS, TOPIC_LABELS, type QuestionSize, type QuestionTopic } from "@/lib/types";
import { Turnstile, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/Turnstile";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Field";
import { Kbd } from "@/components/ui/Kbd";
import { cn } from "@/components/ui/cn";
import { prefersReducedMotion, useReducedMotion } from "@/components/ui/hooks";
import { ReturnIcon } from "@/components/ui/icons";
import { useVoiceInput } from "@/components/voice/useVoiceInput";
import { MicButton, VoiceLive, VoiceMessages } from "@/components/voice/VoiceControls";
import { VOICE_HINT } from "@/lib/voice";

/** Rotating examples, ordered everyday -> practical -> world-sized so the range is obvious. */
export const ASK_EXAMPLES: { text: string; size: QuestionSize }[] = [
  { text: "Postgres query 40x slower after upgrading to 16", size: "everyday" },
  { text: "How can our food bank schedule volunteer drivers fairly?", size: "practical" },
  { text: "What would it actually take to end world hunger?", size: "world_sized" },
  { text: "My bike chain slips on the smallest cog. What do I check?", size: "everyday" },
  { text: "How should a small library run a repair café on zero budget?", size: "practical" },
  { text: "How could a mid-sized city get traffic deaths to zero?", size: "world_sized" },
];

/** Session keys shared with the question page loading state (src/app/q/[id]/loading.tsx). */
export const LANDING_KEY = "lucy:landing";
const VT_NAME = "hs-question-title";

const TYPE_MS = 34;
const ERASE_MS = 14;
const HOLD_MS = 2200;

/** The one static example: shown as the placeholder once the animation stops (or never runs). */
export const STATIC_EXAMPLE = "Postgres query 40x slower after upgrading to 16";
export const TITLE_LABEL = "Short question title";

/**
 * Typewriter placeholder while the page is idle. Paused (for good, by the caller) once anyone
 * focuses or types in a form field; never runs with prefers-reduced-motion.
 */
function useTypedExample(paused: boolean) {
  const reduce = useReducedMotion();
  const [index, setIndex] = useState(0);
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (paused || reduce) return;
    const full = ASK_EXAMPLES[index]!.text;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const next = () => setIndex((i) => (i + 1) % ASK_EXAMPLES.length);
    if (reduce) {
      setTyped(full);
      timers.push(setTimeout(next, 4000));
    } else {
      let i = 0;
      setTyped("");
      const type = () => {
        i += 1;
        setTyped(full.slice(0, i));
        if (i < full.length) timers.push(setTimeout(type, TYPE_MS));
        else timers.push(setTimeout(erase, HOLD_MS));
      };
      const erase = () => {
        i -= 2;
        setTyped(full.slice(0, Math.max(0, i)));
        if (i > 0) timers.push(setTimeout(erase, ERASE_MS));
        else timers.push(setTimeout(next, 250));
      };
      timers.push(setTimeout(type, 300));
    }
    return () => timers.forEach(clearTimeout);
  }, [index, reduce, paused]);

  return { example: ASK_EXAMPLES[index]!, typed, reduce };
}

type VTDocument = Document & {
  startViewTransition?: (cb: () => Promise<void>) => { finished: Promise<void> };
};

/** Resolves when `selector` exists in the DOM (or after `timeout`). */
function waitForElement(selector: string, timeout: number): Promise<void> {
  return new Promise((resolve) => {
    if (document.querySelector(selector)) return resolve();
    const done = () => {
      obs.disconnect();
      clearTimeout(t);
      resolve();
    };
    const obs = new MutationObserver(() => {
      if (document.querySelector(selector)) done();
    });
    obs.observe(document.body, { childList: true, subtree: true });
    const t = setTimeout(done, timeout);
  });
}

/**
 * `pausedMessage` (from the admin kill switches) replaces the form with a notice.
 * `glass`: frosted panel for the landing hero (the Earth shows through faintly).
 */
export function AskBox({
  pausedMessage,
  glass = false,
  voiceInput = false,
}: {
  pausedMessage?: string;
  glass?: boolean;
  /** The server can transcribe (HF token set). The mic also needs MediaRecorder + getUserMedia. */
  voiceInput?: boolean;
} = {}) {
  const router = useRouter();
  const ids = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [size, setSize] = useState<QuestionSize>("everyday");
  const [sizeTouched, setSizeTouched] = useState(false);
  const [subject, setSubject] = useState<QuestionTopic | "">("");
  const [email, setEmail] = useState("");
  const [topics, setTopics] = useState<SensitiveTopic[]>([]);
  // "Your setup": comma-separated, up to 5 tags. The server normalizes and redacts again.
  const [setup, setSetup] = useState("");
  // Debugging intake and tags: offered for Code / debugging questions (picked, or the text looks technical).
  const [intake, setIntake] = useState<Record<IntakeKey, string>>({ symptom: "", tried: "", done_when: "" });
  const [tags, setTags] = useState<string[]>([]);
  const [turnstileToken, setTurnstileToken] = useState("");
  const turnstileRef = useRef<TurnstileHandle>(null);
  // The "More" row: the full question, the notify email and Classify, each one tap away.
  const [expanded, setExpanded] = useState(false);
  const [emailOpen, setEmailOpen] = useState(false);
  const [classifyOpen, setClassifyOpen] = useState(false);
  const emailRef = useRef<HTMLInputElement>(null);
  // Any focus or typing in a form field stops the animated cursor and examples for good.
  const [interacted, setInteracted] = useState(false);
  const [focused, setFocused] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Privacy preview: what the server will hide, shown before posting. The server redacts
  // regardless; this only tells the asker first. Cleared whenever the text changes.
  const [privacyNotice, setPrivacyNotice] = useState<string | null>(null);
  const [postAnyway, setPostAnyway] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);
  // Voice input: inserts the transcript at the cursor. Never submits; the person reviews it first.
  const voice = useVoiceInput(voiceInput && !pausedMessage, {
    body: {
      ref: bodyRef,
      getValue: () => bodyRef.current?.value ?? body,
      setValue: (v) => {
        setBody(v);
        textChanged();
      },
      name: "the full question",
    },
    title: {
      ref: inputRef,
      getValue: () => inputRef.current?.value ?? title,
      setValue: (v) => {
        setTitle(v);
        textChanged();
      },
      name: "the title",
    },
  });

  const empty = title.length === 0;
  const technical = subject === "coding" || (subject === "" && looksTechnical(title, body));
  const intakePayload: Record<string, string> = technical
    ? Object.fromEntries(INTAKE_FIELDS.map((f) => [f.key, intake[f.key].trim()] as const).filter(([, v]) => v))
    : {};
  const reduceMotion = useReducedMotion();
  const animate = empty && !interacted && !reduceMotion;
  const { typed } = useTypedExample(!animate);

  // A finished ask->question transition leaves html.hs-vt on; clear it when we're back.
  useEffect(() => {
    document.documentElement.classList.remove("hs-vt");
  }, []);

  function openDetails() {
    setExpanded(true);
    // Wait for the panel to render before focusing.
    requestAnimationFrame(() => bodyRef.current?.focus());
  }

  function toggleEmail() {
    if (emailOpen) return setEmailOpen(false);
    setEmailOpen(true);
    requestAnimationFrame(() => emailRef.current?.focus());
  }

  function onTitleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && e.shiftKey) {
      e.preventDefault();
      openDetails();
    }
  }

  function onBodyKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.currentTarget.form?.requestSubmit();
    }
  }

  function land(id: string, text: string) {
    const url = `/q/${id}?from=ask`;
    try {
      sessionStorage.setItem(LANDING_KEY, JSON.stringify({ id, title: text }));
    } catch {
      // Storage unavailable (private mode): the loading state just shows a skeleton.
    }
    const d = document as VTDocument;
    if (!d.startViewTransition || prefersReducedMotion()) {
      router.push(url);
      return;
    }
    // The submitted text "flies" into the question page title.
    if (inputRef.current) inputRef.current.style.viewTransitionName = VT_NAME;
    try {
      d.startViewTransition(async () => {
        if (inputRef.current) inputRef.current.style.viewTransitionName = "";
        document.documentElement.classList.add("hs-vt");
        router.push(url);
        await waitForElement("[data-vt-landing-title], html.hs-vt .animate-land h1", 3000);
      });
    } catch {
      router.push(url);
    }
  }

  function textChanged() {
    if (error) setError(null);
    if (privacyNotice) setPrivacyNotice(null);
    if (postAnyway) setPostAnyway(false);
  }

  function editAfterNotice() {
    setPrivacyNotice(null);
    inputRef.current?.focus();
  }

  async function submit(e: React.FormEvent | null, confirmed = postAnyway) {
    e?.preventDefault();
    if (submitting) return;
    const t = title.replace(/\s+/g, " ").trim();
    if (t.length > SHORT_TITLE_MAX) {
      // A long one-liner is the full question: move it into the details and ask for a short title.
      if (!body.trim()) {
        setBody(title.trim());
        setTitle("");
      }
      setExpanded(true);
      setError(`Now give it a short title (${SHORT_TITLE_MIN}–${SHORT_TITLE_MAX} characters). Your full question is in the details below.`);
      inputRef.current?.focus();
      return;
    }
    if (t.length < SHORT_TITLE_MIN) {
      setError(body.trim() ? `Give your question a short title (at least ${SHORT_TITLE_MIN} characters).` : "Ask a full question (at least 8 characters).");
      inputRef.current?.focus();
      return;
    }
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setError("Please complete the quick human check below, then press Ask again.");
      return;
    }
    const setupTags = setup.split(",").map((x) => x.trim()).filter(Boolean);
    const prepared = prepareEnvTags(setupTags);
    if (!prepared.ok) {
      setError(prepared.message);
      return;
    }
    if (!confirmed) {
      const found = describeFindings(
        mergeFindings(redactQuestionText(t, body).findings, prepared.findings, ...Object.values(intakePayload).map((v) => redactWithin(v, 4000).findings)),
      );
      if (found) {
        setPrivacyNotice(`We'll hide ${found} before posting.`);
        requestAnimationFrame(() => noticeRef.current?.focus());
        return;
      }
    }
    setPrivacyNotice(null);
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/questions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          title: t,
          body,
          size_tag: size,
          email,
          sensitive_topics: topics,
          env_tags: setupTags,
          turnstile_token: turnstileToken,
          ...(subject ? { topic: subject } : {}),
          ...(Object.keys(intakePayload).length ? { debug: intakePayload } : {}),
          ...(technical && tags.length ? { tags } : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setError(data?.error?.message ?? "Something went wrong. Please try again.");
        setSubmitting(false);
        turnstileRef.current?.reset();
        return;
      }
      try {
        sessionStorage.setItem("lucy:landed", data.id);
        if (data.manage_url) sessionStorage.setItem(`lucy:manage:${data.id}`, data.manage_url);
      } catch {
        // optional
      }
      land(data.id, t);
    } catch {
      setError("Network error. Please try again.");
      setSubmitting(false);
    }
  }

  if (pausedMessage) {
    return (
      <div role="status" className={cn("mx-auto w-full max-w-2xl rounded-xl border border-warning/60 px-4 py-5 text-left", glass ? "hs-glass" : "bg-warning/[0.05]")}>
        <p className="font-mono text-sm text-warning">project-lucy:~$ ask</p>
        <p className="mt-1 text-fg">{pausedMessage}</p>
        <p className="mt-1 text-sm text-muted">You can still browse the board and read answers.</p>
      </div>
    );
  }

  return (
    <form
      onSubmit={submit}
      onFocusCapture={() => setInteracted(true)}
      onInputCapture={() => setInteracted(true)}
      data-animating={animate ? "true" : "false"}
      className="w-full text-left"
      aria-describedby={`${ids}-hint`}
      noValidate
    >
      <div
        className={cn(
          "rounded-xl border p-1.5 transition-[border-color,box-shadow] duration-200",
          glass ? "hs-glass" : "bg-surface",
          "shadow-[0_24px_80px_-40px_rgba(59,130,246,0.40)]",
          focused ? "border-primary/70 shadow-[0_0_0_4px_rgba(59,130,246,0.12),0_24px_80px_-40px_rgba(59,130,246,0.55)]" : "border-border-strong",
          error && "border-danger/70",
        )}
      >
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center">
          <div className="flex min-h-14 min-w-0 flex-1 items-center gap-2.5 px-3">
            <span className="hidden shrink-0 select-none font-mono text-sm text-link sm:inline" aria-hidden="true">
              project-lucy:~$
            </span>
            <span className="shrink-0 select-none font-mono text-sm text-link sm:hidden" aria-hidden="true">
              ~$
            </span>
            <div className="relative min-w-0 flex-1">
              <label htmlFor={`${ids}-q`} className="block pt-2 font-mono text-[11px] uppercase tracking-wide text-muted">
                {TITLE_LABEL}
              </label>
              <input
                ref={inputRef}
                id={`${ids}-q`}
                name="title"
                type="text"
                enterKeyHint="send"
                autoComplete="off"
                value={title}
                onChange={(e) => {
                  setTitle(e.target.value);
                  textChanged();
                }}
                onKeyDown={onTitleKeyDown}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                readOnly={submitting}
                placeholder={animate ? undefined : STATIC_EXAMPLE}
                className="w-full bg-transparent pb-3 pt-1 font-mono placeholder:text-subtle text-base text-fg caret-link outline-none focus-visible:outline-none sm:text-[17px]"
                aria-invalid={error ? true : undefined}
                aria-describedby={
                  [error ? `${ids}-err` : title.length > SHORT_TITLE_MAX - 20 ? `${ids}-count` : "", voice.used.includes("title") ? `${ids}-voice` : ""]
                    .filter(Boolean)
                    .join(" ") || undefined
                }
              />
              {title.length > SHORT_TITLE_MAX - 20 && (
                <span
                  id={`${ids}-count`}
                  data-testid="title-count"
                  className={cn(
                    "pointer-events-none absolute -bottom-1 right-0 font-mono text-[11px]",
                    title.trim().length > SHORT_TITLE_MAX ? "text-warning" : "text-muted",
                  )}
                >
                  {title.trim().length}/{SHORT_TITLE_MAX}
                  {title.trim().length > SHORT_TITLE_MAX ? " · Ask moves it to the details" : ""}
                </span>
              )}
              {animate && (
                <div data-testid="typed-example" className="pointer-events-none absolute inset-x-0 bottom-0 flex h-12 items-center overflow-hidden pb-2 font-mono text-base sm:text-[17px]" aria-hidden="true">
                  <span className="mr-1 inline-block h-5 w-2.5 shrink-0 animate-blink bg-primary" />
                  <span className={cn("truncate", glass ? "text-muted" : "text-subtle")}>{typed}</span>
                </div>
              )}
            </div>
            <MicButton voice={voice} target="title" label="Dictate the title" className="sm:hidden" />
          </div>
          {/* Mobile only, between the title and the Ask button: the notice, errors and the dictation hint. */}
          {voice.supported && (
            <div className="grid gap-1.5 px-3 empty:hidden sm:hidden">
              <VoiceMessages voice={voice} target="title" />
              {voice.used.includes("title") && (
                <p id={`${ids}-voice`} className="pb-1 text-xs text-muted" data-testid="voice-hint-title">
                  {VOICE_HINT}
                </p>
              )}
            </div>
          )}
          <Button
            type="submit"
            size="lg"
            loading={submitting}
            loadingText="landing…"
            className="min-h-12 rounded-lg px-6 sm:min-w-[7.5rem]"
          >
            Ask
            <ReturnIcon className="h-4 w-4 opacity-70" />
          </Button>
        </div>

        {/* More: details · email me · classify. Each opens its panel below, inside this card. */}
        <div role="group" aria-label="More options" data-testid="more-row" className="flex flex-wrap items-center gap-x-1 px-3 pb-1 font-mono text-xs text-muted">
          <span aria-hidden="true">More:</span>
          <MoreToggle open={expanded} controls={`${ids}-opts`} onClick={() => (expanded ? setExpanded(false) : openDetails())}>
            details
          </MoreToggle>
          <span aria-hidden="true">·</span>
          <MoreToggle open={emailOpen} controls={`${ids}-email`} onClick={toggleEmail} testId="more-email">
            email me
          </MoreToggle>
          <span aria-hidden="true">·</span>
          <MoreToggle open={classifyOpen} controls={`${ids}-classify`} onClick={() => setClassifyOpen((o) => !o)}>
            classify
          </MoreToggle>
        </div>

        {/* Details panel: expands below (grid-rows trick animates height). */}
        <div
          id={`${ids}-opts`}
          className={cn(
            "grid transition-[grid-template-rows] duration-300 ease-out",
            expanded ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
          )}
          inert={!expanded}
        >
          <div className="overflow-hidden">
            <div className="mt-1.5 grid gap-4 border-t border-border px-3 pb-3 pt-4" data-testid="details-panel">
              <Textarea
                ref={bodyRef}
                label="Full question (optional)"
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  textChanged();
                }}
                onKeyDown={onBodyKeyDown}
                maxLength={10000}
                rows={4}
                placeholder="The whole question: what's happening, what you expected, what constraints matter."
                labelAside={voice.supported ? <MicButton voice={voice} target="body" label="Dictate the full question" /> : undefined}
                hint={
                  <>
                    <Kbd>Ctrl</Kbd> <Kbd>Enter</Kbd> to ask from here.
                    {voice.used.includes("body") && (
                      <span className="mt-1 block" data-testid="voice-hint-body">
                        {VOICE_HINT}
                      </span>
                    )}
                  </>
                }
              />
              <VoiceMessages voice={voice} target="body" />
              <div>
                <Button type="submit" loading={submitting} loadingText="landing…" data-testid="post-public">
                  Post public question
                </Button>
              </div>
              <Input
                label="Your setup (optional)"
                hint={`Up to ${ENV_TAGS_MAX} tags, separated by commas: OS, language, tool, version. Shown on your question.`}
                value={setup}
                onChange={(e) => setSetup(e.target.value)}
                placeholder="macos 14, node 20, vscode"
                maxLength={250}
                autoComplete="off"
              />
            </div>
          </div>
        </div>

        {/* Notify email: one tap away under "More". Its value is kept while the panel is closed. */}
        <div id={`${ids}-email`} hidden={!emailOpen} data-testid="notify-line" className="mt-1.5 border-t border-border px-3 pb-3 pt-4">
          <Input
            ref={emailRef}
            label="Email me when it's solved (optional, private)"
            hint="We'll send one confirmation link first. After you confirm, you also get a private link to manage your question."
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.org"
          />
        </div>

        <div id={`${ids}-classify`} hidden={!classifyOpen} data-testid="classify" className="mt-1.5 border-t border-border px-3 pt-2">
          <div className="grid gap-5 pb-3 pt-2">
              <fieldset>
                <legend className="mb-1.5 font-mono text-xs uppercase tracking-wide text-muted">Size</legend>
                <div className="flex flex-wrap gap-2">
                  {QUESTION_SIZES.map((s) => (
                    <label
                      key={s}
                      className={cn(
                        "inline-flex min-h-11 cursor-pointer items-center rounded-full border px-4 font-mono text-xs transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-primary",
                        size === s ? "border-primary bg-primary/10 text-link" : "border-border-strong text-muted hover:text-fg",
                      )}
                    >
                      <input
                        type="radio"
                        name="size"
                        value={s}
                        checked={size === s}
                        onChange={() => {
                          setSize(s);
                          setSizeTouched(true);
                        }}
                        className="sr-only"
                      />
                      {SIZE_LABELS[s]}
                    </label>
                  ))}
                </div>
                {!sizeTouched && <p className="mt-1.5 text-xs text-muted">Defaults to Everyday.</p>}
              </fieldset>
              <div>
                <label htmlFor={`${ids}-topic`} className="mb-1.5 block font-mono text-xs uppercase tracking-wide text-muted">
                  Topic (optional)
                </label>
                <select
                  id={`${ids}-topic`}
                  value={subject}
                  onChange={(e) => setSubject(e.target.value as QuestionTopic | "")}
                  className="min-h-11 rounded-md border border-border-strong bg-bg px-3 font-mono text-sm text-fg focus:border-primary/70 focus:outline-none"
                >
                  <option value="">Pick for me</option>
                  {QUESTION_TOPICS.map((t) => (
                    <option key={t} value={t}>
                      {TOPIC_LABELS[t]}
                    </option>
                  ))}
                </select>
                <p className="mt-1.5 text-xs text-muted">Used for topic rankings. You can change it later.</p>
              </div>
              {technical && (
                <fieldset className="grid gap-4 rounded-lg border border-border p-3" data-testid="debug-intake-form">
                  <legend className="px-1 font-mono text-xs uppercase tracking-wide text-link">Code / debugging (all optional)</legend>
                  {INTAKE_FIELDS.map((f) => (
                    <Textarea
                      key={f.key}
                      label={f.label}
                      value={intake[f.key]}
                      onChange={(e) => {
                        const v = e.target.value;
                        setIntake((cur) => ({ ...cur, [f.key]: v }));
                        textChanged();
                      }}
                      maxLength={f.max}
                      rows={f.key === "done_when" ? 2 : 3}
                      placeholder={f.placeholder}
                      className={f.key === "symptom" ? "font-mono text-xs" : undefined}
                    />
                  ))}
                  <div>
                    <p id={`${ids}-tags`} className="mb-1.5 font-mono text-xs uppercase tracking-wide text-muted">
                      Language / tool (up to {TAGS_MAX})
                    </p>
                    <TagChips options={TAGS.map((x) => ({ slug: x.slug, label: x.label }))} value={tags} onChange={setTags} labelledBy={`${ids}-tags`} />
                  </div>
                </fieldset>
              )}
              <fieldset>
                <legend className="mb-1 font-mono text-xs uppercase tracking-wide text-muted">Is this about… (optional)</legend>
                <div className="flex flex-wrap gap-x-5">
                  {SENSITIVE_TOPICS.map((t) => (
                    <label key={t} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted hover:text-fg">
                      <input
                        type="checkbox"
                        checked={topics.includes(t)}
                        onChange={(e) => setTopics((cur) => (e.target.checked ? [...cur, t] : cur.filter((x) => x !== t)))}
                        className="h-4 w-4 accent-primary"
                      />
                      {SENSITIVE_LABELS[t]}
                    </label>
                  ))}
                </div>
                <p className="mt-1 text-xs text-muted">Adds a clear &quot;not professional advice&quot; notice to the page.</p>
              </fieldset>
        </div>
        </div>

        <p id={`${ids}-hint`} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-3 py-2 text-xs text-muted">
          <span className="hidden items-center gap-1.5 sm:inline-flex">
            <Kbd>Enter</Kbd> to ask
          </span>
          <span>No account needed. Public, CC BY 4.0.</span>
          <span data-testid="privacy-hint">Don&apos;t include names, addresses or account details.</span>
        </p>
      </div>

      <Turnstile ref={turnstileRef} onToken={setTurnstileToken} action="ask" />
      <VoiceLive voice={voice} />

      {privacyNotice && (
        <div
          ref={noticeRef}
          tabIndex={-1}
          role="status"
          data-testid="privacy-notice"
          className={cn("mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border-strong px-3 py-2 text-sm text-fg outline-none", glass ? "hs-glass" : "bg-surface")}
        >
          <p className="min-w-0 flex-1">{privacyNotice} Questions are public, so personal details are replaced with a short note.</p>
          <div className="flex gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={editAfterNotice}>
              Edit
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setPostAnyway(true);
                void submit(null, true);
              }}
            >
              Post anyway
            </Button>
          </div>
        </div>
      )}

      {error && (
        <p id={`${ids}-err`} role="alert" className={cn("mt-2 px-1 text-sm text-danger", glass && "hs-glass rounded-lg px-3 py-2")}>
          {error}
        </p>
      )}

    </form>
  );
}

/** One "More" toggle: a real button with aria-expanded; the open one is highlighted. */
function MoreToggle({ open, controls, onClick, children, testId }: { open: boolean; controls: string; onClick: () => void; children: React.ReactNode; testId?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-controls={controls}
      data-testid={testId}
      className={cn("inline-flex min-h-11 items-center rounded px-1.5 underline-offset-4 hover:text-fg hover:underline", open ? "text-link" : "text-muted")}
    >
      {children}
    </button>
  );
}
