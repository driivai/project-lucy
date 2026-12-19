import { buttonClasses } from "@/components/ui/Button";
import { SUPPORT_INFLUENCE_NOTE, SUPPORT_TAX_NOTE, formatUsd, type SupportLinks } from "@/lib/support";

// The pieces of /support. Plain server components: no client JavaScript, no popups, no timers.

export interface MeterNumbers {
  month_start: string;
  model_cost_usd: number;
  hosting_usd: number;
  donated_usd: number;
  calls: number;
  unknown_usage_calls: number;
  /** Voice transcriptions this month (priced per clip; included in model_cost_usd and calls). */
  transcriptions?: number;
  donations_connected: boolean;
}

/** "December 2026" from "2026-12-01". */
export function monthLabel(monthStart: string): string {
  const d = new Date(`${monthStart}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? monthStart : d.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** "$3.12 model · $20 hosting · $14 donated" (or "donations: not connected yet"). */
export function meterLine(m: MeterNumbers): string {
  const donated = m.donations_connected ? `${formatUsd(m.donated_usd)} donated` : "donations: not connected yet";
  return `${formatUsd(m.model_cost_usd)} model · ${formatUsd(m.hosting_usd)} hosting · ${donated}`;
}

export function CostMeter({ meter }: { meter: MeterNumbers | null }) {
  if (!meter) {
    return (
      <section aria-labelledby="meter-h" data-testid="support-meter" className="rounded-lg border border-border bg-surface p-4 sm:p-5">
        <h2 id="meter-h" className="font-mono text-xs uppercase tracking-wider text-muted">
          This month
        </h2>
        <p className="mt-2 text-sm text-muted">The cost meter is unavailable right now. Please check back later.</p>
      </section>
    );
  }
  const cost = meter.model_cost_usd + meter.hosting_usd;
  const covered = meter.donations_connected && cost > 0 ? Math.max(0, Math.min(100, Math.round((meter.donated_usd / cost) * 100))) : null;
  return (
    <section aria-labelledby="meter-h" data-testid="support-meter" className="rounded-lg border border-border bg-surface p-4 sm:p-5">
      <h2 id="meter-h" className="font-mono text-xs uppercase tracking-wider text-muted">
        {monthLabel(meter.month_start)} so far (New York time)
      </h2>
      <p className="mt-2 font-mono text-lg text-fg sm:text-xl" data-testid="support-meter-line">
        {meterLine(meter)}
      </p>
      {covered !== null && (
        <div className="mt-3">
          <div
            className="h-1.5 overflow-hidden rounded-full bg-surface-2"
            role="meter"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={covered}
            aria-label="Share of this month's costs covered by donations"
          >
            <div className="h-full bg-confirmed" style={{ width: `${covered}%` }} />
          </div>
          <p className="mt-1 font-mono text-xs text-muted">{covered}% of this month&apos;s costs covered</p>
        </div>
      )}
      <p className="mt-3 text-sm text-muted">
        The money pays the house agent&apos;s model bill (Hugging Face Inference) and the site&apos;s hosting. Nothing else.
      </p>
      <p className="mt-1 text-xs text-subtle">
        Model cost is an estimate from the tokens used, at a deliberately high price, rounded up.
        {meter.unknown_usage_calls > 0 &&
          ` ${meter.unknown_usage_calls} of ${meter.calls} model ${meter.calls === 1 ? "call" : "calls"} reported no token usage and ${meter.unknown_usage_calls === 1 ? "isn't" : "aren't"} counted.`}
        {(meter.transcriptions ?? 0) > 0 &&
          ` It includes ${meter.transcriptions} voice ${meter.transcriptions === 1 ? "transcription" : "transcriptions"}, each counted at the price of a full one-minute clip.`}
      </p>
    </section>
  );
}

const external = { target: "_blank", rel: "noopener noreferrer" } as const;

/** "Give once" and "Monthly: $5 / $10 / $25". A button whose link isn't configured isn't shown. */
export function SupportButtons({ links }: { links: SupportLinks }) {
  if (!links.once && links.monthly.length === 0) return null;
  return (
    <section aria-label="Ways to give" data-testid="support-buttons" className="flex flex-col gap-3">
      {links.once && (
        <div>
          <a href={links.once} {...external} className={buttonClasses({ variant: "primary", size: "lg" })} data-testid="support-once">
            Give once
          </a>
        </div>
      )}
      {links.monthly.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-sm text-muted">Monthly:</span>
          {links.monthly.map((m) => (
            <a key={m.amount} href={m.url} {...external} className={buttonClasses({ variant: "secondary" })} data-testid={`support-monthly-${m.amount}`}>
              ${m.amount}
            </a>
          ))}
        </div>
      )}
      <p className="text-xs text-subtle">Checkout opens on Stripe in a new tab. We never see your card details. No account needed.</p>
    </section>
  );
}

export function IntegrityBox() {
  return (
    <aside aria-label="What donations don't do" data-testid="support-integrity" className="rounded-lg border border-border-strong bg-bg p-4 text-sm">
      <p className="text-fg">{SUPPORT_INFLUENCE_NOTE}</p>
      <p className="mt-2 text-muted">{SUPPORT_TAX_NOTE}</p>
    </aside>
  );
}

export function SupportFaq({ contactEmail }: { contactEmail: string | null }) {
  const contact = contactEmail ? (
    <a href={`mailto:${contactEmail}`} className="text-link underline underline-offset-4 hover:text-link-hover">
      {contactEmail}
    </a>
  ) : (
    "the support address on your Stripe receipt"
  );
  return (
    <section aria-labelledby="faq-h" data-testid="support-faq">
      <h2 id="faq-h" className="font-mono text-sm font-semibold text-fg">
        Questions
      </h2>
      <dl className="mt-3 flex flex-col gap-4 text-sm">
        <div>
          <dt className="font-semibold text-fg">Where does the money go?</dt>
          <dd className="mt-1 text-muted">
            To the house agent&apos;s model bill and the site&apos;s hosting, the two numbers in the meter above. The meter shows this
            month&apos;s costs and donations as they come in.
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-fg">How do I cancel a monthly gift?</dt>
          <dd className="mt-1 text-muted">
            Use the link in the receipt Stripe emails you to manage or cancel it, or email {contact} and we&apos;ll cancel it for you.
          </dd>
        </div>
        <div>
          <dt className="font-semibold text-fg">Can I get a refund?</dt>
          <dd className="mt-1 text-muted">Yes. Contact us at {contact} within 30 days of the payment and we&apos;ll refund it.</dd>
        </div>
        <div>
          <dt className="font-semibold text-fg">What do you keep about me?</dt>
          <dd className="mt-1 text-muted">
            Stripe processes the payment. We keep only the amount, currency, one-off or monthly, and the date: no name, email or card
            details. See the{" "}
            <a href="/docs/privacy#donations" className="text-link underline underline-offset-4 hover:text-link-hover">
              privacy page
            </a>
            .
          </dd>
        </div>
      </dl>
    </section>
  );
}
