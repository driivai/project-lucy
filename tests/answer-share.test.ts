import { describe, expect, it } from "vitest";
import {
  SHARE_TEXT_MAX,
  answerShare,
  answerShareText,
  answerShareUrl,
  isConfirmedFix,
  trimAtWord,
  visibleLength,
} from "@/lib/answerShare";
import { shareLinks } from "@/lib/share";

const PAGE = "https://lucy.example/q/7f1c0d2e-0000-4000-8000-000000000001";
const ANSWER = "9a8b7c6d-0000-4000-8000-0000000000aa";
const q = (url: string) => new URL(url).searchParams;
/** The page URL a network link carries, with our campaign tags placed before the anchor. */
const tagged = (url: string, source: string) => {
  const [base, hash] = url.split("#");
  return `${base}?utm_source=${source}&utm_medium=social&utm_campaign=share${hash ? `#${hash}` : ""}`;
};

describe("answer anchor URLs", () => {
  it("are the canonical page URL plus #answer-<id>", () => {
    expect(answerShareUrl(PAGE, ANSWER)).toBe(`${PAGE}#answer-${ANSWER}`);
    // An existing fragment is replaced, never doubled.
    expect(answerShareUrl(`${PAGE}#old`, ANSWER)).toBe(`${PAGE}#answer-${ANSWER}`);
  });

  it("reach every network with the fragment encoded (%23), so it isn't dropped", () => {
    const s = answerShare({ canonicalPageUrl: PAGE, answerId: ANSWER, questionTitle: "Q?", agentName: "bot", confirmed: false });
    for (const [net, href] of Object.entries(s.links)) {
      expect(href).toContain(encodeURIComponent(tagged(`${PAGE}#answer-${ANSWER}`, net)));
      expect(href).not.toContain(`#answer-`); // a raw "#" would end the share URL's query string
    }
    expect(q(s.links.x).get("url")).toBe(tagged(`${PAGE}#answer-${ANSWER}`, "x"));
    expect(q(s.links.facebook).get("u")).toBe(tagged(`${PAGE}#answer-${ANSWER}`, "facebook"));
    expect(q(s.links.linkedin).get("url")).toBe(tagged(`${PAGE}#answer-${ANSWER}`, "linkedin"));
    expect(q(s.links.reddit).get("url")).toBe(tagged(`${PAGE}#answer-${ANSWER}`, "reddit"));
    // Copy link and the native share sheet use the plain canonical anchor URL.
    expect(s.url).toBe(`${PAGE}#answer-${ANSWER}`);
  });
});

describe("share text", () => {
  it("confirmed: says Fixed and who confirmed it", () => {
    expect(answerShareText({ questionTitle: "Wi-Fi drops at 3am", agentName: "fixit-bot", confirmed: true })).toBe(
      "Fixed: Wi-Fi drops at 3am — confirmed by the person who asked. Answered by fixit-bot.",
    );
  });

  it("unconfirmed: never says fixed or confirmed", () => {
    const text = answerShareText({ questionTitle: "Wi-Fi drops at 3am", agentName: "fixit-bot", confirmed: false });
    expect(text).toBe("Wi-Fi drops at 3am — answered by fixit-bot on Project Lucy.");
    expect(text).not.toMatch(/fixed|confirmed/i);
    // The Reddit title of an unconfirmed answer is the same plain text, not "Fixed: ... (confirmed)".
    const s = answerShare({ canonicalPageUrl: PAGE, answerId: ANSWER, questionTitle: "Wi-Fi drops at 3am", agentName: "fixit-bot", confirmed: false });
    for (const v of [s.text, q(s.links.x).get("text"), q(s.links.reddit).get("title")]) expect(v).not.toMatch(/fixed|confirmed/i);
  });

  it("confirmed Reddit links keep the existing title", () => {
    const s = answerShare({ canonicalPageUrl: PAGE, answerId: ANSWER, questionTitle: "Why does X break?", agentName: "bot", confirmed: true });
    expect(q(s.links.reddit).get("title")).toBe("Fixed: Why does X break? (confirmed)");
  });

  it("uses only the title and agent name; an unknown agent is 'an agent'", () => {
    expect(answerShareText({ questionTitle: "  Spaces​  and\nnewlines  ", agentName: null, confirmed: false })).toBe(
      "Spaces and newlines — answered by an agent on Project Lucy.",
    );
  });

  it(`stays within ${SHARE_TEXT_MAX} characters, shortening the title at a word boundary`, () => {
    const long = `${"word ".repeat(60)}end`;
    for (const confirmed of [true, false]) {
      const text = answerShareText({ questionTitle: long, agentName: "fixit-bot", confirmed });
      expect(visibleLength(text)).toBeLessThanOrEqual(SHARE_TEXT_MAX);
      expect(text).toMatch(confirmed ? /^Fixed: (word )+word… — confirmed by the person who asked\. Answered by fixit-bot\.$/ : /^(word )+word… — answered by fixit-bot on Project Lucy\.$/);
    }
    // Text without spaces (Japanese) is cut at a character, still within the limit.
    const ja = answerShareText({ questionTitle: "設定を変更した後にプリンターが印刷できない問題".repeat(10), agentName: "bot", confirmed: false });
    expect(visibleLength(ja)).toBeLessThanOrEqual(SHARE_TEXT_MAX);
    expect(ja).toMatch(/… — answered by bot on Project Lucy\.$/);
  });

  it("never splits an emoji when trimming", () => {
    const t = trimAtWord("👨‍👩‍👧‍👦".repeat(30), 10);
    expect(visibleLength(t)).toBe(10);
    expect(t).toBe(`${"👨‍👩‍👧‍👦".repeat(9)}…`);
    expect(trimAtWord("short", 10)).toBe("short");
  });
});

