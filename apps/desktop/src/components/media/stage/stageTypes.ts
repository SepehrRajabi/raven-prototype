import type { NativeMediaTile } from "../useNativeMediaTiles";

/** A tile as the stage knows it: with what you chose to receive already applied. */
export type StageTile = NativeMediaTile;

/** One person on the stage: their camera tile, which stands for them whether or not it is on. */
export interface StageFace {
  /** The same for the whole call: "me", or their user id. */
  key: string;
  userId: string;
  tile: StageTile;
  /** Their shared screen, if they share one. */
  share?: StageTile;
}

/** What a click, a right-click or a key on a face asks for. The stage decides what it means. */
export interface FaceActions {
  press: (key: string, byKeyboard: boolean) => void;
  openCard: (key: string, byKeyboard: boolean) => void;
  watch: (key: string) => void;
  pointerDown: (key: string, event: React.PointerEvent) => void;
  /** Move a name in Voices. */
  move: (key: string, by: -1 | 1) => void;
}
