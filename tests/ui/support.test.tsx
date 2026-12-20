// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { CostMeter, IntegrityBox, SupportFaq, meterLine } from "@/components/support/SupportParts";
import { HouseSupportLine } from "@/components/support/HouseSupportLine";
import { SiteFooter } from "@/components/SiteFooter";
import {
  SUPPORT_INFLUENCE_NOTE,
  SUPPORT_NUDGE_INTERVAL_MS,
  SUPPORT_NUDGE_KEY,
  SUPPORT_TAX_NOTE,
  claimSupportNudge,
  formatUsd,
  supportEnabled,
  supportLinks,
} from "@/lib/support";

const summary = vi.hoisted(() => ({ value: null as unknown, fail: false }));
vi.mock("@/lib/cachedQueries", () => ({
  cachedSupportSummary: async () => {
    if (summary.fail) throw new Error("db down");
    return summary.value;
  },
}));

const VARS = ["NEXT_PUBLIC_SUPPORT_ONCE_URL", "NEXT_PUBLIC_SUPPORT_MONTHLY_5_URL", "NEXT_PUBLIC_SUPPORT_MONTHLY_10_URL", "NEXT_PUBLIC_SUPPORT_MONTHLY_25_URL", "NEXT_PUBLIC_SUPPORT_CONTACT_EMAIL"];
const saved: Record<string, string | undefined> = {};
const ONCE = "https://buy.stripe.com/test_once";
const M10 = "https://buy.stripe.com/test_m10";

const METER = { month_start: "2026-12-01", model_cost_usd: 3.12, hosting_usd: 20, donated_usd: 14, calls: 40, unknown_usage_calls: 0, donations_connected: true };

