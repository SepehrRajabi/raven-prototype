/** What Go to (Ctrl+K) matches and in what order. */

export interface GoToTarget {
  key: string;
  /** Other keys that stand for it, for what you had open lately: a person's direct message. */
  aliases?: readonly string[];
  /** What it answers to, the shown name first. */
  names: readonly string[];
  /** Words that find it too, after every name match: a room's space. */
  also?: readonly string[];
  /** Someone who wrote to you and is waiting. */
  waiting?: boolean;
  unread?: boolean;
  live?: boolean;
  lastAt?: number;
}

/**
 * Text as it is compared: without accents or Arabic marks, the Arabic ya and kaf read as the
 * Persian ones, Persian and Arabic digits as Latin, and a half-space as a space.
 */
export function foldText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u200c\u200d\u200e\u200f]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** 0 when the name, or a word of it, starts with what was typed; 1 when it only contains it. */
export function matchScore(name: string, query: string): 0 | 1 | null {
  const needle = foldText(query);
  if (!needle) return null;
  const hay = foldText(name);
  if (hay.startsWith(needle) || hay.includes(` ${needle}`)) return 0;
  // Persian is typed with and without the half-space: "می‌روم" is found by "میروم".
  const joined = needle.replace(/ /g, "");
  if (hay.includes(needle) || hay.replace(/ /g, "").includes(joined)) return 1;
  return needle.split(" ").every((word) => hay.includes(word)) ? 1 : null;
}

function score(target: GoToTarget, query: string): number | null {
  let best: number | null = null;
  for (const name of target.names) {
    const found = matchScore(name, query);
    if (found !== null && (best === null || found < best)) best = found;
    if (best === 0) return 0;
  }
  if (best !== null) return best;
  return target.also?.some((word) => matchScore(word, query) !== null) ? 2 : null;
}

/**
 * The results, best first. With nothing typed: who wrote to you, what you had open lately,
 * what is live, what has new messages, then the rest by how recently it was used. With
 * words: how well the name matches, and among equals who wrote to you first.
 */
export function rankTargets<T extends GoToTarget>(targets: readonly T[], query: string, recent: readonly string[], limit: number): T[] {
  const byUse = (a: T, b: T) =>
    Number(Boolean(b.waiting)) - Number(Boolean(a.waiting))
    || Number(Boolean(b.live)) - Number(Boolean(a.live))
    || Number(Boolean(b.unread)) - Number(Boolean(a.unread))
    || (b.lastAt ?? 0) - (a.lastAt ?? 0);

  if (!foldText(query)) {
    const place = (target: T) => {
      const found = recent.findIndex((key) => key === target.key || target.aliases?.includes(key));
      return found < 0 ? recent.length : found;
    };
    return [...targets]
      .sort((a, b) =>
        Number(Boolean(b.waiting)) - Number(Boolean(a.waiting))
        || place(a) - place(b)
        || byUse(a, b))
      .slice(0, limit);
  }

  return targets
    .flatMap((target) => {
      const found = score(target, query);
      return found === null ? [] : [{ target, found }];
    })
    .sort((a, b) => a.found - b.found || byUse(a.target, b.target) || a.target.names[0].localeCompare(b.target.names[0]))
    .slice(0, limit)
    .map(({ target }) => target);
}
