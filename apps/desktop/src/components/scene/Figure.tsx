import { FRAME_WIDTH, HIPS, SIT_HEIGHT, STAND_HEIGHT } from "@/lib/scenes/figureFrame";
import { cn } from "@/lib/utils";

/** The line work of the reference: a warm off-white that reads on a dark room. */
const INK = "#efe8dc";

export type FigureGesture = {
  speaking: boolean;
  /** 0 to 1, from `resolveParticipantVoicePresentation`. */
  intensity: number;
  muted: boolean;
  deafened: boolean;
  hand: boolean;
  connecting: boolean;
};

type Point = readonly [number, number];
const SHOULDER: Point = [60, 47];

/** A figure's arm, as a polyline from the shoulder. Gestures stand for states, so no icons are needed. */
function arm(side: 1 | -1, gesture: "rest" | "lap" | "chin" | "ear" | "up"): Point[] {
  const x = (dx: number) => 60 + side * dx;
  switch (gesture) {
    case "up": return [SHOULDER, [x(14), 26], [x(18), 2]];
    case "ear": return [SHOULDER, [x(22), 44], [x(13), 22]];
    case "chin": return [SHOULDER, [x(16), 70], [x(5), 38]];
    case "lap": return [SHOULDER, [x(10), 80], [x(26), 104]];
    default: return [SHOULDER, [x(12), 80], [x(14), 108]];
  }
}

function line(points: Point[]) {
  return points.map(([x, y]) => `${x},${y}`).join(" ");
}

/**
 * A person as a few lines, standing or seated, mirrored for the way they face. The
 * figure's right arm (on the viewer's right when facing front) raises the hand or covers
 * the mouth; both hands go over the ears when they turned their sound off.
 */
export function Figure({ pose, facing, gesture, className }: {
  pose: "sit" | "stand";
  facing: "left" | "right" | "front";
  gesture: FigureGesture;
  className?: string;
}) {
  const side = pose === "sit" && facing !== "front";
  const rest = side ? "lap" : "rest";
  const near = gesture.hand ? "up" : gesture.deafened ? "ear" : gesture.muted ? "chin" : rest;
  const far = gesture.deafened ? "ear" : gesture.muted && gesture.hand ? "chin" : rest;
  const legs: Point[][] = pose === "stand"
    ? [[[60, HIPS], [54, 154], [51, 198]], [[60, HIPS], [66, 154], [69, 198]]]
    : side
      ? [[[60, HIPS], [94, 112], [95, 158]], [[60, HIPS], [90, 116], [88, 160]]]
      : [[[60, HIPS], [46, 126], [45, 160]], [[60, HIPS], [74, 126], [75, 160]]];
  const height = pose === "stand" ? STAND_HEIGHT : SIT_HEIGHT;
  const glow = gesture.speaking ? 0.35 + gesture.intensity * 0.5 : 0;
  return (
    <svg
      viewBox={`0 0 ${FRAME_WIDTH} ${height}`}
      className={cn("block h-full w-full overflow-visible", className)}
      aria-hidden
      style={{
        filter: glow ? `drop-shadow(0 0 ${4 + gesture.intensity * 8}px rgba(255, 196, 128, ${glow.toFixed(2)}))` : undefined,
      }}
    >
      <g
        transform={facing === "left" ? `translate(${FRAME_WIDTH} 0) scale(-1 1)` : undefined}
        fill="none"
        stroke={INK}
        strokeWidth={3.2}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={gesture.connecting ? "6 6" : undefined}
      >
        {legs.map((points, index) => <polyline key={index} points={line(points)} />)}
        <polyline points={line([[60, HIPS], SHOULDER, [60, 38]])} />
        {/* In profile both arms reach toward the knees. */}
        <polyline points={line(arm(side ? 1 : -1, far))} />
        <polyline points={line(arm(1, near))} />
        {/* Speaking lifts the head a little; reduced motion keeps the glow and drops the movement. */}
        <circle
          cx={side ? 63 : 60}
          cy={23}
          r={13}
          className="motion-safe:transition-transform motion-safe:duration-200"
          style={{ transform: gesture.speaking ? "translateY(-3px)" : undefined }}
        />
      </g>
    </svg>
  );
}
