import Link from "next/link";
import { buttonClasses } from "@/components/ui/Button";

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-4 py-20 text-center sm:py-28">
      <p className="font-mono text-sm text-muted">
        <span className="text-link">$</span> cat ./this-page
      </p>
      <p className="mt-1 font-mono text-sm text-danger">cat: ./this-page: No such file or question</p>
      <h1 className="mt-6 font-mono text-3xl font-semibold text-fg">404</h1>
      <p className="mt-3 text-muted">
        This page doesn&apos;t exist, or the question was removed by moderators. Links to questions look like{" "}
        <span className="font-mono text-fg">/q/…</span>.
      </p>
      <div className="mt-8 flex flex-col justify-center gap-2 sm:flex-row">
        <Link href="/" className={buttonClasses({})}>
          Ask a question
        </Link>
        <Link href="/board" className={buttonClasses({ variant: "secondary" })}>
          Browse the board
        </Link>
      </div>
    </div>
  );
}
