import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Loader2, Maximize2, Minimize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Tooltip } from "@/components/ui/tooltip";
import type { ParticipantCallState } from "@/lib/callState";
import { cn } from "@/lib/utils";
import type { SelfPreviewMode, VideoMixerState, VideoStreamEndpoint } from "@/lib/video";
import { stripSidecarIdentity } from "@/lib/mediaIdentity";
import { sameSpeakers, type ParticipantVoiceActivityMap } from "@/lib/speakingActivity";
import { pipKey, pipTargetForTile, type PipTarget } from "@/lib/pictureInPicture";
import { othersSpeaking, useYourTurn } from "@/lib/raisedHand";
import type { LocalCallVote } from "@/lib/callVote";
import { isConnecting, type VoicePerson } from "@/lib/callArrivals";
import { useKeepScreenAwake } from "@/lib/useKeepScreenAwake";
import { EMPTY_SATELLITES, type AudioSatellites, type SatelliteActions } from "./audioSatellites";
import { CallVotePill } from "./CallVotePill";
import { useCallView } from "./stage/callView";
import type { PersonAudio, PersonAudioActions, PersonCardActions } from "./stage/PersonCard";
import { SharedScreen } from "./stage/SharedScreen";
import { SharePrompts } from "./stage/SharePrompts";
import { Stage } from "./stage/Stage";
import type { StageFace, StageTile } from "./stage/stageTypes";
import { useStageFaces } from "./stage/useStageFaces";
import { ViewMenu } from "./stage/ViewMenu";
import { useVoiceOrder } from "./stage/voiceOrder";
import { useMotionArmed } from "./stageMotion";
import { newShareKeys, shareOnStage, unseenShares } from "./stageState";
import { useNativeMediaTiles } from "./useNativeMediaTiles";
import { effectiveReceiving, receivingKey, useVideoReceiving } from "./useVideoReceiving";
import type { VoiceModeration } from "./VoiceModeration";

type StagePhase = "idle" | "joining" | "connected" | "leaving" | "error";
type StageCallVote = { vote: LocalCallVote | null; start: (targetUserId: string) => Promise<void>; castBallot: (yes: boolean) => Promise<void> };

const NO_PICTURE_IN_PICTURE: ReadonlySet<string> = new Set();
const NO_SATELLITE_ACTIONS: SatelliteActions = { setVolume: async () => undefined, setMutedForMe: async () => undefined };
/**
 * Shares that show up this soon after the viewer (re)connects were already running: absorb
 * them quietly. The same window keeps people who were already here from moving in.
 */
const SETTLE_MS = 2500;
const NOTICE_MS = 8000;

/**
 * A room while you are in it: who is here, and at most one shared picture. This decides
 * what is received and shown; `Stage` arranges the people. Screens are opt-in: until you
 * choose Watch nothing of a share is downloaded or decoded.
 */
