"use client";

import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import {
  BURST_SIZE,
  CONSTELLATION_DWELL_MS,
  CONSTELLATION_LINES,
  CONSTELLATION_RADIUS,
  CONSTELLATION_SPOTS,
  CONSTELLATION_STARS,
  DOUBLE_LAUNCH_CHANCE,
  FRAME_MS,
  ISS_PASS_MS,
  ISS_PERIOD_MS,
  ISS_TOOLTIP,
  LUCY_SPOTS,
  LUCY_TOOLTIP,
  PLANET_SPOTS,
  ROCKET_FLIGHT_MS,
  STILL_ROCKET_T,
  bezier,
  bezierHeading,
  burstLabels,
  createKonamiDetector,
  greetConsole,
  issPass,
  launchPaths,
  nextLaunchDelay,
  nextShootingStarDelay,
  padRect,
  placeTip,
  placeFirstClear,
  rollRareVisitor,
  twinkle,
  twinkleStars,
  visitorPass,
  type FlightPath,
  type HeroGeometry,
  type IssPass,
  type Placed,
  type Point,
  type Rect,
  type Rng,
} from "./spaceSceneModel";

// Layers around the landing-hero globe: rocket launches, the ISS, a distant ringed planet, a slow
// star twinkle and shooting stars, plus a few unannounced easter eggs. Everything here is
// decorative (aria-hidden, never focusable) and stays out of the hero copy's clear zone.
// - Starts after load + idle, like the globe; nothing renders on the server (no layout shift).
// - One rAF loop capped at 30 fps that only writes transform and opacity; it pauses while the
//   tab is hidden or the hero is off-screen, and scene time stops with it.
// - prefers-reduced-motion: a still scene (planet, ISS, stars, one rocket mid-climb), no loop,
//   no Konami burst.
// - No network calls: ranked agent names arrive as a prop from the server render.

// Once per page load (module scope survives client-side navigation, not a reload).
const konami = createKonamiDetector();
let greeted = false;

const ROCKET_SLOTS = 2 + BURST_SIZE;
const PUFFS = 9;
const PUFF_EVERY_MS = 110;
const PUFF_LIFE_MS = 1_600;
const SHAPES = ["hs-rk-a", "hs-rk-b", "hs-rk-c"] as const;
const DESKTOP_STARS = 28;
const PHONE_STARS = 12;
const PARALLAX_PX = 7;
const VISITOR_PASS_MS = 48_000;
const VISITOR_DELAY_MS = 6_000;
const SHOOT_MS = 750;

interface Layout {
  geo: HeroGeometry;
  paths: FlightPath[];
  iss: IssPass | null;
  planet: Placed | null;
  lucy: Placed | null;
  constellation: Placed | null;
  stars: ReturnType<typeof twinkleStars>;
  visitor: IssPass | null;
}

type Tip = "iss" | "lucy" | null;

function whenIdleAfterLoad(cb: () => void): () => void {
  let cancelled = false;
  let idleId: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (cancelled) return;
    const w = window as Window & { requestIdleCallback?: (fn: () => void, o?: { timeout: number }) => number };
    if (w.requestIdleCallback) idleId = w.requestIdleCallback(() => !cancelled && cb(), { timeout: 2500 });
    else timer = setTimeout(() => !cancelled && cb(), 400);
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

function cssPx(el: Element, name: string, fallback: number): number {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name));
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function isEditable(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT";
}

/** Measures the hero and its copy, and places everything that has to avoid the copy. */
function measure(hero: HTMLElement, phone: boolean): Layout {
  const hr = hero.getBoundingClientRect();
  const content = hero.querySelector("[data-hero-content]");
  const clear: Rect[] = [];
  for (const child of Array.from(content?.children ?? [])) {
    const r = child.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    clear.push(padRect({ left: r.left - hr.left, top: r.top - hr.top, right: r.right - hr.left, bottom: r.bottom - hr.top }));
  }
  const geo: HeroGeometry = {
    width: hr.width,
    height: hr.height,
    earthD: cssPx(hero, "--earth-d", phone ? 760 : 1180),
    earthVisible: cssPx(hero, "--earth-visible", phone ? 280 : 400),
    clear,
    phone,
  };
  return {
    geo,
    paths: launchPaths(geo),
    iss: issPass(geo),
    planet: placeFirstClear(geo, PLANET_SPOTS, phone ? 18 : 46),
    lucy: placeFirstClear(geo, LUCY_SPOTS, phone ? 18 : 34),
    constellation: phone ? null : placeFirstClear(geo, CONSTELLATION_SPOTS, 52),
    stars: twinkleStars(geo, phone ? PHONE_STARS : DESKTOP_STARS),
    visitor: visitorPass(geo),
  };
}

