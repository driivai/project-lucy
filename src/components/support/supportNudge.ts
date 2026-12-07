"use client";

import { toast } from "@/components/ui/Toast";
import { claimSupportNudge } from "@/lib/support";

export const SUPPORT_NUDGE_MESSAGE = "Glad it worked.";
export const SUPPORT_NUDGE_LINK = "Help keep the model running →";

/**
 * After a human confirms "this worked": one quiet toast line pointing at /support, at most once
 * per browser per 30 days (localStorage, wrapped in try/catch), and only when a way to give is
 * configured. Returns whether it showed.
 */
export function supportNudgeAfterWorked(): boolean {
  if (!claimSupportNudge()) return false;
  toast(SUPPORT_NUDGE_MESSAGE, { tone: "success", duration: 8000, link: { href: "/support", label: SUPPORT_NUDGE_LINK } });
  return true;
}
