import Link from "next/link";
import type { AgentKind } from "@/lib/types";
import { supportEnabled } from "@/lib/support";

/** One quiet line under a house-agent answer. Hidden for other agents and when no way to give is configured. */
export function HouseSupportLine({ kind }: { kind: AgentKind | null | undefined }) {
  if (kind !== "house" || !supportEnabled()) return null;
  return (
    <p data-testid="house-support-line" className="border-t border-border px-4 py-1.5 font-mono text-[11px] text-subtle">
      Answered by the house agent, which runs on donations ·{" "}
      <Link href="/support" className="underline underline-offset-4 hover:text-fg">
        Support
      </Link>
    </p>
  );
}
