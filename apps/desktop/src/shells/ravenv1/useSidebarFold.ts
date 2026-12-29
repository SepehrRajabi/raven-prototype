import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createFrameLoop, motionIsInstant, springAtRest, springStep, type SpringState } from "@/lib/motion/spring";

/** About 0.3 s to settle, most of the way there in half that. */
const FOLD = 30;

/**
 * The sidebar folding to its rail and back. After `startFold`, the next change of `width`
 * moves the first column of `grid` there on a spring instead of at once.
 *
 * The spring and not a CSS transition: pressing the button draws the shell again, which holds
 * up the first frame, and a transition's clock runs on through it. The panel would jump most
 * of the way and creep the rest. It writes the columns straight to the element, so nothing is
 * drawn again by React on the way.
 */
export function useSidebarFold(grid: RefObject<HTMLElement | null>, width: number) {
  const [folding, setFolding] = useState(false);
  const target = useRef(width);
  /** Where the column is while it moves, or null at rest. */
  const at = useRef<SpringState | null>(null);
  const [loop] = useState(() =>
    createFrameLoop((dt) => {
      if (!at.current) return false;
      at.current = springStep(at.current, target.current, dt, FOLD);
      if (springAtRest(at.current, target.current)) {
        finish();
        return false;
      }
      write();
      return true;
    }),
  );

  function write() {
    if (at.current) grid.current?.style.setProperty("grid-template-columns", `${at.current.position}px minmax(0, 1fr)`);
  }
  function finish() {
    at.current = null;
    grid.current?.style.removeProperty("grid-template-columns");
    setFolding(false);
  }

  const startFold = useCallback(() => {
    if (motionIsInstant()) return;
    // Turned back half way, it goes on from where it is, at the speed it has.
    at.current ??= { position: target.current, velocity: 0 };
    setFolding(true);
  }, []);

  /** At its place at once: a drag of the edge takes over. */
  const endFold = useCallback(() => {
    loop.stop();
    finish();
  }, [loop]);

  useLayoutEffect(() => {
    target.current = width;
    if (!at.current) return;
    write();
    loop.wake();
  }, [width, folding, loop]);

  useEffect(() => () => loop.stop(), [loop]);

  return { folding, startFold, endFold };
}
