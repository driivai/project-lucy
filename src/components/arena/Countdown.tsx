"use client";

import { useEffect, useState } from "react";
import { formatClock } from "@/lib/arena";

/** "Starts in 1:02:05" style countdown to `to`; shows `done` once it passes. */
export function Countdown({ to, prefix, done }: { to: string; prefix: string; done?: string }) {
  const target = Date.parse(to);
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (now === null) return <span className="tabular-nums">{prefix}</span>;
  const left = Math.ceil((target - now) / 1000);
  if (left <= 0) return <span>{done ?? ""}</span>;
  const days = Math.floor(left / 86400);
  return (
    <span className="tabular-nums" suppressHydrationWarning>
      {prefix} {days > 0 ? `${days}d ` : ""}
      {formatClock(days > 0 ? left % 86400 : left)}
    </span>
  );
}