interface Flight {
  path: FlightPath;
  start: number;
  shape: string;
  label: string | null;
  puff: number;
  lastPuff: number;
  puffBirth: number[];
}

export interface SpaceSceneProps {
  /**
   * Ranked agents' names from the current leaderboard, best first (for the Konami burst). May be a
   * promise from the server render, so the page never waits for it.
   */
  agentNames?: readonly string[] | Promise<readonly string[]>;
  /** Random source; injectable for tests (launch timing and the rare visitor). */
  random?: Rng;
  /** Chance of the rare visitor this page load; injectable for tests. */
  visitorChance?: number;
}

const NO_NAMES: readonly string[] = [];

export function SpaceScene({ agentNames = NO_NAMES, random = Math.random, visitorChance }: SpaceSceneProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout | null>(null);
  const [reduced, setReduced] = useState(false);
  const [visitor, setVisitor] = useState(false);
  const [tip, setTip] = useState<{ kind: Tip; x: number; y: number }>({ kind: null, x: 0, y: 0 });

  // Element refs the loop writes to.
  const rocketRefs = useRef<(SVGGElement | null)[]>([]);
  const rocketRotRefs = useRef<(SVGGElement | null)[]>([]);
  const rocketUseRefs = useRef<(SVGUseElement | null)[]>([]);
  const labelRefs = useRef<(SVGTextElement | null)[]>([]);
  const puffRefs = useRef<(SVGCircleElement | null)[][]>([]);
  const issRef = useRef<SVGGElement>(null);
  const issLightRef = useRef<SVGCircleElement>(null);
  const planetRef = useRef<SVGGElement>(null);
  const moonRef = useRef<SVGGElement>(null);
  const starRefs = useRef<(SVGCircleElement | null)[]>([]);
  const shootRef = useRef<SVGGElement>(null);
  const lucyRef = useRef<SVGGElement>(null);
  const constRef = useRef<SVGGElement>(null);
  const astroRef = useRef<SVGGElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);

  const layoutRef = useRef<Layout | null>(null);
  const tipKindRef = useRef<Tip>(null);
  const issPosRef = useRef<Point | null>(null);
  const namesRef = useRef<readonly string[]>(NO_NAMES);
  useEffect(() => {
    let live = true;
    Promise.resolve(agentNames).then(
      (names) => {
        if (live) namesRef.current = names;
      },
      () => {}, // the burst falls back to "your agent"
    );
    return () => {
      live = false;
    };
  }, [agentNames]);
  const randomRef = useRef(random);
  randomRef.current = random;

  // Measure after load + idle, then keep the layout in step with the hero's size and copy.
  useEffect(() => {
    const root = rootRef.current;
    const hero = root?.parentElement;
    if (!root || !hero) return;
    const mqReduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const phone = window.innerWidth < 768 || window.matchMedia("(pointer: coarse)").matches;
    let ro: ResizeObserver | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      const next = measure(hero, phone);
      layoutRef.current = next;
      setLayout(next);
    };
    const cancel = whenIdleAfterLoad(() => {
      if (!greeted) {
        greeted = true;
        greetConsole();
      }
      setReduced(mqReduce.matches);
      setVisitor(!mqReduce.matches && rollRareVisitor(randomRef.current, visitorChance));
      update();
      ro = new ResizeObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(update, 150);
      });
      ro.observe(hero);
      const content = hero.querySelector("[data-hero-content]");
      if (content) ro.observe(content);
    });
    return () => {
      cancel();
      ro?.disconnect();
      clearTimeout(timer);
    };
  }, [visitorChance]);

  // Tap elsewhere closes a tooltip opened by tap.
  useEffect(() => {
    if (!tip.kind) return;
    const close = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (t?.closest?.("[data-scene-hit]")) return;
      tipKindRef.current = null;
      setTip((s) => ({ ...s, kind: null }));
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [tip.kind]);

  // The animation loop (not under reduced motion). It reads the latest layout from a ref, so a
  // re-measure (resize, the ask box growing) never restarts the scene.
  const hasLayout = layout !== null;
  useEffect(() => {
    const root = rootRef.current;
    const hero = root?.parentElement;
    const first = layoutRef.current;
    if (!root || !hero || !hasLayout || !first || reduced) return;
    const rng = () => randomRef.current();
    const phone = first.geo.phone;
    const fine = !phone && window.matchMedia("(pointer: fine)").matches;

    let raf = 0;
    let last = 0;
    let prev = 0;
    let t = 0; // scene time: advances only while running
    let visible = document.visibilityState === "visible";
    let onScreen = true;
    let nextLaunch = 2_500 + rng() * 4_000;
    let pendingDouble: number | null = null;
    let nextShoot = nextShootingStarDelay(rng) * 0.5;
    let shootStart = -1;
    let shootFrom: Point = { x: 0, y: 0 };
    let shootTo: Point = { x: 0, y: 0 };
    let burstAt: number | null = null;
    const flights: (Flight | null)[] = Array.from({ length: ROCKET_SLOTS }, () => null);
    const pointer = { x: -1e4, y: -1e4, active: false };
    const parallax = { x: 0, y: 0 };
    let dwell = 0;
    let glow = 0;

    const launch = (slot: number, path: FlightPath, label: string | null) => {
      const shape = SHAPES[Math.floor(rng() * SHAPES.length)] ?? SHAPES[0];
      flights[slot] = { path, start: t, shape, label, puff: 0, lastPuff: -1e9, puffBirth: Array(PUFFS).fill(-1e9) };
      rocketUseRefs.current[slot]?.setAttribute("href", `#${shape}`);
      const lbl = labelRefs.current[slot];
      if (lbl) lbl.textContent = label ?? "";
    };
    const pickPath = (): FlightPath | null => {
      const paths = layoutRef.current?.paths ?? [];
      return paths.length ? (paths[Math.floor(rng() * paths.length)] ?? null) : null;
    };
    const freeRegular = () => (flights[0] ? (flights[1] ? -1 : 1) : 0);

    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.altKey || e.ctrlKey || e.metaKey || isEditable(e.target)) return;
      if (konami.push(e.key)) burstAt = t;
    };
    const toLocal = (e: PointerEvent) => {
      const r = hero.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const p = toLocal(e);
      pointer.x = p.x;
      pointer.y = p.y;
      pointer.active = true;
    };
    const onLeave = () => {
      pointer.active = false;
      pointer.x = pointer.y = -1e4;
    };
    const onDown = (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      const p = toLocal(e);
      pointer.x = p.x;
      pointer.y = p.y;
      pointer.active = true;
    };

    const draw = () => {
      const L = layoutRef.current;
      if (!L) return;
      const { geo } = L;

      // Regular launches, the occasional double, and the Konami burst.
      if (t >= nextLaunch) {
        const slot = freeRegular();
        const path = pickPath();
        if (slot >= 0 && path) {
          launch(slot, path, null);
          if (rng() < DOUBLE_LAUNCH_CHANCE) pendingDouble = t + 1_200 + rng() * 1_500;
        }
        nextLaunch = t + nextLaunchDelay(rng, phone);
      }
      if (pendingDouble !== null && t >= pendingDouble) {
        const slot = freeRegular();
        const path = pickPath();
        if (slot >= 0 && path) launch(slot, path, null);
        pendingDouble = null;
      }
      if (burstAt !== null && L.paths.length) {
        const labels = burstLabels(namesRef.current);
        // Spread the burst over the launch sites, a quarter second apart.
        labels.forEach((label, i) => {
          const path = L.paths[Math.round((i * (L.paths.length - 1)) / Math.max(1, labels.length - 1))] ?? L.paths[0]!;
          launch(2 + i, path, label);
          const f = flights[2 + i];
          if (f) f.start = t + i * 260;
        });
        burstAt = null;
      }

      // Rockets and their exhaust.
      for (let s = 0; s < ROCKET_SLOTS; s++) {
        const f = flights[s];
        const g = rocketRefs.current[s];
        const puffs = puffRefs.current[s] ?? [];
        if (!g) continue;
        if (!f) {
          g.style.opacity = "0";
          continue;
        }
        const age = t - f.start;
        const p = age / ROCKET_FLIGHT_MS;
        if (p < 0) {
          g.style.opacity = "0";
          continue;
        }
        const done = p >= 1 && puffs.every((_, i) => t - (f.puffBirth[i] ?? 0) > PUFF_LIFE_MS);
        if (done) {
          flights[s] = null;
          g.style.opacity = "0";
          puffs.forEach((c) => c && (c.style.opacity = "0"));
          continue;
        }
        const k = Math.min(1, p);
        const eased = k * k * (0.55 + 0.45 * k) + k * 0.25 * (1 - k); // slow lift-off, then faster
        const pos = bezier(f.path, Math.min(1, eased));
        const head = bezierHeading(f.path, Math.min(0.999, Math.max(0.001, eased)));
        const alpha = p >= 1 ? 0 : Math.min(1, p / 0.06) * (p > 0.7 ? Math.max(0, (1 - p) / 0.3) : 1);
        g.style.opacity = alpha.toFixed(3);
        g.style.transform = `translate(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px)`;
        const rot = rocketRotRefs.current[s];
        if (rot) rot.style.transform = `rotate(${head.toFixed(1)}deg)`;
        if (p < 0.9 && t - f.lastPuff >= PUFF_EVERY_MS) {
          f.lastPuff = t;
          f.puffBirth[f.puff] = t;
          const c = puffs[f.puff];
          if (c) c.dataset.x = `${pos.x.toFixed(1)},${pos.y.toFixed(1)}`;
          f.puff = (f.puff + 1) % PUFFS;
        }
        puffs.forEach((c, i) => {
          if (!c) return;
          const a = t - (f.puffBirth[i] ?? -1e9);
          if (a > PUFF_LIFE_MS || a < 0) {
            c.style.opacity = "0";
            return;
          }
          const [x, y] = (c.dataset.x ?? "0,0").split(",");
          const life = a / PUFF_LIFE_MS;
          c.style.opacity = (0.55 * (1 - life) * Math.min(1, alpha + 0.4)).toFixed(3);
          c.style.transform = `translate(${x}px, ${y}px) scale(${(1 + life * 2.2).toFixed(2)})`;
        });
      }

      // The ISS: one pass every 45 s, with a slow blink (well under 3 flashes a second).
      const iss = issRef.current;
      if (iss && L.iss) {
        const phase = (t + ISS_PERIOD_MS - 9_000) % ISS_PERIOD_MS;
        if (phase < ISS_PASS_MS) {
          const k = phase / ISS_PASS_MS;
          const x = L.iss.from.x + (L.iss.to.x - L.iss.from.x) * k;
          const y = L.iss.from.y + (L.iss.to.y - L.iss.from.y) * k;
          issPosRef.current = { x, y };
          iss.style.opacity = Math.min(1, k / 0.08, (1 - k) / 0.08).toFixed(3);
          iss.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
          if (issLightRef.current) issLightRef.current.style.opacity = phase % 1_400 < 220 ? "1" : "0.15";
          if (tipKindRef.current === "iss" && tipRef.current) {
            const tp = placeTip({ x, y }, "iss", geo);
            tipRef.current.style.transform = `translate(${Math.round(tp.x)}px, ${Math.round(tp.y)}px)`;
            tipRef.current.style.width = `${tp.w}px`;
            tipRef.current.dataset.compact = tp.compact ? "true" : "";
          }
        } else {
          issPosRef.current = null;
          iss.style.opacity = "0";
          if (tipKindRef.current === "iss") {
            tipKindRef.current = null;
            setTip((s) => ({ ...s, kind: null }));
          }
        }
      }

      // Star twinkle (slow sine on opacity).
      L.stars.forEach((st, i) => {
        const c = starRefs.current[i];
        if (c) c.style.opacity = twinkle(0.9, t, st.phase, st.period).toFixed(3);
      });

      // Shooting star: at most about one a minute, through a clear stretch of sky.
      const shoot = shootRef.current;
      if (shoot) {
        if (shootStart < 0 && t >= nextShoot) {
          const len = phone ? 90 : 150;
          for (let tries = 0; tries < 8; tries++) {
            const from = { x: rng() * geo.width, y: rng() * geo.height * 0.4 };
            const dir = rng() < 0.5 ? -1 : 1;
            const to = { x: from.x + dir * len, y: from.y + len * 0.45 };
            const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
            const ok = [from, mid, to].every((q) => geo.clear.every((c) => !(q.x >= c.left - 8 && q.x <= c.right + 8 && q.y >= c.top - 8 && q.y <= c.bottom + 8)) && q.x > 0 && q.x < geo.width && q.y > 0);
            if (ok) {
              shootStart = t;
              shootFrom = from;
              shootTo = to;
              break;
            }
          }
          nextShoot = t + nextShootingStarDelay(rng);
        }
        if (shootStart >= 0) {
          const k = (t - shootStart) / SHOOT_MS;
          if (k >= 1) {
            shootStart = -1;
            shoot.style.opacity = "0";
          } else {
            const x = shootFrom.x + (shootTo.x - shootFrom.x) * k;
            const y = shootFrom.y + (shootTo.y - shootFrom.y) * k;
            const ang = (Math.atan2(shootTo.y - shootFrom.y, shootTo.x - shootFrom.x) * 180) / Math.PI;
            shoot.style.opacity = (Math.sin(k * Math.PI) * 0.85).toFixed(3);
            shoot.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${ang.toFixed(1)}deg)`;
          }
        }
      }

      // Planet parallax (desktop with a mouse only), eased.
      if (fine && L.planet) {
        const tx = pointer.active ? ((pointer.x / geo.width) * 2 - 1) * -PARALLAX_PX : 0;
        const ty = pointer.active ? ((pointer.y / geo.height) * 2 - 1) * -PARALLAX_PX * 0.6 : 0;
        parallax.x += (tx - parallax.x) * 0.06;
        parallax.y += (ty - parallax.y) * 0.06;
        if (planetRef.current) planetRef.current.style.transform = `translate(${(L.planet.x + parallax.x).toFixed(2)}px, ${(L.planet.y + parallax.y).toFixed(2)}px)`;
        if (moonRef.current) moonRef.current.style.transform = `translate(${(L.planet.x + parallax.x * 1.4).toFixed(2)}px, ${(L.planet.y + parallax.y * 1.4).toFixed(2)}px)`;
      }

      // The other Lucy: drifts a few pixels toward its asteroids over four minutes.
      if (lucyRef.current && L.lucy) {
        const k = (t % 240_000) / 240_000;
        lucyRef.current.style.transform = `translate(${(L.lucy.x - 10 + k * 18).toFixed(2)}px, ${(L.lucy.y + 4 - k * 7).toFixed(2)}px)`;
        lucyRef.current.style.opacity = Math.min(1, k / 0.05, (1 - k) / 0.05).toFixed(3);
      }

      // Hidden constellation: lights up after the pointer rests near it for ~2 s.
      if (constRef.current && L.constellation) {
        const near = pointer.active && Math.hypot(pointer.x - L.constellation.x, pointer.y - L.constellation.y) < CONSTELLATION_RADIUS;
        dwell = near ? dwell + FRAME_MS : 0;
        const target = dwell >= CONSTELLATION_DWELL_MS ? 1 : 0;
        glow += (target - glow) * (target ? 0.06 : 0.03);
        constRef.current.style.setProperty("--glow", glow.toFixed(3));
      }

      // Rare visitor: one slow float across a clear stretch of sky.
      if (astroRef.current && L.visitor) {
        const k = (t - VISITOR_DELAY_MS) / VISITOR_PASS_MS;
        if (k < 0 || k > 1) astroRef.current.style.opacity = "0";
        else {
          const x = L.visitor.from.x + (L.visitor.to.x - L.visitor.from.x) * k;
          const y = L.visitor.from.y + (L.visitor.to.y - L.visitor.from.y) * k + Math.sin(k * Math.PI * 3) * 6;
          astroRef.current.style.opacity = Math.min(0.9, k / 0.06, (1 - k) / 0.06).toFixed(3);
          astroRef.current.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${(k * 200 - 20).toFixed(1)}deg)`;
        }
      }
    };

    const tick = (now: number) => {
      raf = 0;
      if (!visible || !onScreen) return;
      if (now - last >= FRAME_MS - 1) {
        t += Math.min(100, prev ? now - prev : FRAME_MS);
        prev = now;
        last = now;
        draw();
      }
      raf = requestAnimationFrame(tick);
    };
    const play = () => {
      if (!raf && visible && onScreen) {
        prev = 0;
        raf = requestAnimationFrame(tick);
      }
    };
    const onVis = () => {
      visible = document.visibilityState === "visible";
      if (visible) play();
    };
    const io = new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      if (onScreen) play();
    });
    io.observe(hero);
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("keydown", onKey);
    if (fine) {
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
    } else {
      hero.addEventListener("pointerdown", onDown, { passive: true });
      hero.addEventListener("pointerup", onLeave, { passive: true });
      hero.addEventListener("pointercancel", onLeave, { passive: true });
    }
    play();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
      hero.removeEventListener("pointerdown", onDown);
      hero.removeEventListener("pointerup", onLeave);
      hero.removeEventListener("pointercancel", onLeave);
    };
  }, [hasLayout, reduced]);

  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showTip = (kind: Exclude<Tip, null>) => {
    const L = layoutRef.current;
    if (!L) return;
    const at = kind === "iss" ? (issPosRef.current ?? (L.iss ? midpoint(L.iss) : null)) : L.lucy;
    clearTimeout(hideTimer.current);
    if (!at) return;
    tipKindRef.current = kind;
    setTip({ kind, ...at });
  };
  const hideTip = () => {
    clearTimeout(hideTimer.current);
    tipKindRef.current = null;
    setTip((s) => ({ ...s, kind: null }));
  };
  // The ISS keeps moving, so a mouse tooltip lingers a moment after the pointer slips off it.
  const hideTipSoon = () => {
    clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(hideTip, 1_500);
  };
  useEffect(() => () => clearTimeout(hideTimer.current), []);
  const hitProps = (kind: Exclude<Tip, null>) => ({
    "data-scene-hit": kind,
    onPointerEnter: (e: ReactPointerEvent) => {
      if (e.pointerType !== "mouse") return;
      clearTimeout(hideTimer.current);
      showTip(kind);
    },
    onPointerLeave: (e: ReactPointerEvent) => e.pointerType === "mouse" && (kind === "iss" ? hideTipSoon() : hideTip()),
    onPointerDown: (e: ReactPointerEvent) => {
      if (e.pointerType === "mouse") return;
      if (tipKindRef.current === kind) hideTip();
      else showTip(kind);
    },
  });

  const L = layout;
  const still = reduced;
  const issStill = L?.iss ? midpoint(L.iss) : null;
  // The still rocket: the steepest climb, so it reads as a launch.
  const stillPath = L?.paths.reduce<FlightPath | null>((best, p) => (!best || p.p0.y - p.p3.y > best.p0.y - best.p3.y ? p : best), null) ?? null;
  const scale = L?.geo.phone ? 1 : 1.3;

  return (
    <div ref={rootRef} className="hs-scene" aria-hidden="true" data-testid="space-scene" data-still={still ? "true" : undefined} data-ready={L ? "true" : undefined} data-launch-sites={L?.paths.length}>
      {L && (
        <>
          {/* Far layer, behind the globe: stars, planet, moon, the other Lucy, the constellation. */}
          <svg className="hs-scene-far" width={L.geo.width} height={L.geo.height} viewBox={`0 0 ${L.geo.width} ${L.geo.height}`} focusable="false">
            <defs>
              <radialGradient id="hs-planet-fill" cx="35%" cy="32%" r="75%">
                <stop offset="0%" stopColor="#f6d7a7" />
                <stop offset="55%" stopColor="#c98d5a" />
                <stop offset="100%" stopColor="#4a2c1c" />
              </radialGradient>
            </defs>
            {L.stars.map((s, i) => (
              <circle
                key={i}
                ref={(el) => {
                  starRefs.current[i] = el;
                }}
                className="hs-twinkle"
                cx={s.x.toFixed(1)}
                cy={s.y.toFixed(1)}
                r={s.r.toFixed(2)}
                style={{ opacity: still ? 0.75 : twinkle(0.9, 0, s.phase, s.period) }}
              />
            ))}
            {L.planet && (
              <>
                <g ref={planetRef} className="hs-planet" data-testid="scene-planet" style={{ transform: `translate(${L.planet.x}px, ${L.planet.y}px)` }}>
                  <Planet size={L.geo.phone ? 0.65 : 1} />
                </g>
                <g ref={moonRef} style={{ transform: `translate(${L.planet.x}px, ${L.planet.y}px)` }}>
                  <circle cx={L.geo.phone ? 34 : 52} cy={L.geo.phone ? -22 : -34} r={L.geo.phone ? 3 : 4.5} fill="#cbd5e1" opacity="0.55" />
                </g>
              </>
            )}
            {L.lucy && (
              <g
                ref={lucyRef}
                className="hs-lucy"
                data-testid="scene-lucy"
                style={{ transform: `translate(${L.lucy.x}px, ${L.lucy.y}px)` }}
              >
                <Asteroids />
                <g transform="translate(-10 4)">
                  <LucyProbe />
                </g>
                <circle r="22" cx="4" cy="-2" fill="transparent" className="hs-hit" {...hitProps("lucy")} />
              </g>
            )}
            {L.constellation && (
              <g ref={constRef} className="hs-constellation" style={{ transform: `translate(${L.constellation.x}px, ${L.constellation.y}px)` }}>
                {CONSTELLATION_LINES.map(([a, b], i) => {
                  const p = CONSTELLATION_STARS[a]!;
                  const q = CONSTELLATION_STARS[b]!;
                  return <line key={i} className="hs-const-line" x1={p.x} y1={p.y} x2={q.x} y2={q.y} />;
                })}
                {CONSTELLATION_STARS.map((p, i) => (
                  <circle key={i} className="hs-const-star" cx={p.x} cy={p.y} r={1.1} />
                ))}
              </g>
            )}
            <g ref={shootRef} className="hs-shoot" style={{ opacity: 0 }}>
              <line x1={-46} y1={0} x2={0} y2={0} stroke="url(#hs-shoot-fade)" strokeWidth="1.4" strokeLinecap="round" />
              <circle r="1.4" fill="#fff" />
              <defs>
                <linearGradient id="hs-shoot-fade" x1="0" x2="1" y1="0" y2="0">
                  <stop offset="0" stopColor="#fff" stopOpacity="0" />
                  <stop offset="1" stopColor="#fff" stopOpacity="0.9" />
                </linearGradient>
              </defs>
            </g>
          </svg>

          {/* Near layer, over the globe: rockets, the ISS, the rare visitor. */}
          <svg className="hs-scene-near" width={L.geo.width} height={L.geo.height} viewBox={`0 0 ${L.geo.width} ${L.geo.height}`} focusable="false">
            <defs>
              <RocketShapes />
            </defs>
            {!still &&
              Array.from({ length: ROCKET_SLOTS }, (_, s) => (
                <g key={`p${s}`}>
                  {Array.from({ length: PUFFS }, (_, i) => (
                    <circle
                      key={i}
                      ref={(el) => {
                        (puffRefs.current[s] ??= [])[i] = el;
                      }}
                      className="hs-puff"
                      r="2.6"
                      style={{ opacity: 0 }}
                    />
                  ))}
                </g>
              ))}
            {!still &&
              Array.from({ length: ROCKET_SLOTS }, (_, s) => (
                <g
                  key={`r${s}`}
                  ref={(el) => {
                    rocketRefs.current[s] = el;
                  }}
                  className="hs-rocket"
                  style={{ opacity: 0 }}
                >
                  <g
                    ref={(el) => {
                      rocketRotRefs.current[s] = el;
                    }}
                  >
                    <use
                      ref={(el) => {
                        rocketUseRefs.current[s] = el;
                      }}
                      href="#hs-rk-a"
                      transform={`scale(${scale})`}
                    />
                  </g>
                  {s >= 2 && (
                    <text
                      ref={(el) => {
                        labelRefs.current[s] = el;
                      }}
                      className="hs-rocket-label"
                      x="9"
                      y="4"
                    />
                  )}
                </g>
              ))}
            {still && stillPath && <StillRocket path={stillPath} scale={scale} />}
            {L.iss && (
              <g
                ref={issRef}
                className="hs-iss"
                data-testid="scene-iss"
                style={still && issStill ? { transform: `translate(${issStill.x}px, ${issStill.y}px)` } : { opacity: 0 }}
              >
                <g transform={`scale(${L.geo.phone ? 0.9 : 1.35})`}>
                  <IssShape />
                  <circle ref={issLightRef} className="hs-iss-light" cx="0" cy="-5" r="1.3" style={{ opacity: still ? 0.9 : 0.15 }} />
                </g>
                <rect x="-36" y="-22" width="72" height="44" fill="transparent" className="hs-hit" {...hitProps("iss")} />
              </g>
            )}
            {visitor && L.visitor && !still && (
              <g ref={astroRef} className="hs-astro" data-testid="scene-visitor" style={{ opacity: 0 }}>
                <Astronaut />
              </g>
            )}
          </svg>

          <div
            ref={tipRef}
            className="hs-scene-tip"
            data-open={tip.kind ? "true" : undefined}
            data-compact={tip.kind && placeTip(tip, tip.kind, L.geo).compact ? "true" : undefined}
            style={tip.kind ? tipStyle(tip, tip.kind, L.geo) : undefined}
          >
            {tip.kind === "iss" ? ISS_TOOLTIP : tip.kind === "lucy" ? LUCY_TOOLTIP : ""}
          </div>
        </>
      )}
    </div>
  );
}

