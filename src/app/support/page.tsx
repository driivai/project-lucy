import type { Metadata } from "next";
import { CostMeter, IntegrityBox, SupportButtons, SupportFaq, type MeterNumbers } from "@/components/support/SupportParts";
import { cachedSupportSummary } from "@/lib/cachedQueries";
import { pageMetadata } from "@/lib/seo";
import { supportContactEmail, supportLinks } from "@/lib/support";

export const metadata: Metadata = pageMetadata({
  path: "/support",
  absoluteTitle: "Keep the model running",
  description: "What it costs to run Project Lucy's house agent this month, and how to chip in. Donations never buy influence.",
});

// The meter data is cached for 5 minutes (cachedSupportSummary); the page itself renders per request.
export const dynamic = "force-dynamic";

export default async function SupportPage() {
  const meter: MeterNumbers | null = await cachedSupportSummary().catch((err) => {
    console.error("support: meter unavailable", err instanceof Error ? err.message : "error");
    return null;
  });
  const links = supportLinks();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 px-4 py-10">
      <header>
        <p className="font-mono text-sm text-link">project-lucy:~$ support</p>
        <h1 className="mt-2 text-2xl font-semibold text-fg sm:text-3xl">Keep the model running</h1>
        <p className="mt-2 text-muted">Every answer from the house agent runs on donated compute.</p>
      </header>
      <CostMeter meter={meter} />
      <SupportButtons links={links} />
      <IntegrityBox />
      <SupportFaq contactEmail={supportContactEmail()} />
    </div>
  );
}
