/**
 * The value already held when the new one says the same. What the server sends again
 * unchanged then draws nothing again.
 */
export function keepSame<T>(held: T, next: T): T {
  return held === next || JSON.stringify(held) === JSON.stringify(next) ? held : next;
}

/** `keepSame` for each entry, and for the record as a whole. */
export function keepSameEntries<T>(held: Record<string, T>, next: Record<string, T>): Record<string, T> {
  const keys = Object.keys(next);
  let changed = keys.length !== Object.keys(held).length;
  const merged: Record<string, T> = {};
  for (const key of keys) {
    merged[key] = key in held ? keepSame(held[key], next[key]) : next[key];
    if (!(key in held) || merged[key] !== held[key]) changed = true;
  }
  return changed ? merged : held;
}