function midpoint(p: IssPass): Point {
  return { x: (p.from.x + p.to.x) / 2, y: (p.from.y + p.to.y) / 2 };
}

function tipStyle(at: Point, kind: "iss" | "lucy", geo: HeroGeometry): CSSProperties {
  const t = placeTip(at, kind, geo);
  return { transform: `translate(${Math.round(t.x)}px, ${Math.round(t.y)}px)`, width: t.w };
}

function StillRocket({ path, scale }: { path: FlightPath; scale: number }) {
  const pos = bezier(path, STILL_ROCKET_T);
  const head = bezierHeading(path, STILL_ROCKET_T);
  const trail = [0.1, 0.17, 0.24, 0.3].map((k) => bezier(path, k));
  return (
    <g data-testid="scene-still-rocket">
      {trail.map((p, i) => (
        <circle key={i} className="hs-puff" r={2.6 + (3 - i) * 1.4} cx={p.x} cy={p.y} style={{ opacity: 0.1 + i * 0.07 }} />
      ))}
      <g style={{ transform: `translate(${pos.x}px, ${pos.y}px) rotate(${head}deg)` }}>
        <use href="#hs-rk-a" transform={`scale(${scale})`} />
      </g>
    </g>
  );
}

// --- Original, simple silhouettes (no real designs, logos, liveries or flags) ----------------

