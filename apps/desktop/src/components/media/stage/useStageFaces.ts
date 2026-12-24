import { useRef } from "react";
import { stripSidecarIdentity } from "@/lib/mediaIdentity";
import type { StageFace, StageTile } from "./stageTypes";

/** Whether two tiles would be drawn the same. How loud someone is does not count: the engine follows that. */
export function sameTile(a: StageTile | undefined, b: StageTile | undefined) {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof StageTile)[]);
  keys.delete("speakingIntensity");
  return [...keys].every((key) => {
    const left = a[key];
    const right = b[key];
    return Array.isArray(left) && Array.isArray(right) ? JSON.stringify(left) === JSON.stringify(right) : Object.is(left, right);
  });
}

/**
 * One face per person, in the order they came. Someone already here keeps their place in
 * the list when the engine lists people differently, and their face stays the same object
 * until something about them changes.
 */
export function stageFaces(previous: readonly StageFace[], tiles: readonly StageTile[]): StageFace[] {
  const faces = new Map<string, StageFace>();
  const keyByParticipant = new Map<string, string>();
  for (const tile of tiles) {
    if (tile.source !== "camera") continue;
    const userId = stripSidecarIdentity(tile.participantId);
    const wanted = tile.isLocal ? "me" : userId;
    // The same person twice (another device) is two faces.
    const key = faces.has(wanted) ? tile.participantId : wanted;
    keyByParticipant.set(tile.participantId, key);
    faces.set(key, { key, userId, tile });
  }
  for (const tile of tiles) {
    if (tile.source !== "screenshare") continue;
    const face = faces.get(keyByParticipant.get(tile.participantId) ?? "");
    if (face) face.share = tile;
  }
  const before = new Map(previous.map((face, index) => [face.key, { face, index }]));
  const next = [...faces.values()]
    .map((face) => {
      const old = before.get(face.key)?.face;
      return old && old.userId === face.userId && sameTile(old.tile, face.tile) && sameTile(old.share, face.share) ? old : face;
    })
    .sort((a, b) => (before.get(a.key)?.index ?? Infinity) - (before.get(b.key)?.index ?? Infinity) || 0);
  return next.length === previous.length && next.every((face, index) => face === previous[index]) ? previous as StageFace[] : next;
}

export function useStageFaces(tiles: readonly StageTile[]) {
  const seen = useRef<StageFace[]>([]);
  seen.current = stageFaces(seen.current, tiles);
  return seen.current;
}
