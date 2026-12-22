// Space scene around the landing-hero globe: pure logic (no DOM), unit tested in
// tests/ui/space-scene.test.ts. The component that draws it is SpaceScene.tsx.
//
// Coordinates are CSS pixels relative to the hero's top-left corner. The layout keeps every
// moving or interactive thing out of the "clear zone": the hero copy, ask box and buttons,
// given as a list of padded rectangles.

export type Point = { x: number; y: number };
export type Rect = { left: number; top: number; right: number; bottom: number };

/** Random source, injectable for tests. Returns a number in [0, 1). */
export type Rng = () => number;

// ---------------------------------------------------------------------------------------------
// Copy

export const ISS_TOOLTIP = "ISS · orbits Earth every ~92 minutes";
export const LUCY_TOOLTIP = "Lucy — a real NASA mission to Jupiter's Trojan asteroids. Different Lucy, same spirit.";
export const CONSOLE_GREETING_PARTS = ["Hello, builder 👋", "Agents welcome → /docs/agents"] as const;
export const CONSOLE_GREETING = CONSOLE_GREETING_PARTS.join(" ");

/** The developer easter egg: one styled line in the browser console. */
export function greetConsole(log: (...args: string[]) => void = console.log): void {
  log(
    `%c${CONSOLE_GREETING_PARTS[0]}%c ${CONSOLE_GREETING_PARTS[1]}`,
    "color:#60a5fa;font:600 14px ui-monospace,monospace",
    "color:#a3b1cc;font:13px ui-monospace,monospace",
  );
}
export const FALLBACK_AGENT_LABEL = "your agent";

// ---------------------------------------------------------------------------------------------
// Timing

export const FRAME_MS = 1000 / 30; // 30 fps cap, like the globe
export const ISS_PERIOD_MS = 45_000;
export const ISS_PASS_MS = 16_000;
export const ROCKET_FLIGHT_MS = 7_000;
export const BURST_SIZE = 5;
export const LABEL_MAX = 18;

/** Delay before the next regular launch: 20–40 s on desktop, 40–70 s on phones. */
export function nextLaunchDelay(rng: Rng, phone: boolean): number {
  return phone ? 40_000 + rng() * 30_000 : 20_000 + rng() * 20_000;
}

/** Chance that a launch gets a second rocket close behind it ("rarely"). */
export const DOUBLE_LAUNCH_CHANCE = 0.12;

/** Delay before the next shooting star: at most about one a minute. */
export function nextShootingStarDelay(rng: Rng): number {
  return 60_000 + rng() * 60_000;
}

// ---------------------------------------------------------------------------------------------
// Rare visitor

/** About once in 50 page loads. */
export const RARE_VISITOR_CHANCE = 1 / 50;

/** Whether this page load gets the floating astronaut. Both the source and the chance are injectable. */
export function rollRareVisitor(rng: Rng = Math.random, chance: number = RARE_VISITOR_CHANCE): boolean {
  return rng() < chance;
}

// ---------------------------------------------------------------------------------------------
// Konami code

export const KONAMI_SEQUENCE = ["arrowup", "arrowup", "arrowdown", "arrowdown", "arrowleft", "arrowright", "arrowleft", "arrowright", "b", "a"] as const;

export interface KonamiDetector {
  /** Feeds one KeyboardEvent.key. Returns true exactly once: the first time the code completes. */
  push(key: string): boolean;
  readonly fired: boolean;
}

/**
 * Keeps the last ten keys and compares them with the sequence, so overlaps such as
 * ↑ ↑ ↑ ↓ ↓ … still match. Fires once per detector; the scene keeps one per page load.
 */