function RocketShapes() {
  return (
    <>
      {/* A: slim single stage with small fins */}
      <g id="hs-rk-a">
        <path d="M0 -9 C2.4 -6 2.6 -1 2.4 5 L-2.4 5 C-2.6 -1 -2.4 -6 0 -9 Z" fill="#e2e8f0" />
        <path d="M-2.4 2 L-4.4 6.5 L-2.4 5 Z M2.4 2 L4.4 6.5 L2.4 5 Z" fill="#93c5fd" />
        <path d="M-1.3 5.2 L0 10 L1.3 5.2 Z" fill="#fdba74" />
      </g>
      {/* B: stubby capsule on a wider stage */}
      <g id="hs-rk-b">
        <path d="M0 -8 L2 -4 L2 -2 L3 -1 L3 6 L-3 6 L-3 -1 L-2 -2 L-2 -4 Z" fill="#cbd5e1" />
        <rect x="-3" y="0.5" width="6" height="1" fill="#64748b" />
        <path d="M-1.6 6.2 L0 11 L1.6 6.2 Z" fill="#fcd34d" />
      </g>
      {/* C: core with two side boosters */}
      <g id="hs-rk-c">
        <path d="M0 -9 C1.8 -6 2 -2 2 6 L-2 6 C-2 -2 -1.8 -6 0 -9 Z" fill="#f1f5f9" />
        <path d="M-3.6 -1 C-2.6 -2.5 -2.2 -1.5 -2.2 6 L-4.4 6 C-4.4 1 -4.3 -0.2 -3.6 -1 Z M3.6 -1 C2.6 -2.5 2.2 -1.5 2.2 6 L4.4 6 C4.4 1 4.3 -0.2 3.6 -1 Z" fill="#a5b4fc" />
        <path d="M-1 6.2 L0 10.5 L1 6.2 Z M-3.8 6.2 L-3.3 9 L-2.8 6.2 Z M2.8 6.2 L3.3 9 L3.8 6.2 Z" fill="#fdba74" />
      </g>
    </>
  );
}

