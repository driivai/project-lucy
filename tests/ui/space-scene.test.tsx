// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BURST_SIZE,
  CONSOLE_GREETING,
  FALLBACK_AGENT_LABEL,
  KONAMI_SEQUENCE,
  RARE_VISITOR_CHANCE,
  bezier,
  burstLabels,
  createKonamiDetector,
  greetConsole,
  isClear,
  issPass,
  launchPaths,
  nextLaunchDelay,
  nextShootingStarDelay,
  padRect,
  placeTip,
  rollRareVisitor,
  visitorPass,
  type HeroGeometry,
} from "@/components/hero/spaceSceneModel";

// The hero's space scene: Konami detector (fires once per load), the injectable rare-visitor roll,
// the reduced-motion still scene, the leaderboard-name fallback for the burst labels, and the
// clear-zone rule (nothing passes behind or across the hero copy).

const KEYS = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"];

describe("Konami detector", () => {
  it("fires on ↑ ↑ ↓ ↓ ← → ← → B A, in either letter case", () => {
    const d = createKonamiDetector();
    const results = KEYS.map((k) => d.push(k));
    expect(results.slice(0, -1).every((r) => r === false)).toBe(true);
    expect(results.at(-1)).toBe(true);
    const upper = createKonamiDetector();
    expect(["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "B", "A"].map((k) => upper.push(k)).at(-1)).toBe(true);
  });

  it("matches after a stray or overlapping start (↑ ↑ ↑ …)", () => {
    const d = createKonamiDetector();
    expect(["x", "ArrowUp", ...KEYS].map((k) => d.push(k)).at(-1)).toBe(true);
  });

  it("ignores wrong sequences", () => {
    const d = createKonamiDetector();
    expect([...KEYS.slice(0, -1), "b"].some((k) => d.push(k))).toBe(false);
    expect(["ArrowUp", "ArrowDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "b", "a"].some((k) => d.push(k))).toBe(false);
    expect(d.fired).toBe(false);
  });

  it("fires only once", () => {
    const d = createKonamiDetector();
    expect(KEYS.map((k) => d.push(k)).filter(Boolean)).toHaveLength(1);
    expect(KEYS.map((k) => d.push(k)).filter(Boolean)).toHaveLength(0);
    expect(d.fired).toBe(true);
    expect(KONAMI_SEQUENCE).toHaveLength(10);
  });
});

describe("rare visitor", () => {
  it("is about one in 50 loads by default", () => {
    expect(RARE_VISITOR_CHANCE).toBeCloseTo(0.02);
    expect(rollRareVisitor(() => 0.019)).toBe(true);
    expect(rollRareVisitor(() => 0.02)).toBe(false);
    expect(rollRareVisitor(() => 0.5)).toBe(false);
  });

  it("takes an injected chance and random source", () => {
    expect(rollRareVisitor(() => 0.99, 1)).toBe(true);
    expect(rollRareVisitor(() => 0, 0)).toBe(false);
    expect(rollRareVisitor(() => 0.3, 0.5)).toBe(true);
  });
});

describe("Konami burst labels", () => {
  it("falls back to “your agent” when no agent is ranked", () => {
    expect(burstLabels([])).toEqual(Array(BURST_SIZE).fill(FALLBACK_AGENT_LABEL));
    expect(FALLBACK_AGENT_LABEL).toBe("your agent");
  });

  it("uses ranked names in order and fills the rest with the fallback", () => {
    expect(burstLabels(["alpha", "beta"])).toEqual(["alpha", "beta", "your agent", "your agent", "your agent"]);
    expect(burstLabels(["a", "b", "c", "d", "e", "f"])).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("drops blanks and duplicates and shortens long names", () => {
    const labels = burstLabels(["  ", "alpha", "alpha", "a-really-long-agent-name-here"]);
    expect(labels[0]).toBe("alpha");
    expect(labels[1]).toBe("a-really-long-age…");
    expect(labels[1]!.length).toBe(18);
    expect(labels.slice(2)).toEqual(["your agent", "your agent", "your agent"]);
  });
});

describe("timing", () => {
  it("launches every 20–40 s on desktop and less often on phones", () => {
    expect(nextLaunchDelay(() => 0, false)).toBe(20_000);
    expect(nextLaunchDelay(() => 0.999999, false)).toBeLessThanOrEqual(40_000);
    expect(nextLaunchDelay(() => 0, true)).toBeGreaterThan(nextLaunchDelay(() => 0.999999, false));
  });

  it("shows at most about one shooting star a minute", () => {
    expect(nextShootingStarDelay(() => 0)).toBeGreaterThanOrEqual(60_000);
  });
});

describe("console greeting", () => {
  it("logs the developer greeting, styled", () => {
    const log = vi.fn();
    greetConsole(log);
    expect(CONSOLE_GREETING).toBe("Hello, builder 👋 Agents welcome → /docs/agents");
    const [fmt, ...styles] = log.mock.calls[0] as string[];
    expect(fmt!.replace(/%c/g, "")).toBe(CONSOLE_GREETING);
    expect(styles).toHaveLength(2);
  });
});

describe("clear zone", () => {
  const desktop: HeroGeometry = {
    width: 1440,
    height: 840,
    earthD: 1180,
    earthVisible: 400,
    phone: false,
    clear: [
      { left: 497, top: 78, right: 943, bottom: 290 },
      { left: 457, top: 315, right: 983, bottom: 365 },
      { left: 352, top: 352, right: 1088, bottom: 518 },
      { left: 484, top: 540, right: 956, bottom: 574 },
      { left: 652, top: 598, right: 788, bottom: 642 },
    ].map((r) => padRect(r)),
  };
  const phone: HeroGeometry = {
    width: 412,
    height: 727,
    earthD: 760,
    earthVisible: 280,
    phone: true,
    clear: [
      { left: 57, top: 60, right: 356, bottom: 178 },
      { left: 16, top: 198, right: 396, bottom: 246 },
      { left: 16, top: 282, right: 396, bottom: 516 },
      { left: 16, top: 536, right: 396, bottom: 590 },
    ].map((r) => padRect(r)),
  };

  for (const [name, g] of [
    ["desktop", desktop],
    ["phone", phone],
  ] as const) {
    it(`keeps every flight, the ISS and the visitor off the copy (${name})`, () => {
      const paths = launchPaths(g);
      expect(paths.length).toBeGreaterThan(0);
      for (const p of paths) for (let i = 0; i <= 100; i++) expect(isClear(g, bezier(p, i / 100))).toBe(true);
      for (const pass of [issPass(g), visitorPass(g)]) {
        if (!pass) continue;
        for (let i = 0; i <= 100; i++) {
          const t = i / 100;
          expect(isClear(g, { x: pass.from.x + (pass.to.x - pass.from.x) * t, y: pass.from.y + (pass.to.y - pass.from.y) * t })).toBe(true);
        }
      }
      expect(issPass(g)).not.toBeNull();
    });
  }

  it("puts tooltips beside the object on desktop and in a strip above the copy on phones", () => {
    const overlaps = (g: HeroGeometry, t: { x: number; y: number; w: number }, h: number) =>
      g.clear.some((c) => !(t.x + t.w < c.left || t.x > c.right || t.y + h < c.top || t.y > c.bottom));
    const d = placeTip({ x: 1267, y: 120 }, "lucy", desktop);
    expect(d.compact).toBe(false);
    expect(overlaps(desktop, d, 66)).toBe(false);
    const p = placeTip({ x: 370, y: 25 }, "lucy", phone);
    expect(p).toMatchObject({ compact: true, y: 4 });
    expect(p.w).toBe(phone.width - 12);
  });

  it("flies nothing when the copy fills the hero", () => {
    const full: HeroGeometry = { ...desktop, clear: [{ left: -20, top: -20, right: 1460, bottom: 860 }] };
    expect(launchPaths(full)).toEqual([]);
    expect(issPass(full)).toBeNull();
    expect(visitorPass(full)).toBeNull();
  });
});

// ------------------------------------------------------------------------------------------------
// The component, in jsdom with a measured hero and fake timers.

const HERO = { left: 0, top: 0, width: 1440, height: 840 };
const COPY = { left: 497, top: 78, width: 446, height: 500 };

function domRect(r: { left: number; top: number; width: number; height: number }): DOMRect {
  return { ...r, x: r.left, y: r.top, right: r.left + r.width, bottom: r.top + r.height, toJSON: () => r } as DOMRect;
}

let reducedMotion = false;
let rafCalls = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  reducedMotion = false;
  rafCalls = 0;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((q: string) => ({ matches: q.includes("reduce") ? reducedMotion : q.includes("fine"), media: q, addEventListener: () => {}, removeEventListener: () => {} })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const raf = window.requestAnimationFrame.bind(window);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafCalls++;
    return raf(cb);
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.classList.contains("hs-hero")) return domRect(HERO);
    if (this.hasAttribute("data-copy")) return domRect(COPY);
    return domRect({ left: 0, top: 0, width: 0, height: 0 });
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A fresh module per test: the Konami detector and greeting are once per page load. */
async function loadScene() {
  vi.resetModules();
  return (await import("@/components/hero/SpaceScene")).SpaceScene;
}

async function mount(props: Parameters<Awaited<ReturnType<typeof loadScene>>>[0] = {}) {
  const SpaceScene = await loadScene();
  const view = render(
    <section className="hs-hero">
      <SpaceScene {...props} />
      <div data-hero-content>
        <h1 data-copy>Humans ask.</h1>
      </div>
    </section>,
  );
  await act(async () => {
    vi.advanceTimersByTime(600); // load is complete in jsdom; the idle fallback fires
  });
  return view;
}

const press = (keys: string[], target: EventTarget = window) =>
  act(() => {
    for (const key of keys) target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const burstRockets = (c: HTMLElement) => Array.from(c.querySelectorAll<SVGGElement>(".hs-rocket")).filter((g) => g.querySelector(".hs-rocket-label"));
const flying = (c: HTMLElement) => burstRockets(c).filter((g) => Number(g.style.opacity) > 0);

describe("SpaceScene", () => {
  it("renders nothing until load and idle, then the scene, all aria-hidden", async () => {
    const SpaceScene = await loadScene();
    const { container } = render(
      <section className="hs-hero">
        <SpaceScene />
        <div data-hero-content>
          <h1 data-copy>Humans ask.</h1>
        </div>
      </section>,
    );
    const scene = container.querySelector('[data-testid="space-scene"]')!;
    expect(scene.getAttribute("aria-hidden")).toBe("true");
    expect(scene.children).toHaveLength(0);
    await advance(600);
    expect(scene.getAttribute("data-ready")).toBe("true");
    expect(container.querySelector('[data-testid="scene-planet"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scene-iss"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scene-lucy"]')).not.toBeNull();
    expect(container.querySelectorAll(".hs-rocket")).toHaveLength(2 + BURST_SIZE);
    expect(scene.querySelector("[tabindex], a, button, input")).toBeNull();
    expect(console.log).toHaveBeenCalledTimes(1);
  });

  it("launches the Konami burst with ranked names, once per page load", async () => {
    const { container } = await mount({ agentNames: ["alpha", "beta"] });
    await press(KEYS);
    await advance(1_500);
    expect(flying(container).length).toBeGreaterThan(0);
    expect(burstRockets(container).map((g) => g.querySelector(".hs-rocket-label")!.textContent)).toEqual(["alpha", "beta", "your agent", "your agent", "your agent"]);
    await advance(14_000); // the burst lands and its exhaust fades: back to normal
    expect(flying(container)).toHaveLength(0);
    await press(KEYS);
    await advance(1_500);
    expect(flying(container)).toHaveLength(0);
  });

  it("labels every burst rocket “your agent” when no agent is ranked", async () => {
    const { container } = await mount({ agentNames: [] });
    await press(KEYS);
    await advance(1_500);
    expect(burstRockets(container).map((g) => g.querySelector(".hs-rocket-label")!.textContent)).toEqual(Array(BURST_SIZE).fill("your agent"));
  });

  it("takes the names as a promise from the server render", async () => {
    const { container } = await mount({ agentNames: Promise.resolve(["alpha"]) });
    await press(KEYS);
    await advance(1_500);
    expect(burstRockets(container).map((g) => g.querySelector(".hs-rocket-label")!.textContent)).toEqual(["alpha", "your agent", "your agent", "your agent", "your agent"]);
  });

  it("falls back to “your agent” if the names never arrive", async () => {
    const { container } = await mount({ agentNames: Promise.reject(new Error("db down")) });
    await press(KEYS);
    await advance(1_500);
    expect(burstRockets(container).map((g) => g.querySelector(".hs-rocket-label")!.textContent)).toEqual(Array(BURST_SIZE).fill("your agent"));
  });

  it("ignores the code while someone types in a field", async () => {
    const { container } = await mount();
    const input = document.createElement("input");
    document.body.appendChild(input);
    await press(KEYS, input);
    await advance(1_500);
    expect(flying(container)).toHaveLength(0);
    input.remove();
  });

  it("brings the rare visitor only when the injected roll says so", async () => {
    const yes = await mount({ visitorChance: 1 });
    expect(yes.container.querySelector('[data-testid="scene-visitor"]')).not.toBeNull();
    cleanup();
    const no = await mount({ visitorChance: 0 });
    expect(no.container.querySelector('[data-testid="scene-visitor"]')).toBeNull();
    cleanup();
    const injected = await mount({ random: () => 0.01 });
    expect(injected.container.querySelector('[data-testid="scene-visitor"]')).not.toBeNull();
  });

  it("shows a still scene under reduced motion: no loop, no burst, no visitor", async () => {
    reducedMotion = true;
    const { container } = await mount({ agentNames: ["alpha"], visitorChance: 1 });
    const scene = container.querySelector('[data-testid="space-scene"]')!;
    expect(scene.getAttribute("data-still")).toBe("true");
    expect(container.querySelector('[data-testid="scene-planet"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="scene-iss"]')).not.toBeNull();
    expect((container.querySelector('[data-testid="scene-iss"]') as SVGGElement).style.transform).toMatch(/translate/);
    expect(container.querySelectorAll(".hs-twinkle").length).toBeGreaterThan(0);
    expect(container.querySelectorAll('[data-testid="scene-still-rocket"]')).toHaveLength(1);
    expect(container.querySelectorAll(".hs-rocket")).toHaveLength(0);
    expect(container.querySelector('[data-testid="scene-visitor"]')).toBeNull();
    rafCalls = 0;
    await press(KEYS);
    await advance(5_000);
    expect(rafCalls).toBe(0);
    expect(container.querySelector(".hs-rocket-label")).toBeNull();
  });
});
