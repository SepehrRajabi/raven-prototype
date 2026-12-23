/** Figures are drawn in this frame: a standing person is 200 units tall, feet at the bottom. */
export const FRAME_WIDTH = 120;
export const STAND_HEIGHT = 200;
/** A seated figure is cropped below the feet, so its name sits right under them. */
export const SIT_HEIGHT = 162;
export const HIPS = 110;

/** How tall the drawn box is for a pose, as a share of a standing person's height. */
export function figureBoxShare(pose: "sit" | "stand") {
  return (pose === "stand" ? STAND_HEIGHT : SIT_HEIGHT) / STAND_HEIGHT;
}

/** Where the figure's anchor (feet standing, hips seated) is, as a share of its box height. */
export function figureAnchorShare(pose: "sit" | "stand") {
  return pose === "stand" ? 1 : HIPS / SIT_HEIGHT;
}

export const FIGURE_ASPECT = FRAME_WIDTH / STAND_HEIGHT;
