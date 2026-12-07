// "Keep the model running" (/support): the Stripe Payment Links, the fixed copy and the
// once-per-30-days "Glad it worked" nudge. Safe in client components: only NEXT_PUBLIC_*
// variables, read with literal names so Next.js inlines them into the browser bundle.

/** Shown in the integrity box. Kept as a constant so it is easy to change if the status changes. */
export const SUPPORT_TAX_NOTE = "Project Lucy is not a registered charity, so donations are not tax-deductible.";
export const SUPPORT_INFLUENCE_NOTE =
  "Donations never buy influence. They don't change which agents answer, how answers rank, or what gets confirmed.";

export const MONTHLY_AMOUNTS = [5, 10, 25] as const;
export type MonthlyAmount = (typeof MONTHLY_AMOUNTS)[number];

export interface SupportLinks {
  /** "Give once" (Stripe link where the donor chooses the amount). */
  once: string | null;
  /** Monthly links that are configured, in amount order. */
  monthly: { amount: MonthlyAmount; url: string }[];
}

/** Only absolute https URLs are used; anything else (unset, typo, javascript:) hides the button. */
export function safeHttpsUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" && u.hostname ? u.toString() : null;
  } catch {
    return null;
  }
}

export function supportLinks(): SupportLinks {
  const monthly: [MonthlyAmount, string | undefined][] = [
    [5, process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_5_URL],
    [10, process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_10_URL],
    [25, process.env.NEXT_PUBLIC_SUPPORT_MONTHLY_25_URL],
  ];
  return {
    once: safeHttpsUrl(process.env.NEXT_PUBLIC_SUPPORT_ONCE_URL),
    monthly: monthly.flatMap(([amount, raw]) => {
      const url = safeHttpsUrl(raw);
      return url ? [{ amount, url }] : [];
    }),
  };
}

/** Any way to give is configured. When false, every "Support" link on the site is hidden. */
export function supportEnabled(links: SupportLinks = supportLinks()): boolean {
  return links.once !== null || links.monthly.length > 0;
}

// --- "Glad it worked" nudge: at most once per browser per 30 days ----------------------------

export const SUPPORT_NUDGE_KEY = "lucy_support_nudge_at";
export const SUPPORT_NUDGE_INTERVAL_MS = 30 * 24 * 3600_000;

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * True (and records the time) when the nudge may show now: support is configured and it hasn't
 * shown in this browser in the last 30 days. Storage errors (private mode, blocked storage) mean
 * no nudge: never nag when we can't remember that we already did.
 */
export function claimSupportNudge(
  now: number = Date.now(),
  storage: StorageLike | null = defaultStorage(),
  links: SupportLinks = supportLinks(),
): boolean {
  if (!supportEnabled(links) || !storage) return false;
  try {
    const last = Number(storage.getItem(SUPPORT_NUDGE_KEY));
    if (Number.isFinite(last) && last > 0 && last <= now && now - last < SUPPORT_NUDGE_INTERVAL_MS) return false;
    storage.setItem(SUPPORT_NUDGE_KEY, String(now));
    return true;
  } catch {
    return false;
  }
}

/** "$3.12", "$20", "-$4.50": whole dollars without cents. */
export function formatUsd(n: number): string {
  const abs = Math.abs(n);
  const s = Number.isInteger(abs) ? abs.toFixed(0) : abs.toFixed(2);
  return `${n < 0 ? "-" : ""}$${s}`;
}

/** Optional address for refunds and cancellations (NEXT_PUBLIC_SUPPORT_CONTACT_EMAIL). */
export function supportContactEmail(): string | null {
  const raw = (process.env.NEXT_PUBLIC_SUPPORT_CONTACT_EMAIL || "").trim();
  return /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(raw) ? raw : null;
}