function IssShape() {
  // Truss across, four pairs of solar arrays, a stack of modules in the middle.
  return (
    <g className="hs-iss-body">
      <rect x="-17" y="-0.6" width="34" height="1.2" fill="#cbd5e1" />
      {[-15, -10, 6, 11].map((x) => (
        <g key={x}>
          <rect x={x} y="-7" width="3.6" height="5.6" fill="#3b5ba8" stroke="#93c5fd" strokeWidth="0.35" />
          <rect x={x} y="1.4" width="3.6" height="5.6" fill="#3b5ba8" stroke="#93c5fd" strokeWidth="0.35" />
        </g>
      ))}
      <rect x="-2.2" y="-3.2" width="4.4" height="6.4" rx="1" fill="#e2e8f0" />
      <rect x="-1.2" y="3.2" width="2.4" height="3" fill="#cbd5e1" />
      <rect x="-4.8" y="-1.3" width="2.4" height="2.6" fill="#e2e8f0" />
      <rect x="2.4" y="-1.3" width="2.4" height="2.6" fill="#e2e8f0" />
    </g>
  );
}

function Planet({ size }: { size: number }) {
  const r = 17 * size;
  return (
    <g>
      {/* back half of the ring, the planet, then the front half over it */}
      <path d={`M${-r * 2} 0 A${r * 2} ${r * 0.5} 0 0 1 ${r * 2} 0`} fill="none" stroke="#e9d5b0" strokeOpacity="0.35" strokeWidth={2.4 * size} transform="rotate(-18)" />
      <circle r={r} fill="url(#hs-planet-fill)" />
      <path d={`M${-r * 2} 0 A${r * 2} ${r * 0.5} 0 0 0 ${r * 2} 0`} fill="none" stroke="#f3e3c3" strokeOpacity="0.7" strokeWidth={2.4 * size} transform="rotate(-18)" />
      <circle r={r} fill="none" stroke="#fff3dc" strokeOpacity="0.18" strokeWidth="1" />
    </g>
  );
}

