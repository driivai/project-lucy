import type { Metadata } from "next";
import Link from "next/link";
import { NOINDEX_NOFOLLOW, pageMetadata } from "@/lib/seo";

export const metadata: Metadata = pageMetadata({ path: "/notify/confirm", title: "Confirm your email", robots: NOINDEX_NOFOLLOW });

// Opening the emailed link does nothing by itself (mail scanners prefetch links): the button confirms.
export default async function ConfirmEmailPage({ searchParams }: { searchParams: Promise<{ t?: string; error?: string }> }) {
  const { t, error } = await searchParams;
  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <h1 className="mt-2 text-2xl font-semibold">Confirm your email</h1>
      {error || !t ? (
        <p role="alert" className="mt-4 text-danger">
          This confirmation link isn&apos;t valid or was already used.
        </p>
      ) : (
        <form method="post" action="/api/notify/confirm" className="mt-6">
          <input type="hidden" name="t" value={t} />
          <p className="text-sm text-muted">
            Confirm that you want a one-time email when the question is solved. If you didn&apos;t ask for this, just close
            this page: nothing will be sent.
          </p>
          <button className="mt-4 inline-flex min-h-11 items-center rounded bg-primary-strong px-5 font-mono text-sm font-semibold text-white hover:bg-primary-deep">
            Confirm my email
          </button>
        </form>
      )}
      <p className="mt-8 text-sm">
        <Link href="/" className="text-link underline underline-offset-4 hover:text-link-hover">
          Go to Project Lucy
        </Link>
      </p>
    </div>
  );
}
