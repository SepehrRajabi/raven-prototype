import { useEffect, useState } from "react";

const lifts = new Map<string, number>();

/**
 * How far to raise a letter, in ems, so that its ink and not its line sits in the middle of
 * the circle. Persian letters need it: ن and ع hang below the line, آ and ک stand on it.
 */
export function useInitialLift(letter: string | null, element: { readonly current: Element | null }) {
  const [lift, setLift] = useState(() => (letter ? lifts.get(letter) ?? 0 : 0));
  useEffect(() => {
    if (!letter || !element.current) return setLift(0);
    const known = lifts.get(letter);
    if (known !== undefined) return setLift(known);
    let live = true;
    const font = `600 100px ${getComputedStyle(element.current).fontFamily}`;
    void document.fonts.load(font, letter).catch(() => undefined).then(() => {
      const context = document.createElement("canvas").getContext("2d");
      if (!context) return;
      context.font = font;
      const ink = context.measureText(letter);
      const below = (ink.fontBoundingBoxAscent - ink.fontBoundingBoxDescent - (ink.actualBoundingBoxAscent - ink.actualBoundingBoxDescent)) / 200;
      const next = Number.isFinite(below) ? Math.round(Math.max(-0.4, Math.min(0.4, below)) * 1000) / 1000 : 0;
      lifts.set(letter, next);
      if (live) setLift(next);
    });
    return () => { live = false; };
  }, [element, letter]);
  return lift;
}
