import { useCallback, useRef, useState } from "react";

/**
 * How wide an element is, for layouts that depend on the room beside the sidebar rather
 * than on the window. 0 until it is measured. The first is the ref to put on the element.
 */
export function useWidth(): [(element: HTMLElement | null) => void, number] {
  const [width, setWidth] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    // Measured before paint, so the first frame is already laid out as it will stay.
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.current.observe(element);
  }, []);
  return [ref, width];
}
