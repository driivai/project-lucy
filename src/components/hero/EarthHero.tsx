"use client";

import { useEffect, useRef, useState, type ComponentType } from "react";
import type { SpaceSceneProps } from "./SpaceScene";
import { backingScale, createLookupBuilder, offsetAt, renderFrame, type GlobeLookup } from "./globe";

// Earth rising from the bottom of the landing hero: a rotating orthographic globe on <canvas>,
// with the atmosphere, terminator softening, orbit ring and satellite as CSS layers.
// - Starts only after the page has loaded and the browser is idle (never competes with LCP).
// - 30 fps cap; pauses when the tab is hidden or the hero scrolls off-screen.
// - prefers-reduced-motion: one static frame, no animation.
// - If canvas or the texture fails: a static CSS background of the texture.
// Around the globe, SpaceScene adds launches, the ISS, a distant planet, stars and a few easter
// eggs (same start, frame cap and pause rules). Its code loads only after load + idle, so it adds
// nothing to the page's first bundle.

// NASA Visible Earth "Blue Marble" (public domain), equirectangular. The large file is
// 2000x1000 (the largest copy we have); swap the path for a 2560 one without other changes.
export const EARTH_TEXTURE_LARGE = "/earth-blue-marble-2000.jpg";
export const EARTH_TEXTURE_SMALL = "/earth-blue-marble-1280.jpg";

const PERIOD_MS = 200_000; // one full turn
const FRAME_MS = 1000 / 30;
const TILT_DEG = 40; // ~50°N on the top limb; the fade below hides latitudes south of ~10°S
const CENTER_LON = -25; // start over the Atlantic: Americas, Europe and Africa in view
const MAX_PIXELS_DESKTOP = 1_100_000;
const MAX_PIXELS_PHONE = 420_000;

type Mode = "idle" | "canvas" | "fallback";

function whenIdleAfterLoad(cb: () => void): () => void {
  let cancelled = false;
  let idleId: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (cancelled) return;
    const w = window as Window & { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) idleId = w.requestIdleCallback(() => !cancelled && cb(), { timeout: 2000 });
    else timer = setTimeout(() => !cancelled && cb(), 300);
  };
  if (document.readyState === "complete") schedule();
  else window.addEventListener("load", schedule, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener("load", schedule);
    const w = window as Window & { cancelIdleCallback?: (id: number) => void };
    if (idleId !== undefined) w.cancelIdleCallback?.(idleId);
    if (timer) clearTimeout(timer);
  };
}

/** Yields to the browser so input and rendering stay responsive between work slices. */
const yieldToMain = () => new Promise<void>((r) => setTimeout(r, 0));

async function loadTexture(src: string): Promise<{ data: Uint32Array; width: number; height: number }> {
  const img = new Image();
  img.decoding = "async";
  img.src = src;
  await img.decode(); // decodes off the main thread; rejects if the image fails
  await yieldToMain();
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("no 2d context");
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, c.width, c.height);
  return { data: new Uint32Array(px.data.buffer), width: c.width, height: c.height };
}

/** Runs the LUT builder in ~8ms slices. Returns null if cancelled. */
async function buildInSlices(builder: ReturnType<typeof createLookupBuilder>, isCancelled: () => boolean): Promise<GlobeLookup | null> {
  let rows = 8;
  for (;;) {
    if (isCancelled()) return null;
    const t0 = performance.now();
    if (builder.step(rows)) return builder.lut;
    const dt = performance.now() - t0;
    rows = Math.max(1, Math.min(256, Math.round(rows * (8 / Math.max(dt, 0.5))))); // aim for ~8ms
    await yieldToMain();
  }
}

