import { Ear, HeadphoneOff, Headphones, Mic, MicOff } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { stripSidecarIdentity } from "@/lib/mediaIdentity";
import { cn } from "@/lib/utils";
import type { NativeMediaTile } from "./useNativeMediaTiles";

/** Server mute and server deafen, as the stage offers them. Absent when you can't use them. */
export type VoiceModeration = {
  canModerate: (userId: string) => boolean;
  setLimit: (userId: string, patch: { muted?: boolean; deafened?: boolean }) => void;
};

/** The person is limited by someone else, so it reads apart from their own mute: a filled chip. */
export function ServerVoiceMark({ person, className }: { person: Pick<NativeMediaTile, "serverMuted" | "serverDeafened">; className?: string }) {
  if (!person.serverMuted && !person.serverDeafened) return null;
  const label = person.serverDeafened ? "Deafened by a moderator" : "Muted by a moderator";
  return (
    <span className={cn("flex items-center justify-center rounded-full bg-destructive-fill text-destructive-foreground", className)} title={label} aria-label={label} role="img">
      {person.serverDeafened ? <HeadphoneOff className="h-3 w-3" /> : <MicOff className="h-3 w-3" />}
    </span>
  );
}

/** Who is here to listen, where others show that they are muted. Quiet: it is how they came in, not a fault. */
export function ListeningMark({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center justify-center text-muted-foreground", className)} title="Listening" aria-label="Listening" role="img">
      <Ear className="h-3.5 w-3.5" />
    </span>
  );
}

export function VoiceModerationItems({ person, moderation }: { person: NativeMediaTile; moderation: VoiceModeration }) {
  const userId = stripSidecarIdentity(person.participantId);
  return (
    <>
      <DropdownMenuItem onSelect={() => moderation.setLimit(userId, { muted: !person.serverMuted })}>
        {person.serverMuted ? <Mic /> : <MicOff />}
        {person.serverMuted ? "Unmute for everyone" : "Mute for everyone"}
      </DropdownMenuItem>
      <DropdownMenuItem onSelect={() => moderation.setLimit(userId, { deafened: !person.serverDeafened })}>
        {person.serverDeafened ? <Headphones /> : <HeadphoneOff />}
        {person.serverDeafened ? "Undeafen for everyone" : "Deafen for everyone"}
      </DropdownMenuItem>
    </>
  );
}