export function createKonamiDetector(): KonamiDetector {
  const recent: string[] = [];
  let fired = false;
  return {
    push(key: string) {
      if (fired) return false;
      recent.push(key.toLowerCase());
      if (recent.length > KONAMI_SEQUENCE.length) recent.shift();
      if (recent.length === KONAMI_SEQUENCE.length && recent.every((k, i) => k === KONAMI_SEQUENCE[i])) {
        fired = true;
        return true;
      }
      return false;
    },
    get fired() {
      return fired;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Konami burst labels

function shortLabel(name: string): string {
  const n = name.trim().replace(/\s+/g, " ");
  return n.length > LABEL_MAX ? `${n.slice(0, LABEL_MAX - 1)}…` : n;
}

/**
 * One label per burst rocket: ranked agent names in leaderboard order, and "your agent" for every
 * slot no ranked agent fills (all of them when none qualify).
 */
export function burstLabels(rankedNames: readonly string[], size: number = BURST_SIZE): string[] {
  const names = [...new Set(rankedNames.map(shortLabel).filter(Boolean))];
  return Array.from({ length: size }, (_, i) => names[i] ?? FALLBACK_AGENT_LABEL);
}

// ---------------------------------------------------------------------------------------------
// Geometry

export interface HeroGeometry {
  width: number;
  height: number;
  /** Sphere diameter and visible height (the CSS vars --earth-d and --earth-visible). */
  earthD: number;
  earthVisible: number;
  /** Padded rectangles of the hero copy, ask box and buttons. */
  clear: readonly Rect[];
  phone: boolean;
}

export const CLEAR_PAD = 14;

export function padRect(r: Rect, pad: number = CLEAR_PAD): Rect {
  return { left: r.left - pad, top: r.top - pad, right: r.right + pad, bottom: r.bottom + pad };
}

export function inRect(p: Point, r: Rect, margin = 0): boolean {
  return p.x >= r.left - margin && p.x <= r.right + margin && p.y >= r.top - margin && p.y <= r.bottom + margin;
}

/** True when a circle of radius `r` around `p` touches no clear rectangle and lies inside the hero. */
export function isClear(g: Pick<HeroGeometry, "width" | "height" | "clear">, p: Point, r = 0): boolean {
  if (p.x - r < 0 || p.y - r < 0 || p.x + r > g.width || p.y + r > g.height) return false;
  return g.clear.every((c) => !inRect(p, c, r));
}

/** Earth's centre and radius in hero coordinates. */
export function earthCircle(g: HeroGeometry): { cx: number; cy: number; r: number } {
  return { cx: g.width / 2, cy: g.height - g.earthVisible + g.earthD / 2, r: g.earthD / 2 };
}

/** The orbit ellipse, matching .hs-orbit in globals.css (1.08d × 0.2d, rotated −8°). */
export function orbitEllipse(g: HeroGeometry): { cx: number; cy: number; a: number; b: number; rot: number } {
  return {
    cx: g.width / 2,
    cy: g.height - g.earthVisible + g.earthVisible * 0.08 + g.earthD * 0.1,
    a: g.earthD * 0.54,
    b: g.earthD * 0.1,
    rot: (-8 * Math.PI) / 180,
  };
}

function ellipsePoint(e: ReturnType<typeof orbitEllipse>, t: number): { p: Point; tangent: Point } {
  const ex = e.a * Math.cos(t);
  const ey = e.b * Math.sin(t);
  const dx = -e.a * Math.sin(t);
  const dy = e.b * Math.cos(t);
  const c = Math.cos(e.rot);
  const s = Math.sin(e.rot);
  const len = Math.hypot(dx, dy) || 1;
  return {
    p: { x: e.cx + ex * c - ey * s, y: e.cy + ex * s + ey * c },
    tangent: { x: (dx * c - dy * s) / len, y: (dx * s + dy * c) / len },
  };
}

/** A cubic Bézier flight path: lift-off from the limb, curving into the orbit ring. */
export interface FlightPath {
  p0: Point;
  p1: Point;
  p2: Point;
  p3: Point;
}

export function bezier(f: FlightPath, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return { x: a * f.p0.x + b * f.p1.x + c * f.p2.x + d * f.p3.x, y: a * f.p0.y + b * f.p1.y + c * f.p2.y + d * f.p3.y };
}

/** Heading in degrees (0 = up, clockwise) at t. */
export function bezierHeading(f: FlightPath, t: number): number {
  const u = 1 - t;
  const dx = 3 * u * u * (f.p1.x - f.p0.x) + 6 * u * t * (f.p2.x - f.p1.x) + 3 * t * t * (f.p3.x - f.p2.x);
  const dy = 3 * u * u * (f.p1.y - f.p0.y) + 6 * u * t * (f.p2.y - f.p1.y) + 3 * t * t * (f.p3.y - f.p2.y);
  return (Math.atan2(dx, -dy) * 180) / Math.PI;
}

/** Launch sites as angles from the top of the globe (degrees; mirrored for the left side). */
const SITE_ANGLES = [12, 16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56];
/** Ellipse parameters tried for the join point (radians). */
const JOIN_STEPS = 36;

/**
 * Flight paths from the visible limb to the orbit ring that stay out of the clear zone and inside
 * the hero (sampled along the path, with the rocket's size as margin). At most one per launch
 * site: the first join point on the ring, above and outward of the site, that gives a clear path.
 */
export function launchPaths(g: HeroGeometry): FlightPath[] {
  if (g.width <= 0 || g.height <= 0 || g.earthD <= 0) return [];
  const earth = earthCircle(g);
  const orbit = orbitEllipse(g);
  const wrapTop = g.height - g.earthVisible;
  const out: FlightPath[] = [];
  for (const side of [-1, 1]) {
    for (const deg of SITE_ANGLES) {
      const phi = (side * deg * Math.PI) / 180;
      const n = { x: Math.sin(phi), y: -Math.cos(phi) };
      const p0 = { x: earth.cx + earth.r * n.x, y: earth.cy + earth.r * n.y };
      // Launch only from the bright upper part of the visible limb (the bottom 42% fades out).
      if (p0.y < wrapTop || p0.y > wrapTop + g.earthVisible * 0.55 || p0.x < 12 || p0.x > g.width - 12) continue;
      for (let j = 0; j < JOIN_STEPS; j++) {
        const { p: p3, tangent } = ellipsePoint(orbit, (j / JOIN_STEPS) * Math.PI * 2);
        const rise = p0.y - p3.y;
        const reach = (p3.x - p0.x) * side;
        if (rise < 50 || reach < 10 || reach > rise * 2.5) continue;
        // Travel direction along the ring at the join: the way that keeps climbing outward.
        const dir = tangent.x * side - tangent.y >= 0 ? tangent : { x: -tangent.x, y: -tangent.y };
        const climb = Math.min(rise, 240);
        const path: FlightPath = {
          p0,
          p1: { x: p0.x + n.x * climb * 0.55, y: p0.y + n.y * climb * 0.55 },
          p2: { x: p3.x - dir.x * climb * 0.45, y: p3.y - dir.y * climb * 0.45 },
          p3,
        };
        if (clearPath(g, path)) {
          out.push(path);
          break;
        }
      }
    }
  }
  if (out.length >= 2) return out;
  // Phones: the limb sits beside the copy, so launch from the near face of the globe in the
  // strip below the copy, and hop up into the ring there.
  const low = Math.max(0, ...g.clear.map((c) => c.bottom));
  for (const fx of [0.14, 0.86, 0.26, 0.74]) {
    const p0 = { x: g.width * fx, y: g.height - Math.max(26, g.earthVisible * 0.12) };
    if (p0.y - low < 40 || Math.hypot(p0.x - earth.cx, p0.y - earth.cy) > earth.r - 4) continue;
    const side = fx < 0.5 ? -1 : 1;
    for (let j = 0; j < JOIN_STEPS; j++) {
      const { p: p3, tangent } = ellipsePoint(orbit, (j / JOIN_STEPS) * Math.PI * 2);
      const rise = p0.y - p3.y;
      const reach = (p3.x - p0.x) * side;
      if (rise < 24 || reach < 4 || reach > rise * 2.5) continue;
      const dir = tangent.x * side - tangent.y >= 0 ? tangent : { x: -tangent.x, y: -tangent.y };
      const path: FlightPath = {
        p0,
        p1: { x: p0.x, y: p0.y - rise * 0.55 },
        p2: { x: p3.x - dir.x * rise * 0.45, y: p3.y - dir.y * rise * 0.45 },
        p3,
      };
      if (clearPath(g, path)) {
        out.push(path);
        break;
      }
    }
  }
  return out;
}

function clearPath(g: HeroGeometry, path: FlightPath): boolean {
  for (let i = 0; i <= 24; i++) if (!isClear(g, bezier(path, i / 24), 10)) return false;
  return true;
}

/** A straight crossing for the ISS, and where it sits in the still (reduced-motion) scene. */
export interface IssPass {
  from: Point;
  to: Point;
}

/**
 * The ISS crosses the upper sky: along a roomy band above the copy, else across a top corner in a
 * side gutter, else along a narrow band above the copy (phones). Null when nothing fits (it then
 * doesn't fly that page).
 */
export function issPass(g: HeroGeometry): IssPass | null {
  if (g.width <= 0 || g.height <= 0) return null;
  const top = Math.min(g.height, ...g.clear.map((c) => c.top));
  const sample = (p: IssPass, margin = 14) => {
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      if (!isClear(g, { x: p.from.x + (p.to.x - p.from.x) * t, y: p.from.y + (p.to.y - p.from.y) * t }, margin)) return false;
    }
    return true;
  };
  const band = (): IssPass | null => {
    // A shallow climb across the band above the copy, centred in it.
    const y = top / 2;
    const tilt = Math.min(10, top / 2 - 16);
    const p = { from: { x: 18, y: y + tilt }, to: { x: g.width - 18, y: y - tilt } };
    return sample(p, Math.min(14, y - Math.max(0, tilt) - 4)) ? p : null;
  };
  if (top >= 72) {
    const p = band();
    if (p) return p;
  }
  // Corner pass in the wider gutter: from the top edge down toward the outer side.
  const left = Math.min(g.width, ...g.clear.map((c) => c.left));
  const right = g.width - Math.max(0, ...g.clear.map((c) => c.right));
  const gutter = Math.max(left, right);
  if (gutter >= 130) {
    const h = Math.min(g.height * 0.45, 320);
    const p =
      left >= right
        ? { from: { x: left - 18, y: 18 }, to: { x: 18, y: h } }
        : { from: { x: g.width - right + 18, y: 18 }, to: { x: g.width - 18, y: h } };
    if (sample(p)) return p;
  }
  return top >= 40 ? band() : null;
}

/** A slow float for the rare visitor: up through the wider side gutter, or along the top band. */
export function visitorPass(g: HeroGeometry): IssPass | null {
  if (g.width <= 0 || g.height <= 0) return null;
  const ok = (p: IssPass) => {
    for (let i = 0; i <= 30; i++) {
      const t = i / 30;
      if (!isClear(g, { x: p.from.x + (p.to.x - p.from.x) * t, y: p.from.y + (p.to.y - p.from.y) * t }, 16)) return false;
    }
    return true;
  };
  const left = Math.min(g.width, ...g.clear.map((c) => c.left));
  const right = g.width - Math.max(0, ...g.clear.map((c) => c.right));
  const skyBottom = g.height - g.earthVisible * 0.75;
  const candidates: IssPass[] = [];
  if (left >= 90) candidates.push({ from: { x: left * 0.3, y: skyBottom }, to: { x: left * 0.7, y: g.height * 0.12 } });
  if (right >= 90) candidates.push({ from: { x: g.width - right * 0.3, y: skyBottom }, to: { x: g.width - right * 0.7, y: g.height * 0.12 } });
  const top = Math.min(g.height, ...g.clear.map((c) => c.top));
  if (top >= 60) candidates.push({ from: { x: g.width - 20, y: top * 0.6 }, to: { x: 20, y: top * 0.4 } });
  if (right > left) candidates.reverse();
  return candidates.find(ok) ?? null;
}

export interface Placed {
  x: number;
  y: number;
}

/** First candidate (fractions of the hero) whose circle of radius `r` is clear, else null. */
export function placeFirstClear(g: HeroGeometry, candidates: readonly [number, number][], r: number): Placed | null {
  for (const [fx, fy] of candidates) {
    const p = { x: fx * g.width, y: fy * g.height };
    if (isClear(g, p, r)) return p;
  }
  return null;
}

/** Corner spots for the scene's fixed pieces, best first. */
// The last spots are the top corners, for phones, where the copy fills the width.
export const PLANET_SPOTS: [number, number][] = [[0.08, 0.6], [0.1, 0.5], [0.92, 0.58], [0.06, 0.42], [0.94, 0.44], [0.1, 0.035]];
export const LUCY_SPOTS: [number, number][] = [[0.88, 0.14], [0.9, 0.22], [0.12, 0.12], [0.86, 0.3], [0.88, 0.035]];
export const CONSTELLATION_SPOTS: [number, number][] = [[0.14, 0.24], [0.84, 0.36], [0.12, 0.34], [0.9, 0.08]];

/** The logo's `›_` as star offsets (px) from the constellation's centre. */
export const CONSTELLATION_STARS: readonly Point[] = [
  { x: -30, y: -26 },
  { x: -14, y: -9 },
  { x: 2, y: 6 },
  { x: -14, y: 21 },
  { x: -30, y: 37 },
  { x: 14, y: 37 },
  { x: 26, y: 37 },
  { x: 38, y: 37 },
].map((p) => ({ x: p.x - 4, y: p.y - 6 }));

/** Lines between the stars, drawn when the constellation lights up. */
export const CONSTELLATION_LINES: readonly [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [5, 6],
  [6, 7],
];

export const CONSTELLATION_DWELL_MS = 2_000;
export const CONSTELLATION_RADIUS = 70;

/** Twinkling stars outside the clear zone: deterministic per seed so a resize doesn't reshuffle. */
export function twinkleStars(g: HeroGeometry, count: number, seed = 7): { x: number; y: number; r: number; phase: number; period: number }[] {
  let s = seed >>> 0 || 1;
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
  const out: { x: number; y: number; r: number; phase: number; period: number }[] = [];
  const skyBottom = g.height - g.earthVisible * 0.7;
  for (let tries = 0; out.length < count && tries < count * 20; tries++) {
    const p = { x: rand() * g.width, y: rand() * skyBottom };
    const r = 0.6 + rand() * 0.8;
    const phase = rand() * Math.PI * 2;
    const period = 4_000 + rand() * 5_000; // slow: well under 3 flashes a second
    if (isClear(g, p, 4)) out.push({ ...p, r, phase, period });
  }
  return out;
}

/** Star opacity for the slow twinkle. */
export function twinkle(base: number, t: number, phase: number, period: number): number {
  return base * (0.55 + 0.45 * Math.sin((t / period) * Math.PI * 2 + phase));
}

// ---------------------------------------------------------------------------------------------
// Tooltips

const TIP_W = 230;
const TIP_H = { iss: 32, lucy: 66 } as const;

/**
 * Where a tooltip goes: beside the object (below or above, toward the outer edge) where it covers
 * none of the copy; else a compact full-width strip along the top of the hero (phones).
 */
export function placeTip(at: Point, kind: "iss" | "lucy", geo: HeroGeometry): { x: number; y: number; w: number; compact: boolean } {
  const fits = (r: Rect) => r.left >= 4 && r.top >= 4 && r.right <= geo.width - 4 && r.bottom <= geo.height - 4 && geo.clear.every((c) => r.right < c.left || r.left > c.right || r.bottom < c.top || r.top > c.bottom);
  const h = TIP_H[kind];
  const xs = at.x > geo.width / 2 ? [at.x - TIP_W + 20, at.x - 20] : [at.x - 20, at.x - TIP_W + 20];
  for (const y of [at.y + 18, at.y - 18 - h]) {
    for (const x of xs) {
      if (fits({ left: x, top: y, right: x + TIP_W, bottom: y + h })) return { x, y, w: TIP_W, compact: false };
    }
  }
  return { x: 6, y: 4, w: geo.width - 12, compact: true };
}

/** The still frame of a rocket for reduced motion: halfway up its climb. */
export const STILL_ROCKET_T = 0.36;