export function LiveMediaStage({
  roomId,
  title,
  subtitle,
  callTime,
  connected,
  phase = connected ? "connected" : "idle",
  audioNotice = "",
  audioNoticeKind = null,
  videoState,
  speakingActivity,
  videoStreamEndpoint,
  selfMediaPreviewMode,
  watchNewShares = false,
  onWatchNewSharesChange,
  headerExtra,
  headerEnd,
  onStopScreenShare,
  onRetryAudio,
  satellites = EMPTY_SATELLITES,
  satelliteActions = NO_SATELLITE_ACTIONS,
  audioOf,
  audioActions,
  roomLabel = "Nest",
  connectedPeerIds = null,
  callStates = null,
  voiceModeration,
  callVote,
  localUserId,
  localDisplayName = "",
  voicePeople,
  voiceReconnecting = false,
  pictureInPictureKeys = NO_PICTURE_IN_PICTURE,
  onOpenPictureInPicture,
  onClosePictureInPicture,
  className,
}: {
  /** Your order in Voices is kept for each room. */
  roomId: string;
  title: string;
  subtitle?: string;
  /** How long you have been here, drawn after the name. */
  callTime?: ReactNode;
  connected: boolean;
  voiceModeration?: VoiceModeration;
  phase?: StagePhase;
  audioNotice?: string;
  audioNoticeKind?: "recovering" | "error" | null;
  videoState: VideoMixerState | null;
  speakingActivity: ParticipantVoiceActivityMap;
  videoStreamEndpoint: VideoStreamEndpoint | null;
  selfMediaPreviewMode: SelfPreviewMode;
  watchNewShares?: boolean;
  onWatchNewSharesChange?: (watch: boolean) => void;
  /** Controls before View, such as the Workshop’s Ports. */
  headerExtra?: ReactNode;
  /** Controls after View, such as Chat. */
  headerEnd?: ReactNode;
  onStopScreenShare?: () => void;
  onRetryAudio?: () => void;
  /** Extra audio sources per person (system audio, an app, a second input). */
  satellites?: AudioSatellites;
  satelliteActions?: SatelliteActions;
  /** This listener's own volume for a person's microphone, while they have one here. */
  audioOf?: (userId: string) => PersonAudio | undefined;
  audioActions?: PersonAudioActions;
  roomLabel?: string;
  /**
   * The people who are really in the call (`connectedPeerIds`). Anyone else the engine
   * lists is drawn as connecting. Null while it is not known: nobody is marked.
   */
  connectedPeerIds?: ReadonlySet<string> | null;
  /** "Back in a bit" and deafened per person, by user id. Null while the server does not share them. */
  callStates?: ReadonlyMap<string, ParticipantCallState> | null;
  callVote?: StageCallVote;
  localUserId?: string;
  /** Your name in this place, shown until the engine lists you. */
  localDisplayName?: string;
  /** The others in the call as the voice side knows them, for while video is not connected. */
  voicePeople?: VoicePerson[];
  /** Your own voice connection is being restored: people may not hear you. */
  voiceReconnecting?: boolean;
  /** Videos in their own window (`pipKey`). */
  pictureInPictureKeys?: ReadonlySet<string>;
  onOpenPictureInPicture?: (target: PipTarget) => void;
  onClosePictureInPicture?: (target: PipTarget) => void;
  className?: string;
}) {
  const stageRef = useRef<HTMLElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const seenSharesRef = useRef<Set<string> | null>(null);
  const settleUntilRef = useRef(0);
  const [view, setView] = useCallView();
  const [order, setOrder] = useVoiceOrder(roomId);
  const [pickedShare, setPickedShare] = useState<string | null>(null);
  const [enlarged, setEnlarged] = useState<string | null>(null);
  const [notice, setNotice] = useState<StageTile | null>(null);
  const [stageFullscreen, setStageFullscreen] = useState(false);
  const [ownPreview, setOwnPreview] = useState(false);
  const [voteTarget, setVoteTarget] = useState<{ id: string; name: string } | null>(null);
  // Levels go straight to the stage's engine; only who is speaking draws anything again.
  const speakersRef = useRef(speakingActivity);
  if (!sameSpeakers(speakersRef.current, speakingActivity)) speakersRef.current = speakingActivity;
  const { tiles: nativeTiles } = useNativeMediaTiles(
    connected ? videoState : null,
    videoStreamEndpoint,
    selfMediaPreviewMode,
    speakersRef.current,
    localDisplayName,
    voicePeople,
  );
  const viewerConnected = connected && Boolean(videoState?.viewerConnected);
  const presentationProfile = videoState?.presentation.profile ?? "balanced";

  const engineDesired = useMemo(() => {
    const desired = new Map<string, boolean>();
    for (const track of videoState?.remoteTracks ?? []) desired.set(receivingKey(track.participantId, track.source), track.desired);
    return desired;
  }, [videoState?.remoteTracks]);
  const readEngineDesired = useCallback((key: string) => engineDesired.get(key), [engineDesired]);
  const { pendingFor, setReceiving } = useVideoReceiving(connected, readEngineDesired);

  const tiles = useMemo<StageTile[]>(() => nativeTiles.map((nativeTile) => {
    const callState = callStates?.get(stripSidecarIdentity(nativeTile.participantId));
    const present = isConnecting(nativeTile.participantId, nativeTile.isLocal, connectedPeerIds)
      ? { ...nativeTile, connecting: true }
      : nativeTile;
    const tile = callState ? { ...present, away: callState.away, deafened: callState.deafened, serverMuted: callState.serverMuted, serverDeafened: callState.serverDeafened, listenOnly: callState.listenOnly, handOrder: callState.handOrder } : present;
    // Without a surface nothing subscribes to your own share, so no frames are made for it.
    if (tile.isLocal) return tile.source === "screenshare" ? { ...tile, receiving: ownPreview } : tile;
    const receiving = effectiveReceiving(tile.receiving, pendingFor(tile.participantId, tile.source));
    return { ...tile, receiving, loading: tile.source === "screenshare" ? receiving && !tile.streamUrl : tile.cameraEnabled && receiving && !tile.streamUrl };
  }), [callStates, connectedPeerIds, nativeTiles, ownPreview, pendingFor]);

  const faces = useStageFaces(tiles);
  const inWindow = useCallback((tile: StageTile) => pictureInPictureKeys.has(pipKey(pipTargetForTile(tile))), [pictureInPictureKeys]);
  const shares = useMemo(() => tiles.filter((tile) => tile.source === "screenshare"), [tiles]);
  // A share that comes back from its window comes back to the stage.
  const windowed = shares.filter(inWindow).map((share) => share.key).join(" ");
  const [windowedBefore, setWindowedBefore] = useState(windowed);
  if (windowed !== windowedBefore) {
    setWindowedBefore(windowed);
    const back = shares.find((share) => share.receiving && !inWindow(share) && windowedBefore.split(" ").includes(share.key));
    if (back) {
      setPickedShare(back.key);
      setEnlarged(null);
    }
  }
  const shareInWindow = (key: string) => shares.some((share) => share.key === key && inWindow(share));
  const shownShareKey = shareOnStage(shares, pickedShare, shareInWindow);
  const enlargedFace = faces.find((face) => face.key === enlarged && face.tile.cameraEnabled && face.tile.receiving && !inWindow(face.tile));
  /** The one picture that has the stage. */
  const onStage = enlargedFace?.tile ?? shares.find((share) => share.key === shownShareKey) ?? null;
  const watchingKey = shares.find((share) => share.key === shownShareKey && !share.isLocal)?.key ?? null;
  useKeepScreenAwake(shares.some((share) => !share.isLocal && share.receiving));

  const firstInLine = tiles.some((tile) => tile.isLocal && tile.source === "camera" && tile.handOrder === 1);
  const yourTurn = useYourTurn(firstInLine, othersSpeaking(speakingActivity, localUserId));
  // Arrivals and departures move only once the room has settled: nobody moves in when you
  // join or when the connection comes back, and leaving yourself is not everyone leaving.
  const armed = useMotionArmed(viewerConnected && phase === "connected", SETTLE_MS);
  const reconnecting = connected && !videoState?.viewerConnected;
  const canFullscreen = typeof document !== "undefined" && document.fullscreenEnabled;

  // ---------- Pictures ----------

  const clearNotice = useCallback(() => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    setNotice(null);
  }, []);
  const watchShare = useCallback((share: StageTile) => {
    setReceiving(share.participantId, share.source, true);
    setPickedShare(share.key);
    setOwnPreview(false);
    setEnlarged(null);
    clearNotice();
  }, [clearNotice, setReceiving]);
  const stopWatching = (share: StageTile) => {
    setReceiving(share.participantId, share.source, false);
    if (inWindow(share)) onClosePictureInPicture?.(pipTargetForTile(share));
  };
  const previewOwn = (on: boolean) => {
    setOwnPreview(on);
    if (!on) return;
    setPickedShare(shares.find((share) => share.isLocal)?.key ?? null);
    setEnlarged(null);
  };

  // One screen has the stage. The one watched before it stops, or it would be decoded unseen.
  useEffect(() => {
    for (const share of unseenShares(shares, shownShareKey, (key) => shares.some((each) => each.key === key && inWindow(each)))) setReceiving(share.participantId, share.source, false);
  }, [inWindow, setReceiving, shares, shownShareKey]);

  const ownShareActive = shares.some((share) => share.isLocal);
  useEffect(() => {
    if (!ownShareActive) setOwnPreview(false);
  }, [ownShareActive]);
  // A camera that was turned off does not take the stage by itself when it comes back.
  const enlargedLost = enlarged !== null && !enlargedFace;
  useEffect(() => {
    if (enlargedLost) setEnlarged(null);
  }, [enlargedLost]);

  // Shares that start while you are here: watched, if you asked for that and nothing else has
  // the stage; else named at the top, if the prompt below is taken by the one you watch.
  // Shares already running when you join or reconnect are absorbed.
  useEffect(() => {
    if (!viewerConnected) {
      settleUntilRef.current = 0;
      return;
    }
    const now = Date.now();
    if (settleUntilRef.current === 0) settleUntilRef.current = now + SETTLE_MS;
    const remote = shares.filter((share) => !share.isLocal);
    const keys = remote.map((share) => share.key);
    const fresh = now < settleUntilRef.current ? [] : newShareKeys(seenSharesRef.current, keys);
    seenSharesRef.current = new Set(keys);
    const latest = remote.find((share) => share.key === fresh[fresh.length - 1]);
    if (!latest || latest.receiving) return;
    if (watchNewShares && !onStage) {
      watchShare(latest);
    } else if (watchingKey) {
      setNotice(latest);
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = window.setTimeout(() => setNotice(null), NOTICE_MS);
    }
  }, [onStage, shares, viewerConnected, watchNewShares, watchShare, watchingKey]);
  const noticeLost = notice !== null && !shares.some((share) => share.key === notice.key && !share.receiving);
  useEffect(() => {
    if (noticeLost) clearNotice();
  }, [clearNotice, noticeLost]);
  useEffect(() => () => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
  }, []);

  useEffect(() => {
    const syncFullscreen = () => setStageFullscreen(document.fullscreenElement === stageRef.current);
    document.addEventListener("fullscreenchange", syncFullscreen);
    return () => document.removeEventListener("fullscreenchange", syncFullscreen);
  }, []);

  // ---------- People ----------

  // A vote needs someone to be about and at least two people to decide it. People still
  // connecting are drawn, not counted.
  const canStartVote = Boolean(callVote) && !callVote?.vote && faces.filter((face) => !face.tile.connecting).length >= 3;
  const cardActions = (face: StageFace): PersonCardActions => {
    const { key, tile, share, userId } = face;
    const window = inWindow(tile);
    const playing = tile.cameraEnabled && tile.receiving;
    return {
      watchShare: share && !share.isLocal && !share.receiving ? () => watchShare(share) : undefined,
      enlarge: playing && !window ? { large: enlarged === key, toggle: () => setEnlarged((current) => (current === key ? null : key)) } : undefined,
      pictureInPicture: playing && onOpenPictureInPicture ? { open: window, toggle: () => (window ? onClosePictureInPicture : onOpenPictureInPicture)?.(pipTargetForTile(tile)) } : undefined,
      receiving: !tile.isLocal && tile.cameraEnabled ? { on: tile.receiving, set: (on) => setReceiving(tile.participantId, tile.source, on) } : undefined,
      vote: canStartVote && !tile.isLocal && !tile.connecting ? () => setVoteTarget({ id: userId, name: tile.displayName }) : undefined,
    };
  };

  const status = phase === "leaving" ? "Leaving…" : voiceReconnecting ? "Reconnecting…" : reconnecting ? "Connecting video…" : "";

  return (
    <section
      ref={stageRef}
      aria-label={`${title}, live ${roomLabel.toLowerCase()}`}
      className={cn("raven-media-stage relative flex min-h-0 min-w-0 flex-1 flex-col bg-card text-foreground", className)}
    >
      <header className="raven-stage-header flex h-12 shrink-0 items-center gap-3 pl-5 pr-3">
        <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <h1 className="truncate text-title-sm font-semibold"><bdi>{title}</bdi></h1>
          {subtitle ? <span className="raven-stage-aside min-w-0 shrink-[99] truncate text-small text-muted-foreground">{subtitle}</span> : null}
          {status ? (
            <span className={cn("shrink-0 text-caption", voiceReconnecting && phase !== "leaving" ? "text-warning" : "text-muted-foreground")} role="status">{status}</span>
          ) : callTime ? <span className="shrink-0 text-caption text-muted-foreground">{callTime}</span> : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {headerExtra}
          <ViewMenu view={view} onChange={setView} watchNewShares={watchNewShares} onWatchNewSharesChange={onWatchNewSharesChange} onForgetOrder={order ? () => setOrder(null) : undefined} />
          {/* What these open is beside the stage, so full screen would hide it. */}
          {stageFullscreen ? null : headerEnd}
          {canFullscreen ? (
            <Tooltip label={stageFullscreen ? "Exit full screen" : "Full screen"} side="bottom">
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={stageFullscreen ? "Exit full screen" : "Full screen"}
                onClick={() => stageFullscreen ? void document.exitFullscreen() : void stageRef.current?.requestFullscreen?.()}
              >
                {stageFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
              </Button>
            </Tooltip>
          ) : null}
        </div>
      </header>

      <div className="relative mx-4 min-h-0 flex-1">
        {tiles.length ? (
          <Stage
            faces={faces}
            view={view}
            order={order}
            onOrder={setOrder}
            screen={onStage ? (area) => (
              <SharedScreen
                key={onStage.key}
                tile={onStage}
                area={area}
                reconnecting={reconnecting}
                presentationProfile={presentationProfile}
                onClose={() => (enlargedFace ? setEnlarged(null) : onStage.isLocal ? setOwnPreview(false) : stopWatching(onStage))}
                onPictureInPicture={onOpenPictureInPicture && !(onStage.isLocal && onStage.source === "screenshare") ? () => onOpenPictureInPicture(pipTargetForTile(onStage)) : undefined}
              />
            ) : null}
            enlarged={enlargedFace?.key ?? null}
            inWindow={inWindow}
            armed={armed}
            yourTurn={yourTurn}
            satellites={satellites}
            satelliteActions={satelliteActions}
            localUserId={localUserId}
            audioOf={audioOf}
            audioActions={audioActions}
            cardActions={cardActions}
            moderation={voiceModeration}
            presentationProfile={presentationProfile}
            onWatch={watchShare}
          />
        ) : (
          <div className="flex h-full items-center justify-center gap-2.5 text-small text-muted-foreground" role="status">
            <Loader2 className="h-4 w-4 animate-spin" />
            {phase === "leaving" ? "Leaving…" : "Getting the room ready…"}
          </div>
        )}
      </div>

      {/* In the flow, above the dock: what is said here never covers anyone. */}
      <div className="flex shrink-0 flex-col items-center gap-2 px-4 pb-3 pt-2 empty:hidden">
        {connected && audioNotice ? (
          <div role={audioNoticeKind === "error" ? "alert" : "status"} className="flex h-10 max-w-full animate-pop-in items-center gap-2.5 rounded-card bg-secondary pl-3.5 pr-1.5 text-small">
            {audioNoticeKind === "recovering" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-warning" /> : <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-destructive" aria-hidden />}
            <span className="min-w-0 pr-2">{audioNotice}</span>
            {audioNoticeKind === "error" && onRetryAudio ? <Button variant="ghost" size="sm" onClick={onRetryAudio}>Retry sound</Button> : null}
          </div>
        ) : null}
        <SharePrompts
          shares={shares}
          onStage={onStage}
          inWindow={inWindow}
          onWatch={watchShare}
          onStopWatching={stopWatching}
          onPreview={previewOwn}
          onStopSharing={onStopScreenShare}
          onShow={(share) => {
            setPickedShare(share.key);
            setOwnPreview(false);
            setEnlarged(null);
          }}
          onBringBack={(share) => onClosePictureInPicture?.(pipTargetForTile(share))}
          onCloseCamera={() => setEnlarged(null)}
        />
      </div>

      {notice ? (
        <div
          role="status"
          className={cn(
            "absolute left-1/2 z-20 flex max-w-[calc(100%-2rem)] -translate-x-1/2 animate-fade-in items-center gap-2.5 rounded-card bg-popover py-1.5 pl-3.5 pr-1.5 text-small text-popover-foreground shadow-raised",
            callVote?.vote ? "top-36" : "top-14",
          )}
        >
          <span className="min-w-0 truncate"><bdi>{notice.displayName}</bdi> started sharing</span>
          <Button variant="secondary" size="sm" aria-label={`Watch ${notice.displayName}’s screen`} onClick={() => watchShare(notice)}>Watch</Button>
        </div>
      ) : null}
      {callVote?.vote ? <CallVotePill key={callVote.vote.id} vote={callVote.vote} localUserId={localUserId} onBallot={callVote.castBallot} /> : null}
      <ConfirmDialog
        open={voteTarget !== null}
        onOpenChange={(open) => { if (!open) setVoteTarget(null); }}
        title={`Start a vote to remove ${voteTarget?.name ?? ""}?`}
        description={`If more than half of the people here agree, ${voteTarget?.name ?? ""} leaves this call and can’t come back for 15 minutes. They’ll see the vote, and everyone will see that you started it.`}
        confirmLabel="Start vote"
        focusCancel
        destructive
        onConfirm={async () => {
          if (voteTarget) await callVote?.start(voteTarget.id);
          setVoteTarget(null);
        }}
      />
    </section>
  );
}
