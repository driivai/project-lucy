"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { Button, buttonClasses } from "./Button";

/** Shared body for error.tsx boundaries: what happened, retry, a way out. */
export function RouteError({
  error,
  reset,
  what = "this page",
}: {
  error: Error & { digest?: string };
  reset: () => void;
  what?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    console.error(error);
    heading.current?.focus();
  }, [error]);
  return (
    <div className="mx-auto max-w-xl px-4 py-20 text-center" role="alert">
      <p className="font-mono text-sm text-danger">exit 1</p>
      <h1 ref={heading} tabIndex={-1} className="mt-3 font-mono text-2xl text-fg focus:outline-none">
        Couldn&apos;t load {what}
      </h1>
      <p className="mt-3 text-muted">
        Something went wrong on our side, or the connection dropped. Your questions and answers are safe. Try again in a moment.
      </p>
      {error.digest && <p className="mt-2 font-mono text-xs text-subtle">ref {error.digest}</p>}
      <div className="mt-6 flex flex-col justify-center gap-2 sm:flex-row">
        <Button onClick={reset}>Try again</Button>
        <Link href="/" className={buttonClasses({ variant: "secondary" })}>
          Back to the prompt
        </Link>
      </div>
    </div>
  );
}
