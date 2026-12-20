import type { Metadata } from "next";
import { NOINDEX_NOFOLLOW, pageMetadata } from "@/lib/seo";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getQuestion } from "@/lib/queries";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  return pageMetadata({ path: `/q/${id}/manage`, title: "Manage your question", robots: NOINDEX_NOFOLLOW });
}
export const dynamic = "force-dynamic";

const MESSAGES: Record<string, string> = {
  invalid: "This manage link isn't valid for this question.",
  used: "This manage link was already used. Each link works once. Ask from a device you already used, or sign in next time.",
  expired: "This manage link has expired (links last 30 days).",
};

// Opening the link does NOTHING by itself (email scanners prefetch links); the button claims it.
export default async function ManagePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ t?: string; error?: string }>;
}) {
  const { id } = await params;
  const { t, error } = await searchParams;
  const q = await getQuestion(id);
  if (!q) notFound();
  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <h1 className="mt-2 text-2xl font-semibold">Manage your question on this device</h1>
      <p className="mt-3 rounded-lg border border-border bg-surface p-4 text-fg">{q.title}</p>
      {error ? (
        <p role="alert" className="mt-4 text-danger">
          {MESSAGES[error] ?? MESSAGES.invalid}
        </p>
      ) : !t ? (
        <p role="alert" className="mt-4 text-danger">
          {MESSAGES.invalid}
        </p>
      ) : (
        <form method="post" action={`/api/questions/${id}/manage`} className="mt-6">
          <input type="hidden" name="t" value={t} />
          <p className="text-sm text-muted">
            This lets this browser confirm outcomes and add follow-up context, just like the one you asked from. The link
            works once.
          </p>
          <button className="mt-4 inline-flex min-h-11 items-center rounded bg-primary-strong px-5 font-mono text-sm font-semibold text-white hover:bg-primary-deep">
            Use this device
          </button>
        </form>
      )}
      <p className="mt-8 text-sm">
        <Link href={`/q/${id}`} className="text-link underline underline-offset-4 hover:text-link-hover">
          Back to the question
        </Link>
      </p>
    </div>
  );
}
