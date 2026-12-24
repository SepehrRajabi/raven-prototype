import { useState } from "react";
import { Activity, Expand, Eye, EyeOff, HeadphoneOff, Headphones, Mic, MicOff, MonitorUp, PictureInPicture2, Pin, PinOff, UserMinus } from "lucide-react";
import type { VideoPresentationProfile } from "@/lib/video";
import { cn } from "@/lib/utils";
import { StreamInfo } from "../StreamInfo";
import { personNote } from "../stageState";
import { VolumeForYou } from "../VolumeForYou";
import type { VoiceModeration } from "../VoiceModeration";
import { NoteLine } from "./Face";
import type { StageFace } from "./stageTypes";

/** This listener's own volume for one person's microphone. */
export interface PersonAudio {
  gainDb: number;
  mutedForMe: boolean;
}

export interface PersonAudioActions {
  setVolume: (userId: string, gainDb: number) => Promise<void>;
  setMutedForMe: (userId: string, muted: boolean) => Promise<void>;
}

export interface PersonCardActions {
  watchShare?: () => void;
  keep?: { kept: boolean; toggle: () => void };
  enlarge?: { large: boolean; toggle: () => void };
  pictureInPicture?: { open: boolean; toggle: () => void };
  receiving?: { on: boolean; set: (on: boolean) => void };
  vote?: () => void;
}

/** Everything you can do about one person: what only you hear and see first, what changes the call for them last. */
export function PersonCard({ face, name, audio, audioActions, actions, moderation, presentationProfile, onDone }: {
  face: StageFace;
  name: string;
  audio?: PersonAudio;
  audioActions?: PersonAudioActions;
  actions: PersonCardActions;
  moderation?: VoiceModeration;
  presentationProfile: VideoPresentationProfile;
  onDone: () => void;
}) {
  const { tile, userId } = face;
  const [info, setInfo] = useState(false);
  const note = personNote(tile);
  const moderates = Boolean(moderation) && !tile.isLocal && moderation!.canModerate(userId);
  const after = (action: () => void) => () => {
    onDone();
    action();
  };
  const { watchShare, keep, enlarge, pictureInPicture, receiving, vote } = actions;
  const ownView = watchShare || keep || enlarge || pictureInPicture || receiving || tile.streamId;
  return (
    <div>
      <div className="flex min-w-0 items-baseline gap-2 px-2 pb-1 pt-1">
        <bdi dir="auto" className="min-w-0 truncate text-body font-semibold">{name}</bdi>
        {note ? <NoteLine note={note} /> : null}
      </div>
      {audio && audioActions ? (
        <div className="px-2 pb-2 pt-1">
          <VolumeForYou
            gainDb={audio.gainDb}
            mutedForMe={audio.mutedForMe}
            onVolume={(gainDb) => audioActions.setVolume(userId, gainDb)}
            onMute={(muted) => audioActions.setMutedForMe(userId, muted)}
          />
        </div>
      ) : null}
      {ownView ? (
        <Group first={!audio}>
          {watchShare ? <Row icon={<MonitorUp />} onClick={after(watchShare)}>Watch their screen</Row> : null}
          {keep ? <Row icon={keep.kept ? <PinOff /> : <Pin />} onClick={after(keep.toggle)}>{keep.kept ? "Follow whoever speaks" : "Keep large"}</Row> : null}
          {enlarge ? <Row icon={<Expand />} onClick={after(enlarge.toggle)}>{enlarge.large ? "Close the large picture" : "Show the whole picture"}</Row> : null}
          {pictureInPicture ? <Row icon={<PictureInPicture2 />} onClick={after(pictureInPicture.toggle)}>{pictureInPicture.open ? "Bring back from the window" : "Picture in picture"}</Row> : null}
          {receiving ? <Row icon={receiving.on ? <EyeOff /> : <Eye />} onClick={after(() => receiving.set(!receiving.on))}>{receiving.on ? "Hide their video for me" : "Show their video"}</Row> : null}
          {tile.streamId && tile.receiving ? <Row icon={<Activity />} expanded={info} onClick={() => setInfo((open) => !open)}>Stream info</Row> : null}
          {info && tile.streamId ? <div className="px-2 pb-1 pt-1.5"><StreamInfo streamId={tile.streamId} source={tile.source} presentationProfile={presentationProfile} /></div> : null}
        </Group>
      ) : null}
      {moderates || vote ? (
        <Group first={!audio && !ownView}>
          {moderates ? (
            <>
              <Row icon={tile.serverMuted ? <Mic /> : <MicOff />} onClick={after(() => moderation!.setLimit(userId, { muted: !tile.serverMuted }))}>{tile.serverMuted ? "Unmute for everyone" : "Mute for everyone"}</Row>
              <Row icon={tile.serverDeafened ? <Headphones /> : <HeadphoneOff />} onClick={after(() => moderation!.setLimit(userId, { deafened: !tile.serverDeafened }))}>{tile.serverDeafened ? "Undeafen for everyone" : "Deafen for everyone"}</Row>
            </>
          ) : null}
          {vote ? <Row icon={<UserMinus />} onClick={after(vote)}>Vote to remove from call…</Row> : null}
        </Group>
      ) : null}
    </div>
  );
}

function Group({ first, children }: { first: boolean; children: React.ReactNode }) {
  return <div className={cn("space-y-0.5", !first && "mt-1 border-t border-border pt-1")}>{children}</div>;
}

function Row({ icon, expanded, onClick, children }: { icon: React.ReactNode; expanded?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      onClick={onClick}
      className="flex min-h-8 w-full items-center gap-2.5 rounded-control px-2 py-1.5 text-left text-body transition-colors hover:bg-accent focus-visible:-outline-offset-2 [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
    >
      {icon}
      {children}
    </button>
  );
}
