/**
 * A critically damped spring: it leaves gently, arrives without overshooting, and can be
 * given a new target at any moment while keeping the speed it has. Solved exactly, so the
 * path is the same at any frame rate.
 */
export interface SpringState {
  position: number;
  velocity: number;
}

/** `omega` is the stiffness in radians per second: about 5.8 / omega seconds to settle. */
export function springStep(state: SpringState, target: number, dt: number, omega: number): SpringState {
  const offset = state.position - target;
  const slope = state.velocity + omega * offset;
  const decay = Math.exp(-omega * dt);
  return {
    position: target + (offset + slope * dt) * decay,
    velocity: (state.velocity - omega * slope * dt) * decay,
  };
}

export function springAtRest(state: SpringState, target: number, distance = 0.3, speed = 8): boolean {
  return Math.abs(state.position - target) < distance && Math.abs(state.velocity) < speed;
}

/** Whether to place things at once instead of moving them. */
export function motionIsInstant(): boolean {
  if (typeof document !== "undefined" && document.hidden) return true;
  return typeof window !== "undefined" && Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);
}

/** The longest step taken for one frame, so a stall is not followed by a leap. */
export const MAX_FRAME_S = 0.034;

/**
 * Calls `step` once a frame until it returns false, then sleeps until `wake`. While asleep
 * nothing is scheduled, so a still picture costs nothing.
 */
export function createFrameLoop(step: (dt: number) => boolean) {
  let frame = 0;
  let last = 0;
  const tick = (now: number) => {
    const dt = last ? Math.min(MAX_FRAME_S, Math.max(0, (now - last) / 1000)) : 1 / 60;
    last = now;
    // Cleared first, so a `wake` from inside `step` does not schedule a second frame.
    frame = -1;
    const more = step(dt);
    if (frame === 0) return; // Stopped from inside the step.
    if (more) frame = requestAnimationFrame(tick);
    else frame = last = 0;
  };
  return {
    wake() {
      if (frame === 0) {
        last = 0;
        frame = requestAnimationFrame(tick);
      }
    },
    stop() {
      if (frame > 0) cancelAnimationFrame(frame);
      frame = last = 0;
    },
    get running() {
      return frame !== 0;
    },
  };
}
