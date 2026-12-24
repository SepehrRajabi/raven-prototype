import { useCallback, useState } from "react";

/**
 * The order someone gave the names in Voices. It belongs to that person: it is kept on
 * this device for each room and is never sent, so nobody learns who was put first.
 */
const KEY_PREFIX = "raven.voices.order.";

/** People in the reader's order. Anyone they have not placed comes last, in the order they came. */
export function applyOrder(order: readonly string[] | null, keys: readonly string[]): string[] {
  if (!order?.length) return [...keys];
  const rank = new Map(order.map((key, index) => [key, index]));
  return [...keys].sort((a, b) => (rank.get(a) ?? Infinity) - (rank.get(b) ?? Infinity) || keys.indexOf(a) - keys.indexOf(b));
}

/**
 * Put one person at `index` among those present. People who are away from the room keep
 * their place in the stored order, so they come back to it.
 */
export function moveTo(order: readonly string[] | null, keys: readonly string[], key: string, index: number): string[] {
  if (!keys.includes(key)) return [...(order ?? [])];
  const present = applyOrder(order, keys).filter((other) => other !== key);
  present.splice(Math.max(0, Math.min(present.length, index)), 0, key);
  const inRoom = new Set(keys);
  const queue = [...present];
  const kept = (order ?? []).map((other) => (inRoom.has(other) ? queue.shift()! : other));
  return [...kept, ...queue];
}

function read(roomId: string): string[] | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY_PREFIX + roomId) ?? "null");
    return Array.isArray(value) && value.length > 0 && value.every((key) => typeof key === "string") ? value : null;
  } catch {
    return null;
  }
}

function write(roomId: string, order: readonly string[] | null) {
  try {
    if (order) localStorage.setItem(KEY_PREFIX + roomId, JSON.stringify(order));
    else localStorage.removeItem(KEY_PREFIX + roomId);
  } catch {
    // Storage can be full or blocked. The order still holds until the call view closes.
  }
}

/** The order for this room, and a way to change it. Null means nobody was moved. */
export function useVoiceOrder(roomId: string) {
  const [state, setState] = useState(() => ({ roomId, order: read(roomId) }));
  const current = state.roomId === roomId ? state : { roomId, order: read(roomId) };
  if (current !== state) setState(current);
  const setOrder = useCallback((order: string[] | null) => {
    write(roomId, order);
    setState({ roomId, order });
  }, [roomId]);
  return [current.order, setOrder] as const;
}
