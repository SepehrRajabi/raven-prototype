import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFrameLoop, springAtRest, springStep } from "./spring";

describe("springStep", () => {
  test("arrives without passing the target", () => {
    let state = { position: 100, velocity: 0 };
    let previous = 100;
    for (let i = 0; i < 60; i++) {
      state = springStep(state, 0, 1 / 60, 17);
      expect(state.position).toBeLessThanOrEqual(previous);
      expect(state.position).toBeGreaterThanOrEqual(0);
      previous = state.position;
    }
    expect(springAtRest(state, 0)).toBe(true);
  });

  test("takes the same path at any frame rate", () => {
    const run = (fps: number) => {
      let state = { position: 0, velocity: 40 };
      for (let i = 0; i < fps / 5; i++) state = springStep(state, 200, 1 / fps, 17);
      return state;
    };
    expect(run(60).position).toBeCloseTo(run(240).position, 6);
    expect(run(60).velocity).toBeCloseTo(run(30).velocity, 6);
  });

  test("a new target bends the path without a jump in speed", () => {
    let state = { position: 0, velocity: 0 };
    for (let i = 0; i < 6; i++) state = springStep(state, 100, 1 / 60, 17);
    const after = springStep(state, 160, 1e-6, 17);
    expect(after.velocity).toBeCloseTo(state.velocity, 1);
    expect(after.position).toBeCloseTo(state.position, 2);
  });
});

describe("createFrameLoop", () => {
  const original = { request: globalThis.requestAnimationFrame, cancel: globalThis.cancelAnimationFrame };
  let queue: FrameRequestCallback[] = [];
  beforeEach(() => {
    queue = [];
    globalThis.requestAnimationFrame = (callback) => queue.push(callback);
    globalThis.cancelAnimationFrame = () => { queue = []; };
  });
  afterEach(() => {
    globalThis.requestAnimationFrame = original.request;
    globalThis.cancelAnimationFrame = original.cancel;
  });
  const frame = (now: number) => queue.splice(0).forEach((callback) => callback(now));

  test("sleeps when there is nothing left to move, and wakes again", () => {
    let left = 2;
    const loop = createFrameLoop(() => --left > 0);
    loop.wake();
    loop.wake();
    expect(queue.length).toBe(1);
    frame(16);
    frame(32);
    expect(queue.length).toBe(0);
    expect(loop.running).toBe(false);
    left = 1;
    loop.wake();
    expect(queue.length).toBe(1);
  });

  test("a stall is one short step, and stopping inside a step holds", () => {
    const steps: number[] = [];
    const loop = createFrameLoop((dt) => {
      steps.push(dt);
      if (steps.length === 2) loop.stop();
      return true;
    });
    loop.wake();
    frame(1000);
    frame(9000);
    expect(steps[1]).toBe(0.034);
    expect(queue.length).toBe(0);
    expect(loop.running).toBe(false);
  });
});
