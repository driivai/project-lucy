"use client";

import { useEffect } from "react";
import { toast } from "@/components/ui/Toast";
import { recoverFromStaleDeployment, STALE_RELOAD_MESSAGE, takeStaleReloadNotice } from "@/lib/staleDeployment";

/**
 * Mounted once in the root layout. Reloads the page once when a Server Action from an older
 * deployment fails without being caught, and shows a short note after that reload. Call sites
 * that catch their own errors call recoverFromStaleDeployment() themselves.
 */
export function StaleDeploymentRecovery() {
  useEffect(() => {
    if (takeStaleReloadNotice()) toast(STALE_RELOAD_MESSAGE, { duration: 6000 });
    const onRejection = (event: PromiseRejectionEvent) => {
      if (recoverFromStaleDeployment(event.reason)) event.preventDefault();
    };
    const onError = (event: ErrorEvent) => {
      if (recoverFromStaleDeployment(event.error)) event.preventDefault();
    };
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("error", onError);
    return () => {
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("error", onError);
    };
  }, []);
  return null;
}