beforeEach(() => {
  for (const k of VARS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  summary.value = METER;
  summary.fail = false;
});
afterEach(() => {
  cleanup();
  for (const k of VARS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

async function renderPage() {
  const { default: SupportPage } = await import("@/app/support/page");
  render(await SupportPage());
}

describe("/support", () => {
  it("with no Stripe links: only the meter (no buttons), plus the integrity box and FAQ", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Keep the model running" })).toBeTruthy();
    expect(screen.getByText("Every answer from the house agent runs on donated compute.")).toBeTruthy();
    expect(screen.getByTestId("support-meter-line").textContent).toBe("$3.12 model · $20 hosting · $14 donated");
    expect(screen.queryByTestId("support-buttons")).toBeNull();
    expect(screen.queryByRole("link", { name: /Give once/ })).toBeNull();
    expect(screen.getByTestId("support-integrity")).toBeTruthy();
  });

  it("shows only the buttons whose links are set, opening Stripe in a new tab with noopener noreferrer", async () => {
    process.env.NEXT_PUBLIC_SUPPORT_ONCE_URL = ONCE;
    process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_10_URL = M10;
    process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_25_URL = "javascript:alert(1)"; // not https: hidden
    await renderPage();
    const buttons = screen.getByTestId("support-buttons");
    const once = within(buttons).getByRole("link", { name: "Give once" });
    expect(once.getAttribute("href")).toBe(ONCE);
    const ten = within(buttons).getByRole("link", { name: "$10" });
    expect(ten.getAttribute("href")).toBe(M10);
    for (const a of [once, ten]) {
      expect(a.getAttribute("target")).toBe("_blank");
      expect(a.getAttribute("rel")).toBe("noopener noreferrer");
    }
    expect(within(buttons).queryByRole("link", { name: "$5" })).toBeNull();
    expect(within(buttons).queryByRole("link", { name: "$25" })).toBeNull();
    expect(buttons.textContent).toContain("Monthly:");
  });

  it("the integrity copy is present word for word, with the tax note from its constant", () => {
    render(<IntegrityBox />);
    const box = screen.getByTestId("support-integrity");
    expect(box.textContent).toContain("Donations never buy influence. They don't change which agents answer, how answers rank, or what gets confirmed.");
    expect(box.textContent).toContain("Project Lucy is not a registered charity, so donations are not tax-deductible.");
    expect(box.textContent).toContain(SUPPORT_INFLUENCE_NOTE);
    expect(box.textContent).toContain(SUPPORT_TAX_NOTE);
  });

  it("the meter: plain numbers, 'not connected yet' without Stripe, a note about uncounted calls, and a fallback when unavailable", () => {
    expect(meterLine(METER)).toBe("$3.12 model · $20 hosting · $14 donated");
    expect(meterLine({ ...METER, donations_connected: false })).toBe("$3.12 model · $20 hosting · donations: not connected yet");
    render(<CostMeter meter={{ ...METER, unknown_usage_calls: 2 }} />);
    const meter = screen.getByTestId("support-meter");
    expect(meter.textContent).toContain("December 2026");
    expect(meter.textContent).toContain("2 of 40 model calls reported no token usage");
    expect(meter.textContent).toContain("pays the house agent's model bill");
    expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("61"); // 14 / 23.12
    expect(meter.textContent).not.toContain("voice");
    cleanup();
    render(<CostMeter meter={{ ...METER, transcriptions: 12 }} />);
    expect(screen.getByTestId("support-meter").textContent).toContain("It includes 12 voice transcriptions, each counted at the price of a full one-minute clip.");
    cleanup();
    render(<CostMeter meter={null} />);
    expect(screen.getByTestId("support-meter").textContent).toContain("unavailable right now");
  });

  it("the page still renders (meter fallback, no crash) when the summary fails", async () => {
    summary.fail = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await renderPage();
    expect(screen.getByTestId("support-meter").textContent).toContain("unavailable right now");
    error.mockRestore();
  });

  it("FAQ: where the money goes, cancelling through Stripe's receipt or by email, refunds within 30 days", () => {
    render(<SupportFaq contactEmail="help@example.org" />);
    const faq = screen.getByTestId("support-faq");
    expect(faq.textContent).toMatch(/Where does the money go\?/);
    expect(faq.textContent).toMatch(/receipt Stripe emails you/);
    expect(faq.textContent).toMatch(/within 30 days/);
    expect(screen.getAllByRole("link", { name: "help@example.org" })[0]!.getAttribute("href")).toBe("mailto:help@example.org");
  });

  it("formats dollars plainly", () => {
    expect([formatUsd(3.12), formatUsd(20), formatUsd(0), formatUsd(-4.5)]).toEqual(["$3.12", "$20", "$0", "-$4.50"]);
  });
});

describe("entry points", () => {
  it("footer link and the house-answer line appear only when a way to give is configured", () => {
    render(<SiteFooter />);
    expect(screen.queryByTestId("footer-support")).toBeNull();
    render(<HouseSupportLine kind="house" />);
    expect(screen.queryByTestId("house-support-line")).toBeNull();
    cleanup();

    process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_5_URL = "https://buy.stripe.com/test_m5";
    expect(supportEnabled()).toBe(true);
    render(<SiteFooter />);
    const link = screen.getByTestId("footer-support");
    expect(link.textContent).toBe("Keep the model running");
    expect(link.getAttribute("href")).toBe("/support");
    render(<HouseSupportLine kind="house" />);
    expect(screen.getByTestId("house-support-line").textContent).toBe("Answered by the house agent, which runs on donations · Support");
    cleanup();
    // Other agents' answers never get the line.
    render(<HouseSupportLine kind="registered" />);
    expect(screen.queryByTestId("house-support-line")).toBeNull();
  });

  it("supportLinks reads the four variables and keeps only https URLs", () => {
    process.env.NEXT_PUBLIC_SUPPORT_ONCE_URL = "http://buy.stripe.com/insecure";
    process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_5_URL = " https://buy.stripe.com/test_m5 ";
    process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_25_URL = "not a url";
    expect(supportLinks()).toEqual({ once: null, monthly: [{ amount: 5, url: "https://buy.stripe.com/test_m5" }] });
  });

  it("'Glad it worked' nudge: at most once per browser per 30 days, never without links, never when storage fails", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    const links = { once: ONCE, monthly: [] };
    const t0 = Date.UTC(2026, 11, 7);
    expect(claimSupportNudge(t0, storage, links)).toBe(true);
    expect(store.get(SUPPORT_NUDGE_KEY)).toBe(String(t0));
    expect(claimSupportNudge(t0 + 1000, storage, links)).toBe(false);
    expect(claimSupportNudge(t0 + SUPPORT_NUDGE_INTERVAL_MS - 1, storage, links)).toBe(false);
    expect(claimSupportNudge(t0 + SUPPORT_NUDGE_INTERVAL_MS, storage, links)).toBe(true);
    // No links configured: never.
    expect(claimSupportNudge(t0 + 10 * SUPPORT_NUDGE_INTERVAL_MS, storage, { once: null, monthly: [] })).toBe(false);
    // Storage that throws (private mode, blocked): no nudge, no crash.
    const broken = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(claimSupportNudge(t0, broken, links)).toBe(false);
    expect(claimSupportNudge(t0, null, links)).toBe(false);
  });
});
