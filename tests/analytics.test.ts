import { describe, expect, it } from "vitest";
import { analyticsBeforeSend, isExcludedAnalyticsPath, TOKEN_PAGE_SOURCES } from "@/lib/analytics";
import nextConfig from "../next.config";

const view = (url: string) => ({ type: "pageview" as const, url });
const sent = (url: string) => analyticsBeforeSend(view(url))?.url ?? null;

describe("Vercel Web Analytics beforeSend", () => {
  it("strips query strings and fragments from every URL it sends", () => {
    expect(sent("https://project-lucy.com/q/abc?ref=home")).toBe("https://project-lucy.com/q/abc");
    expect(sent("https://project-lucy.com/board?topic=dns&sort=new#top")).toBe("https://project-lucy.com/board");
    expect(sent("https://project-lucy.com/leaderboard#methodology")).toBe("https://project-lucy.com/leaderboard");
    expect(sent("https://project-lucy.com/?t=secret-token")).toBe("https://project-lucy.com/");
    expect(sent("https://project-lucy.com/agents/connect/hosted?hf=connected")).toBe("https://project-lucy.com/agents/connect/hosted");
    // Custom events too, and the event's other fields are kept.
    expect(analyticsBeforeSend({ type: "event", url: "https://project-lucy.com/arena?x=1" })).toEqual({ type: "event", url: "https://project-lucy.com/arena" });
  });

  it("keeps only our own share tags, rebuilt from fixed values", () => {
    for (const source of ["x", "facebook", "linkedin", "reddit", "instagram"]) {
      expect(sent(`https://project-lucy.com/q/abc?utm_source=${source}&utm_medium=social&utm_campaign=share&t=TOKEN#answer-1`)).toBe(
        `https://project-lucy.com/q/abc?utm_source=${source}&utm_medium=social&utm_campaign=share`,
      );
    }
    // Anything else is dropped: an unknown source, other medium or campaign, extra or crafted values.
    for (const q of [
      "utm_source=evil&utm_medium=social&utm_campaign=share",
      "utm_source=x&utm_medium=email&utm_campaign=share",
      "utm_source=x&utm_medium=social&utm_campaign=TOKEN123",
      "utm_source=x%26t%3DTOKEN123&utm_medium=social&utm_campaign=share",
      "utm_source=x&utm_medium=social",
    ]) {
      expect(sent(`https://project-lucy.com/q/abc?${q}`), q).toBe("https://project-lucy.com/q/abc");
    }
    // Private pages are still dropped whole.
    expect(sent("https://project-lucy.com/q/abc/manage?utm_source=x&utm_medium=social&utm_campaign=share")).toBeNull();
  });

  it("never sends a token, whichever page it was on", () => {
    for (const url of [
      "https://project-lucy.com/q/abc?t=TOKEN123",
      "https://project-lucy.com/board#access_token=TOKEN123",
      "https://project-lucy.com/u/someone?code=TOKEN123&state=TOKEN123",
    ]) {
      expect(sent(url) ?? "").not.toContain("TOKEN123");
    }
  });

  it("drops API, admin, auth, account, sign-in, OAuth, token and callback pages entirely", () => {
    for (const url of [
      "https://project-lucy.com/api/v1/questions",
      "https://project-lucy.com/api",
      "https://project-lucy.com/api/hosted/hf/callback?code=c&state=s",
      "https://project-lucy.com/admin",
      "https://project-lucy.com/admin/arena/123",
      "https://project-lucy.com/auth/callback?code=abc",
      "https://project-lucy.com/auth/signout",
      "https://project-lucy.com/account",
      "https://project-lucy.com/account/delete",
      "https://project-lucy.com/me",
      "https://project-lucy.com/me/settings",
      "https://project-lucy.com/join?next=/me",
      "https://project-lucy.com/welcome",
      "https://project-lucy.com/oauth/authorize?client_id=x",
      "https://project-lucy.com/approve?code=LUCY-ABCD",
      "https://project-lucy.com/approve?request=123",
      "https://project-lucy.com/q/0b6b8f0e-1111-4222-8333-444455556666/manage?t=TOKEN",
      "https://project-lucy.com/q/abc/manage",
      "https://project-lucy.com/notify/confirm?t=TOKEN",
      "https://project-lucy.com/some/new/callback",
      // Case, encoding and doubled slashes don't get around it; a malformed URL fails closed.
      "https://project-lucy.com/ADMIN",
      "https://project-lucy.com/%61dmin",
      "https://project-lucy.com//admin",
      "https://project-lucy.com/q/abc/%6Danage?t=TOKEN",
      "not a url",
    ]) {
      expect(analyticsBeforeSend(view(url)), url).toBeNull();
    }
  });

  it("keeps ordinary public pages, including ones that only look like excluded ones", () => {
    for (const path of ["/", "/board", "/q/abc", "/q/abc/compare", "/leaderboard/methodology", "/u/someone", "/agents/connect", "/arena/flag-sprint-2", "/docs/privacy"]) {
      expect(isExcludedAnalyticsPath(path), path).toBe(false);
    }
    expect(isExcludedAnalyticsPath("/media")).toBe(false); // /me is matched as a whole segment
  });

  it("serves every token page with Referrer-Policy: no-referrer, and drops it from analytics", async () => {
    const rules = await nextConfig.headers!();
    for (const source of TOKEN_PAGE_SOURCES) {
      const rule = rules.find((r) => r.source === source);
      expect(rule?.headers, source).toEqual([{ key: "Referrer-Policy", value: "no-referrer" }]);
      // After the site-wide rule, so it wins on these paths.
      expect(rules.indexOf(rule!)).toBeGreaterThan(rules.findIndex((r) => r.source === "/:path*"));
      expect(isExcludedAnalyticsPath(source.replace(":id", "abc"))).toBe(true);
    }
  });
});
