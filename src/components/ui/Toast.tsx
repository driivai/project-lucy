"use client";

import Link from "next/link";
import { useEffect, useSyncExternalStore } from "react";
import { cn } from "./cn";
import { CloseIcon, ConfirmedIcon, FailedIcon } from "./icons";

// Tiny global toast store: call toast("Copied") from any client component.
// <Toaster /> is mounted once (in SiteHeader) and renders an aria-live region.

export type ToastTone = "neutral" | "success" | "error";
export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  duration: number;
  /** An optional quiet link after the message (internal paths only). */
  link?: { href: string; label: string };
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const EMPTY: ToastItem[] = [];

export function toast(message: string, opts: { tone?: ToastTone; duration?: number; link?: { href: string; label: string } } = {}): number {
  const id = nextId++;
  const link = opts.link && opts.link.href.startsWith("/") && !opts.link.href.startsWith("//") ? opts.link : undefined;
  items = [...items.slice(-2), { id, message, tone: opts.tone ?? "neutral", duration: opts.duration ?? 3500, ...(link ? { link } : {}) }];
  emit();
  return id;
}

export function dismissToast(id: number) {
  items = items.filter((t) => t.id !== id);
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function Toaster() {
  const list = useSyncExternalStore(
    subscribe,
    () => items,
    () => EMPTY,
  );
  return (
    <div
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex flex-col items-center gap-2 p-4 sm:items-end"
    >
      {list.map((t) => (
        <ToastView key={t.id} item={t} />
      ))}
    </div>
  );
}

function ToastView({ item }: { item: ToastItem }) {
  useEffect(() => {
    const timer = setTimeout(() => dismissToast(item.id), item.duration);
    return () => clearTimeout(timer);
  }, [item.id, item.duration]);
  return (
    <div
      role={item.tone === "error" ? "alert" : "status"}
      className={cn(
        "pointer-events-auto flex min-h-11 w-full max-w-sm animate-toast-in items-center gap-3 rounded-lg border bg-surface-2 py-1 pl-4 pr-1 text-sm text-fg shadow-[0_12px_40px_-12px_rgba(0,0,0,0.8)]",
        item.tone === "success" ? "border-confirmed/50" : item.tone === "error" ? "border-danger/60" : "border-border-strong",
      )}
    >
      {item.tone === "success" && <ConfirmedIcon className="h-4 w-4 shrink-0 text-confirmed" />}
      {item.tone === "error" && <FailedIcon className="h-4 w-4 shrink-0 text-danger" />}
      <span className="flex-1">
        {item.message}
        {item.link && (
          <>
            {" "}
            <Link href={item.link.href} onClick={() => dismissToast(item.id)} className="text-link underline underline-offset-4 hover:text-link-hover">
              {item.link.label}
            </Link>
          </>
        )}
      </span>
      <button
        type="button"
        onClick={() => dismissToast(item.id)}
        aria-label="Dismiss notification"
        className="inline-flex h-11 w-11 items-center justify-center rounded text-muted hover:text-fg"
      >
        <CloseIcon />
      </button>
    </div>
  );
}