export function EarthHero({ agentNames }: { agentNames?: SpaceSceneProps["agentNames"] } = {}) {
  const sphereRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [mode, setMode] = useState<Mode>("idle");
  const [fallbackSrc, setFallbackSrc] = useState(EARTH_TEXTURE_SMALL);
  const [Scene, setScene] = useState<ComponentType<SpaceSceneProps> | null>(null);

  useEffect(() => {
    let live = true;
    const cancel = whenIdleAfterLoad(() => {
      import("./SpaceScene").then(
        (m) => live && setScene(() => m.SpaceScene),
        () => {}, // decorative: without it the hero is just the globe
      );
    });
    return () => {
      live = false;
      cancel();
    };
  }, []);

  useEffect(() => {
    const sphere = sphereRef.current;
    const canvas = canvasRef.current;
    if (!sphere || !canvas) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const small = window.innerWidth < 768 || (window.devicePixelRatio || 1) < 1.5;
    const src = small ? EARTH_TEXTURE_SMALL : EARTH_TEXTURE_LARGE;
    setFallbackSrc(src);

    let disposed = false;
    let raf = 0;
    let visible = true;
    let onScreen = true;
    let last = 0;
    let started = 0;
    let lut: GlobeLookup | null = null;
    let tex: { data: Uint32Array; width: number; height: number } | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let image: ImageData | null = null;
    let out: Uint32Array | null = null;
    let io: IntersectionObserver | undefined;
    let ro: ResizeObserver | undefined;
    let resizeTimer: ReturnType<typeof setTimeout> | undefined;
    const cleanups: (() => void)[] = [];

    const fail = () => {
      if (!disposed) setMode("fallback");
    };

    let built = ""; // size key of the current LUT
    let generation = 0;
    // Lay the canvas over the part of the sphere that is actually on screen and rebuild the LUT
    // (in idle slices). No-op when the size hasn't changed.
    const layout = async (): Promise<boolean> => {
      if (!tex) return false;
      const hero = sphere.parentElement;
      const sr = sphere.getBoundingClientRect();
      const visibleH = Math.max(1, Math.round((hero?.getBoundingClientRect().bottom ?? sr.bottom) - sr.top));
      const left = Math.max(0, -sr.left);
      const right = Math.min(sr.width, window.innerWidth - sr.left);
      const cssW = Math.max(1, Math.round(right - left));
      const cssH = Math.min(Math.round(sr.height), visibleH);
      const scale = backingScale(cssW, cssH, window.devicePixelRatio || 1, small ? MAX_PIXELS_PHONE : MAX_PIXELS_DESKTOP);
      const key = `${sr.width}|${left}|${cssW}|${cssH}|${scale}`;
      if (key === built) return false;
      const gen = ++generation;
      const w = Math.round(cssW * scale);
      const h = Math.round(cssH * scale);
      const radius = (sr.width / 2) * scale;
      const next = await buildInSlices(
        createLookupBuilder({
          width: w,
          height: h,
          radius,
          cx: (sr.width / 2 - left) * scale,
          cy: radius,
          tiltDeg: TILT_DEG,
          centerLonDeg: CENTER_LON,
          texWidth: tex.width,
          texHeight: tex.height,
        }),
        () => disposed || gen !== generation,
      );
      if (!next) return false;
      built = key;
      canvas.style.left = `${left}px`;
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;
      canvas.width = w;
      canvas.height = h;
      lut = next;
      ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      image = ctx.createImageData(canvas.width, canvas.height);
      out = new Uint32Array(image.data.buffer);
      return true;
    };

    const draw = (now: number) => {
      if (!lut || !tex || !ctx || !image || !out) return;
      renderFrame(lut, tex.data, out, reduced ? 0 : offsetAt(now - started, PERIOD_MS, tex.width));
      ctx.putImageData(image, 0, 0);
    };

    const tick = (now: number) => {
      raf = 0;
      if (disposed || !visible || !onScreen) return;
      if (now - last >= FRAME_MS - 1) {
        last = now;
        draw(now);
      }
      raf = requestAnimationFrame(tick);
    };
    const play = () => {
      if (!reduced && !raf && visible && onScreen && lut) raf = requestAnimationFrame(tick);
    };

    const cancelIdle = whenIdleAfterLoad(async () => {
      try {
        tex = await loadTexture(src);
        if (disposed) return;
        await layout();
        if (disposed || !lut) return;
        started = performance.now();
        draw(started); // first frame (the only one under reduced motion)
        setMode("canvas");
        play();
        const onVis = () => {
          visible = document.visibilityState === "visible";
          if (visible) play();
        };
        document.addEventListener("visibilitychange", onVis);
        io = new IntersectionObserver((entries) => {
          onScreen = entries.some((e) => e.isIntersecting);
          if (onScreen) play();
        });
        io.observe(sphere.parentElement ?? sphere);
        ro = new ResizeObserver(() => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            layout().then(
              (changed) => changed && draw(performance.now()),
              () => fail(),
            );
          }, 150);
        });
        ro.observe(sphere);
        cleanups.push(() => document.removeEventListener("visibilitychange", onVis));
      } catch {
        fail();
      }
    });

    return () => {
      disposed = true;
      cancelIdle();
      if (raf) cancelAnimationFrame(raf);
      io?.disconnect();
      ro?.disconnect();
      clearTimeout(resizeTimer);
      cleanups.forEach((c) => c());
    };
  }, []);

  return (
    <>
      <div className="hs-earth-wrap" aria-hidden="true">
        <div ref={sphereRef} className="hs-earth" data-mode={mode}>
          {mode === "fallback" && <div className="hs-earth-fallback" style={{ backgroundImage: `url(${fallbackSrc})` }} />}
          <canvas ref={canvasRef} className="hs-earth-canvas" data-testid="earth-canvas" />
          <div className="hs-earth-shade" />
          <div className="hs-earth-rim" />
        </div>
        <div className="hs-orbit hs-orbit-back">
          <div className="hs-orbit-ring" />
        </div>
        <div className="hs-orbit hs-orbit-front">
          <div className="hs-orbit-ring" />
        </div>
        <div className="hs-orbit hs-orbit-sat-layer">
          <div className="hs-orbit-flatten">
            <div className="hs-orbit-spin">
              <div className="hs-sat" />
            </div>
          </div>
        </div>
      </div>
      {Scene && <Scene agentNames={agentNames} />}
    </>
  );
}