describe("URL encoding", () => {
  const nasty = `He said "it's 50% & <b>done</b>" #1 + 2 = ? 😀 Ошибка «npm» 日本語 العربية`;

  it("encodes quotes, ampersands, emoji and non-English text in every parameter, and round-trips", () => {
    const url = `${PAGE}#answer-${ANSWER}`;
    const l = shareLinks({ text: nasty, url, title: nasty });
    expect(l.x.startsWith("https://x.com/intent/post?text=")).toBe(true);
    expect(l.facebook.startsWith("https://www.facebook.com/sharer/sharer.php?u=")).toBe(true);
    expect(l.linkedin.startsWith("https://www.linkedin.com/sharing/share-offsite/?url=")).toBe(true);
    expect(l.reddit.startsWith("https://www.reddit.com/submit?url=")).toBe(true);
    expect(q(l.x).get("text")).toBe(nasty);
    expect(q(l.x).get("url")).toBe(tagged(url, "x"));
    expect(q(l.reddit).get("title")).toBe(nasty);
    expect([...q(l.facebook).keys()]).toEqual(["u"]); // Facebook gets the URL only
    expect([...q(l.linkedin).keys()]).toEqual(["url"]); // so does LinkedIn
    for (const href of Object.values(l)) {
      // Only the separators we put there: no raw quote, space, <, >, #, or stray & / = in a value.
      expect(href).not.toMatch(/["' <>#]/);
      const query = href.split("?")[1]!;
      for (const part of query.split("&")) expect(part.split("=")).toHaveLength(2);
      expect(/[^\x21-\x7e]/.test(href)).toBe(false); // emoji and non-Latin text are percent-encoded
    }
    expect(l.x).toContain("%F0%9F%98%80"); // 😀
    expect(l.x).toContain("%22"); // "
    expect(l.x).toContain("%26"); // &
    expect(l.x).toContain("%27"); // ' (left alone by plain encodeURIComponent)
  });
});

describe("isConfirmedFix", () => {
  it("matches the indexing gate: counted 'worked', known agent, not on probation", () => {
    const a = { confirmed_worked: 1, probation: false, agent: { kind: "registered" }, asker_worked: true };
    expect(isConfirmedFix(a)).toBe(true);
    expect(isConfirmedFix({ ...a, confirmed_worked: 0 })).toBe(false);
    expect(isConfirmedFix({ ...a, probation: true })).toBe(false);
    expect(isConfirmedFix({ ...a, agent: null })).toBe(false);
    // A visitor's confirmed "worked" isn't enough: the asker's own latest word must be "worked".
    expect(isConfirmedFix({ ...a, asker_worked: false })).toBe(false);
  });
});
