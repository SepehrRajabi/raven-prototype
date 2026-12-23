/**
 * A scene draws a voice room as a place: a still picture, with people as line figures
 * standing in it or sitting in its places. Positions are in the picture's own pixels, so
 * a manifest written by the render script matches its images exactly.
 */
export interface SceneManifest {
  id: string;
  name: string;
  /** Shown beside the scene picker, so people know how the picture was made. */
  madeWith: "people" | "ai-assisted" | "ai";
  credits: string;
  width: number;
  height: number;
  backdrop: string;
  /** Drawn in front of the figures (alpha), for things that stand before a seat. */
  foreground?: string;
  places: ScenePlace[];
  /** Where people stand when they haven't sat down. */
  arrival: { x: number; y: number; scale: number };
}

export interface ScenePlace {
  id: string;
  /** Reads after "on" or "in": "the armchair". */
  label: string;
  /** Where the figure's feet (standing) or hips (sitting) go. */
  x: number;
  y: number;
  /** Figure height as a fraction of the picture's height. */
  scale: number;
  pose: "sit" | "stand";
  facing: "left" | "right" | "front";
}

/** A scene as the call stage draws it, with what the viewer can do in it. */
export interface StageScene {
  manifest: SceneManifest;
  /** Where each person sits, by user id. Missing means standing. */
  places: ReadonlyMap<string, string>;
  sit: (placeId: string) => void;
  stand: () => void;
  /** Why the last move didn't work, shown under the room until the next one. */
  note: string;
  showTiles: () => void;
}
