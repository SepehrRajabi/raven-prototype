import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Place, StageLayout } from "./layouts";
import { StageEngine } from "./stageEngine";

const place = (x: number, y: number, r = 40): Place => ({ x, y, r, round: 1, label: "below", nameWidth: 100, compact: false });
const layout = (places: Record<string, Place>, height = 600): StageLayout => ({ mode: "drops", width: 800, height, places: new Map(Object.entries(places)) });

describe("StageEngine and a stage that changes size", () => {
  const globals = globalThis as Record<string, unknown>;
  const saved = { raf: globals.requestAnimationFrame, caf: globals.cancelAnimationFrame, window: globals.window };
  let pending: ((now: number) => void) | null;
  let now: number;
  let engine: StageEngine;

  const frame = () => {
    const run = pending;
    pending = null;
    now += 16;
    run?.(now);
  };
  const at = (key = "ann") => {
    const { x, y } = engine.position(key)!;
    return { x, y };
  };

  beforeEach(() => {
    pending = null;
    now = 1000;
    globals.requestAnimationFrame = (run: (now: number) => void) => {
      pending = run;
      return 1;
    };
    globals.cancelAnimationFrame = () => {
      pending = null;
    };
    globals.window = { clearTimeout: () => undefined, setTimeout: () => 0 };
    engine = new StageEngine();
    engine.attach({ dataset: {} } as unknown as HTMLElement, null);
    engine.setLayout(layout({ ann: place(100, 100) }), { instant: true });
  });
  afterEach(() => {
    globals.requestAnimationFrame = saved.raf;
    globals.cancelAnimationFrame = saved.caf;
    globals.window = saved.window;
  });

  test("with everyone at rest, faces are in their new places at once", () => {
    engine.setLayout(layout({ ann: place(100, 80) }, 540), { resized: true });
    expect(at()).toEqual({ x: 100, y: 80 });
    expect(engine.awake).toBe(false);
  });

  test("a change that also resizes the stage still moves people from where they were", () => {
    engine.setLayout(layout({ ann: place(500, 100) }));
    frame();
    const left = at();
    engine.setLayout(layout({ ann: place(500, 80) }, 540), { resized: true });
    expect(at()).toEqual(left);
    const seen = new Set<number>();
    for (let index = 0; index < 90; index += 1) {
      frame();
      seen.add(at().x);
    }
    expect(seen.size).toBeGreaterThan(20);
    expect(at()).toEqual({ x: 500, y: 80 });
    expect(engine.awake).toBe(false);
  });

  test("a resize on the way moves faces with the stage and keeps the rest of the journey", () => {
    engine.setLayout(layout({ ann: place(500, 100) }));
    for (let index = 0; index < 8; index += 1) frame();
    const before = at();
    expect(before.x).toBeLessThan(500);
    engine.setLayout(layout({ ann: place(560, 100) }), { resized: true });
    expect(at().x).toBeCloseTo(before.x + 60, 6);
    frame();
    expect(at().x).toBeGreaterThan(before.x + 60);
    expect(at().x).toBeLessThan(560);
  });

  test("someone who just arrived appears in the place the resized stage gives them", () => {
    engine.setLayout(layout({ ann: place(100, 100), bo: place(300, 100) }));
    frame();
    engine.setLayout(layout({ ann: place(100, 80), bo: place(300, 80) }, 540), { resized: true });
    expect(at("bo")).toEqual({ x: 300, y: 80 });
  });

  test("a talking person's new layout does not make the next resize slow", () => {
    engine.setLayout(layout({ ann: place(100, 100) }));
    frame();
    engine.setLayout(layout({ ann: place(100, 80) }, 540), { resized: true });
    expect(at()).toEqual({ x: 100, y: 80 });
    expect(engine.awake).toBe(false);
  });
});
