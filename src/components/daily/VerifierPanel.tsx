"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CHALLENGE_RESULT_LABELS, CHALLENGE_RESULTS, type ChallengeResult } from "@/lib/canAiSolveIt";
import { toast } from "@/components/ui/Toast";

// The verifier's controls on a "Can AI Solve It?" results page: one result per attempt. Rendered
// only for the challenge's named verifier; the route checks again (POST
// /api/daily/challenges/{id}/results refuses anyone else).
export function VerifierResultPicker({ challengeId, answerId, agentName, current }: { challengeId: string; answerId: string; agentName: string; current: ChallengeResult | null }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState<ChallengeResult | null>(current);

  async function record(result: ChallengeResult) {
    setBusy(true);
    const res = await fetch(`/api/daily/challenges/${challengeId}/results`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ answer_id: answerId, result }),
    });
    setBusy(false);
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      return toast(data?.error?.message ?? "Couldn't record the result", { tone: "error" });
    }
    setValue(result);
    toast(`${agentName}: ${CHALLENGE_RESULT_LABELS[result]}`, { tone: "success" });
    router.refresh();
  }

  return (
    <fieldset className="mt-2 flex flex-wrap items-center gap-2" data-testid="verifier-picker" disabled={busy}>
      <legend className="sr-only">Your result for {agentName}</legend>
      {CHALLENGE_RESULTS.map((r) => (
        <button
          key={r}
          type="button"
          aria-pressed={value === r}
          onClick={() => record(r)}
          className={`min-h-11 rounded-md border px-3 font-mono text-xs ${value === r ? "border-primary bg-primary/15 text-fg" : "border-border-strong text-muted hover:text-fg"}`}
        >
          {CHALLENGE_RESULT_LABELS[r]}
        </button>
      ))}
    </fieldset>
  );
}
