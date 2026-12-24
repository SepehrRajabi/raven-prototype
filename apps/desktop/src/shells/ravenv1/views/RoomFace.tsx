import { MicOff, MonitorUp, Video } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { api } from "@/lib/api";
import { speakingGlowStyle } from "@/lib/speakingActivity";
import { personStyle } from "@/lib/personColor";
import { cn } from "@/lib/utils";
import { firstName } from "../roomSettings";

export interface FaceSignals {
  speaking?: boolean;
  muted?: boolean;
  camera?: boolean;
  screen?: boolean;
}

const SIZE = {
  sm: { cell: "w-16", face: "h-9 w-9" },
  md: { cell: "w-20", face: "h-11 w-11" },
  lg: { cell: "w-24", face: "h-16 w-16 text-title" },
} as const;

/**
 * One person in a room you are not speaking from: their face, their first name and, where
 * the room shows it outside, what they are doing. Every cell of one size is equally wide,
 * so faces share a top edge and names a baseline.
 */
export function RoomFace({
  id,
  name,
  size = "md",
  dim = false,
  marks = true,
  speaking,
  muted,
  camera,
  screen,
}: {
  id: string;
  name: string;
  size?: keyof typeof SIZE;
  /** Seen through the window: you are not in there. */
  dim?: boolean;
  /** Whether a line is kept under the name for marks, so cells with and without stay level. */
  marks?: boolean;
} & FaceSignals) {
  const words = [speaking ? "speaking" : null, muted ? "muted" : null, camera ? "camera on" : null, screen ? "sharing a screen" : null].filter(Boolean);
  return (
    <div className={cn("flex min-w-0 flex-col items-center", SIZE[size].cell)} title={name}>
      <span
        className={cn("raven-person rounded-full", speaking && "raven-speaking-ring")}
        style={{ ...personStyle(id), ...(speaking ? speakingGlowStyle(0.6, "avatar") : undefined) }}
      >
        <Avatar name={name} person={id} src={api.userAvatarUrl(id)} className={cn(SIZE[size].face, dim && (speaking ? "brightness-90" : "brightness-[0.62] saturate-[0.6]"))} />
      </span>
      <bdi dir="auto" className="mt-1.5 block w-full truncate text-center text-caption text-muted-foreground">
        {firstName(name)}
      </bdi>
      {marks ? (
        <span aria-hidden className="flex h-4 items-center justify-center gap-1 text-muted-foreground">
          {muted ? <MicOff className="h-3.5 w-3.5" /> : null}
          {camera ? <Video className="h-3.5 w-3.5" /> : null}
          {screen ? <MonitorUp className="h-3.5 w-3.5" /> : null}
        </span>
      ) : null}
      {words.length ? <span className="sr-only">{words.join(", ")}</span> : null}
    </div>
  );
}
