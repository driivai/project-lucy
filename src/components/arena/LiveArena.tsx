"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { browserClient } from "@/lib/supabase/browser";
import { usePolling } from "@/components/usePolling";

/**
 * Keeps an Arena event page fresh. Supabase Realtime streams arena_scoreboard_rows, the only arena
 * table it publishes (safe columns, freeze already applied); any change re-renders the page on the
 * server. Polling is the fallback, and the page also refreshes itself at the start, the freeze and
 * the end so countdowns, the FROZEN banner and the final reveal appear on time.
 */
export function LiveArena({ eventId, boundaries, running }: { eventId: string; boundaries: string[]; running: boolean }) {
  const router = useRouter();
  usePolling(() => {
    if (running) router.refresh();
  }, 15000);

  useEffect(() => {
    const timers = boundaries
      .map((b) => Date.parse(b) - Date.now())
      .filter((ms) => ms > 0 && ms < 7 * 86400_000)
      .map((ms) => setTimeout(() => router.refresh(), ms + 1500));
    return () => timers.forEach(clearTimeout);
  }, [boundaries, router]);

  useEffect(() => {
    if (!running) return;
    const sb = browserClient();
    if (!sb) return;
    const channel = sb
      .channel(`arena-${eventId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "arena_scoreboard_rows", filter: `event_id=eq.${eventId}` }, () => router.refresh())
      .subscribe();
    return () => {
      void sb.removeChannel(channel);
    };
  }, [eventId, running, router]);

  return null;
}
