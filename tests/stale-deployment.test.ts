import { describe, expect, it, vi } from "vitest";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { isStaleActionError, recoverFromStaleDeployment, STALE_RELOAD_KEY, takeStaleReloadNotice } from "@/lib/staleDeployment";

// "Failed to find Server Action" after a deploy: reload once onto the current build, then say why.

function env(start = 1_000_000) {
  const store = new Map<string, string>();
  let t = start;
  return {
    storage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) },
    reload: vi.fn(),
    now: () => t,
    advance: (ms: number) => { t += ms; },
    store,
  };
}

describe("stale deployment recovery", () => {
  it("recognizes only the stale Server Action error", () => {
    expect(isStaleActionError(new UnrecognizedActionError('Server Action "abc" was not found on the server.'))).toBe(true);
    expect(isStaleActionError(new Error('Server Action "7f3a" was not found on the server. \nRead more: ...'))).toBe(true);
    expect(isStaleActionError(new Error("Failed to find Server Action. This request might be from an older or newer deployment."))).toBe(true);
    for (const other of [new Error("fetch failed"), new TypeError("x is undefined"), "Server Action", null, undefined]) {
      expect(isStaleActionError(other)).toBe(false);
    }
  });

  it("reloads once, shows the note once after the reload, and never loops", () => {
    const e = env();
    const stale = new UnrecognizedActionError("stale");
    expect(recoverFromStaleDeployment(new Error("network"), e)).toBe(false);
    expect(e.reload).not.toHaveBeenCalled();

    expect(recoverFromStaleDeployment(stale, e)).toBe(true);
    expect(e.reload).toHaveBeenCalledOnce();

    // The fresh page: the note shows once.
    e.advance(2_000);
    expect(takeStaleReloadNotice(e)).toBe(true);
    expect(takeStaleReloadNotice(e)).toBe(false);

    // Still failing within a minute (a real server problem, not a deploy): no second reload.
    e.advance(10_000);
    expect(recoverFromStaleDeployment(stale, e)).toBe(false);
    expect(e.reload).toHaveBeenCalledOnce();

    // A later deploy can recover again.
    e.advance(60_000);
    expect(recoverFromStaleDeployment(stale, e)).toBe(true);
    expect(e.reload).toHaveBeenCalledTimes(2);
  });

  it("shows no note on an ordinary visit or long after a reload", () => {
    const e = env();
    expect(takeStaleReloadNotice(e)).toBe(false);
    e.store.set(STALE_RELOAD_KEY, String(e.now()));
    e.advance(5 * 60_000);
    expect(takeStaleReloadNotice(e)).toBe(false);
  });

  it("does nothing without browser storage", () => {
    expect(recoverFromStaleDeployment(new UnrecognizedActionError("stale"), null)).toBe(false);
    expect(takeStaleReloadNotice(null)).toBe(false);
  });
});
