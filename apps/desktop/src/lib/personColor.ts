import type { CSSProperties } from "react";

/**
 * A person's own colour: the ground behind their initials and the glow while they talk.
 * It is worked out from their id, so everyone sees the same one, and nothing is stored or
 * sent for it. Hues sit on a fixed wheel of steps that stay apart by eye, and skip the red
 * that `destructive` uses.
 */
const HUES = [18, 34, 48, 72, 104, 142, 164, 184, 202, 220, 240, 262, 284, 306, 326] as const;

export function personHue(id: string): number {
  // FNV-1a: ids that differ in one character land far apart.
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index++) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  // The low bits alone repeat for similar ids; fold the high ones in.
  hash ^= hash >>> 15;
  return HUES[(hash >>> 0) % HUES.length];
}

export function personColor(id: string): string {
  return `${personHue(id)} 62% 68%`;
}

/** Put on an element together with the `raven-person` class. */
export function personStyle(id: string): CSSProperties {
  return { "--person": personColor(id) } as CSSProperties;
}
