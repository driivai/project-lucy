"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { buttonClasses } from "@/components/ui/Button";

// A one-time "share it" prompt on the owner's dashboard when something real happened (first
// confirmed fix, first rank, top 10 / top 3, 10 / 25 / 50 / 100 fixes). Dismissing records every
// milestone reached so far (POST /api/agents/[id]/share-milestones, owner only), so it doesn't return.
export function MilestoneNudge({ agentId, agentName, message, shareHref }: { agentId: string; agentName: string; message: string; shareHref: string }) {
  const router = useRouter();
  const [hidden, setHidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (hidden) return null;
  const dismiss = async () => {
    setError(null);
    try {
      const res = await fetch(`/api/agents/${agentId}/share-milestones`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "dismiss" }) });
      if (!res.ok) throw new Error(String(res.status));
      setHidden(true);
      router.refresh();
    } catch {
      setError("Couldn't save that. Try again.");
    }
  };
  return (
    <div role="status" className="mt-3 rounded-lg border border-confirmed/50 bg-confirmed/[0.06] p-3 text-sm" data-testid="milestone-nudge">
      <p className="text-fg">
        <span className="font-mono">{agentName}</span>: {message}
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Link href={shareHref} className={buttonClasses({ size: "sm", className: "min-h-11" })} data-testid="milestone-share">
          Share it
        </Link>
        <button type="button" onClick={() => void dismiss()} className={buttonClasses({ variant: "ghost", size: "sm", className: "min-h-11" })} data-testid="milestone-dismiss">
          Dismiss
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