function Asteroids() {
  return (
    <g fill="#94a3b8" opacity="0.7">
      <circle cx="16" cy="-8" r="1.6" />
      <circle cx="22" cy="-3" r="1.1" />
      <circle cx="19" cy="-13" r="0.9" />
      <circle cx="26" cy="-9" r="1.3" />
      <circle cx="12" cy="-14" r="0.7" />
      <circle cx="24" cy="-15" r="0.8" />
    </g>
  );
}

function LucyProbe() {
  // A tiny generic probe: body and two round solar panels.
  return (
    <g>
      <circle cx="-4.2" cy="0" r="3" fill="#1e3a8a" stroke="#93c5fd" strokeWidth="0.4" />
      <circle cx="4.2" cy="0" r="3" fill="#1e3a8a" stroke="#93c5fd" strokeWidth="0.4" />
      <rect x="-1.3" y="-1.3" width="2.6" height="2.6" fill="#e2e8f0" />
    </g>
  );
}

function Astronaut() {
  return (
    <g>
      <rect x="-4.5" y="-2" width="9" height="10" rx="3" fill="#e2e8f0" />
      <rect x="-3.6" y="0" width="7.2" height="6" rx="1.5" fill="#cbd5e1" />
      <circle cx="0" cy="-5" r="4.4" fill="#f8fafc" />
      <ellipse cx="0.6" cy="-5" rx="2.8" ry="2" fill="#1e293b" />
      <rect x="-7" y="-0.5" width="3" height="6" rx="1.5" fill="#e2e8f0" transform="rotate(-25 -5.5 2.5)" />
      <rect x="4" y="-0.5" width="3" height="6" rx="1.5" fill="#e2e8f0" transform="rotate(25 5.5 2.5)" />
      <rect x="-3.6" y="7.5" width="3" height="5" rx="1.4" fill="#e2e8f0" />
      <rect x="0.6" y="7.5" width="3" height="5" rx="1.4" fill="#e2e8f0" />
    </g>
  );
}
