import bedroomManifest from "@/assets/scenes/bedroom/manifest.json";
import bedroomBackdrop from "@/assets/scenes/bedroom/backdrop.webp";
import bedroomForeground from "@/assets/scenes/bedroom/foreground.webp";
import type { SceneManifest } from "./types";

/**
 * The scenes this client ships with. The manifests are written by the render scripts in
 * `tools/scenes/`; the image names in them are replaced here by the bundled files.
 */
const BUILTIN: readonly SceneManifest[] = [
  { ...(bedroomManifest as SceneManifest), backdrop: bedroomBackdrop, foreground: bedroomForeground },
];

const BY_ID = new Map(BUILTIN.map((scene) => [scene.id, scene]));

export const BUILTIN_SCENES = BUILTIN;

/** A scene this client can draw, or undefined for one it doesn't know (a newer Raven's). */
export function builtinScene(id: string | null | undefined) {
  return id ? BY_ID.get(id) : undefined;
}

export const MADE_WITH_LABEL: Record<SceneManifest["madeWith"], string> = {
  people: "Made by people",
  "ai-assisted": "Made with AI help",
  ai: "Made by AI",
};
