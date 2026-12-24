import { useEffect, useRef, useState } from "react";

/** A cough does not take the picture: someone has to have been talking this long. */
export const FOCUS_AFTER_MS = 500;
/** And the picture stays with whoever has it for at least this long. */
export const FOCUS_HOLD_MS = 1200;

/** Who is large in Close-up. `retryIn` says when to look again, or null if only a change matters. */
export function chooseFocus({
  current,
  changedAt,
  kept,
  people,
  self,
  speakingSince,
  now,
}: {
  current: string | null;
  changedAt: number;
  /** The person the viewer clicked to keep there. */
  kept: string | null;
  people: readonly string[];
  self: string | null;
  speakingSince: ReadonlyMap<string, number>;
  now: number;
}): { key: string | null; retryIn: number | null } {
  if (kept && people.includes(kept)) return { key: kept, retryIn: null };
  const others = people.filter((key) => key !== self);
  if (!current || !people.includes(current)) {
    return { key: others.find((key) => speakingSince.has(key)) ?? others[0] ?? people[0] ?? null, retryIn: null };
  }
  if (current === self && others.length) return { key: others.find((key) => speakingSince.has(key)) ?? others[0], retryIn: null };
  if (speakingSince.has(current)) return { key: current, retryIn: null };
  const next = others
    .filter((key) => key !== current && speakingSince.has(key))
    .sort((a, b) => speakingSince.get(a)! - speakingSince.get(b)!)[0];
  if (!next) return { key: current, retryIn: null };
  const wait = Math.max(FOCUS_AFTER_MS - (now - speakingSince.get(next)!), FOCUS_HOLD_MS - (now - changedAt));
  return wait > 0 ? { key: current, retryIn: wait } : { key: next, retryIn: null };
}

/** `chooseFocus`, looked at again when people, voices or the clock say so. */
export function useCloseUpFocus({ active, people, speaking, self, kept }: { active: boolean; people: readonly string[]; speaking: ReadonlySet<string>; self: string | null; kept: string | null }) {
  const [focus, setFocus] = useState<{ key: string | null; changedAt: number }>({ key: null, changedAt: 0 });
  const [look, setLook] = useState(0);
  const since = useRef(new Map<string, number>());
  const now = Date.now();
  for (const key of since.current.keys()) if (!speaking.has(key)) since.current.delete(key);
  for (const key of speaking) if (!since.current.has(key)) since.current.set(key, now);

  const next = active
    ? chooseFocus({ current: focus.key, changedAt: focus.changedAt, kept, people, self, speakingSince: since.current, now })
    : { key: null, retryIn: null };
  if (next.key !== focus.key) setFocus({ key: next.key, changedAt: now });

  const retryIn = next.retryIn;
  useEffect(() => {
    if (retryIn === null) return;
    const timer = window.setTimeout(() => setLook((value) => value + 1), retryIn + 10);
    return () => window.clearTimeout(timer);
  }, [look, retryIn]);
  return next.key;
}
