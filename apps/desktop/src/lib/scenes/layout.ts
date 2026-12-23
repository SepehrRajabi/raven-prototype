import type { SceneManifest, ScenePlace } from "./types";

export interface SceneFigure {
  id: string;
  /** The place they sit in, null while they stand. */
  place: ScenePlace | null;
  x: number;
  y: number;
  scale: number;
  pose: "sit" | "stand";
  facing: "left" | "right" | "front";
  /** Paint order: figures lower in the picture are nearer and drawn later. */
  z: number;
}

/** Gap between people standing at the arrival point, in figure heights. */
const STANDING_GAP = 0.32;

/**
 * Where everyone goes in the picture. A place this client doesn't know, or one someone
 * else already holds, leaves the person standing. People standing spread out from the
 * arrival point in the order they are given, alternating right and left, so nobody
 * covers anyone else.
 */
export function layoutScene(manifest: SceneManifest, people: readonly { id: string; place?: string }[]): SceneFigure[] {
  const places = new Map(manifest.places.map((place) => [place.id, place]));
  const taken = new Set<string>();
  const figures: Omit<SceneFigure, "z">[] = [];
  let standing = 0;
  for (const person of people) {
    const place = person.place ? places.get(person.place) : undefined;
    if (place && !taken.has(place.id)) {
      taken.add(place.id);
      figures.push({ id: person.id, place, x: place.x, y: place.y, scale: place.scale, pose: place.pose, facing: place.facing });
      continue;
    }
    const { x, y, scale } = manifest.arrival;
    const step = Math.ceil(standing / 2) * (standing % 2 === 1 ? 1 : -1);
    standing += 1;
    figures.push({ id: person.id, place: null, x: x + step * STANDING_GAP * scale * manifest.height, y, scale, pose: "stand", facing: "front" });
  }
  const order = [...figures].sort((a, b) => a.y - b.y || a.x - b.x);
  return figures.map((figure) => ({ ...figure, z: order.indexOf(figure) + 1 }));
}

/**
 * The seat "Take a seat" picks: the free place nearest the arrival point, so the choice is
 * the same every time rather than random. Null when every place is taken.
 */
export function nearestFreePlace(manifest: SceneManifest, occupied: Iterable<string>): ScenePlace | null {
  const taken = new Set(occupied);
  const { x, y } = manifest.arrival;
  let best: ScenePlace | null = null;
  let bestDistance = Infinity;
  for (const place of manifest.places) {
    if (taken.has(place.id)) continue;
    const distance = Math.hypot(place.x - x, place.y - y);
    if (distance < bestDistance) {
      best = place;
      bestDistance = distance;
    }
  }
  return best;
}
