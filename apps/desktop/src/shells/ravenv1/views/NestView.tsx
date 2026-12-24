import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Ear, Loader2, MessageSquare, Mic, MicOff, MonitorUp, Video, VideoOff, Volume2, VolumeX } from "lucide-react";
import { pushToTalkKeyLabel } from "@/lib/pushToTalk";
import { usePushToTalk } from "../usePushToTalk";
import { groupAudioSatellites, type SatelliteActions } from "@/components/media/audioSatellites";
import { LiveMediaStage } from "@/components/media/LiveMediaStage";
import type { PersonAudioActions } from "@/components/media/stage/PersonCard";
import type { VoiceModeration } from "@/components/media/VoiceModeration";
import { watchNewSharesPreference } from "@/components/media/stageState";
import { Button } from "@/components/ui/button";
import { HouseRulesLine } from "./HouseRules";
import { PortsControl } from "@/components/workshop/PortsPanel";
import { api, ApiError, type LauncherNest, type Nest } from "@/lib/api";
import { knownConnectedPeerIds, voicePeople } from "@/lib/callArrivals";
import { callStatesByUser, callStateSupported, voiceModerationSupported } from "@/lib/callState";
import { remoteMicTracks } from "@/lib/voiceOverlay";
import { canModerateVoice } from "@/lib/permissions";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { ElapsedTime, GroupedList, SectionLabel } from "../atoms";
import { reachRank } from "../people";
import { entryLine, refusedForKnock } from "../entryWords";
import { joinSummary, mustKnock } from "../threshold";
import { useRoomKnock } from "../useRoomKnock";
import { formatRelativeTime, type RavenShellData, type RavenView } from "../state";
import type { RavenMediaAdapterState } from "../useRavenMediaAdapter";
import type { NestEntryController } from "../useNestEntry";
import { treeCan } from "@/lib/permissions";
import { RoomMeta } from "@/components/RoomLabels";
import { useShowRoomLabels } from "@/lib/roomLabelPreference";
import type { ChatStore } from "@/lib/chat/store";
import { accessOfRoom, accessReason, accessUntil, boundaryLine, labelsOfRoom, LISTEN_ONLY_TITLE } from "@/lib/roomAccessView";
import type { RoomAccess } from "@/lib/roomAccess";
import type { TreeLabel } from "@/lib/chat/types";
import { listenOnlyIn, ownVoiceAccess } from "../ownAccess";
import { useChatSelector } from "../useChat";
import { useNow } from "../useNow";
import { CallChat, useCallChatRoom } from "./CallChat";
import { nestPeople, treeNameFor } from "./shared";
import { RoomFace } from "./RoomFace";
import { RoomMenu } from "./RoomMenu";
import { outsideLine, peopleInside, roomParticipants, roomSharesScreen } from "../roomSettings";
import { roomCount } from "../sidebarRooms";
import { ReachableRow } from "./HomeView";

/**
 * A nest is either a threshold (you are looking in, deciding whether to enter)
 * or the room itself (you are inside). Looking never joins.
 */
export function NestView({
  nest,
  data,
  media,
  entry,
  chat = null,
  onNavigate,
  onBack,
}: {
  nest: Nest | LauncherNest;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  /** Text chat, or null when the server has none. It holds the tree's layout, with the labels. */
  chat?: ChatStore | null;
  onNavigate: (view: RavenView) => void;
  onBack: () => void;
}) {
  const mediaHere = media.activeNestId === nest.id;
  const inside = mediaHere && (media.phase === "connected" || media.phase === "leaving");
  const linkedAudioIds = useMemo(
    () => new Set((media.videoState?.localSources ?? []).flatMap((source) => source.linkedAudioSourceId ? [source.linkedAudioSourceId] : [])),
    [media.videoState?.localSources],
  );
  const satellites = useMemo(
    () => groupAudioSatellites(inside ? media.audioState : null, media.sourceActivity, linkedAudioIds),
    [inside, linkedAudioIds, media.audioState, media.sourceActivity],
  );
  const activeSession = data.getActiveSession(nest.id);
  const connectedPeers = useMemo(
    () => (inside ? knownConnectedPeerIds({ session: activeSession, audioState: media.audioState, videoState: media.videoState }) : null),
    [activeSession, inside, media.audioState, media.videoState],
  );
  const localUserId = data.user?.id;
  const { localAway, localDeafened, localHand } = media;
  // Only while video cannot say who is here itself.
  const peopleByVoice = useMemo(
    () => (inside && !media.videoState?.viewerConnected ? voicePeople(activeSession, media.audioState, localUserId) : undefined),
    [activeSession, inside, localUserId, media.audioState, media.videoState?.viewerConnected],
  );
  const callStates = useMemo(
    () => (inside && callStateSupported(activeSession)
      ? callStatesByUser(activeSession?.participants, localUserId ? { userId: localUserId, away: localAway, deafened: localDeafened, hand: localHand } : undefined)
      : null),
    [activeSession, inside, localAway, localDeafened, localHand, localUserId],
  );
  const treeDetails = nest.treeId ? data.getTreeDetails(nest.treeId) : undefined;
  const canOfferModeration = inside && voiceModerationSupported(activeSession);
  const voiceModeration = useMemo<VoiceModeration | undefined>(() => {
    if (!canOfferModeration || !localUserId) return undefined;
    return {
      canModerate: (userId) => canModerateVoice(nest, treeDetails, localUserId, userId),
      setLimit: (userId, patch) => {
        void api.moderateVoice(nest.id, userId, patch).catch((err: unknown) => {
          toast({ title: "That didn’t go through", description: err instanceof Error ? err.message : "Try again in a moment.", tone: "error" });
        });
      },
    };
  }, [canOfferModeration, localUserId, nest, treeDetails]);
  const now = useNow();
  const treeId = nest.treeId ?? "";
  const layout = useChatSelector(chat, (state) => (treeId ? state.layouts[treeId] : undefined), undefined, treeId);
  useEffect(() => {
    if (chat && treeId && !layout) void chat.loadLayout(treeId).catch(() => undefined);
  }, [chat, layout, treeId]);
  const access = accessOfRoom(layout, "voice", nest.id, ownVoiceAccess(data, nest.id));
  const showLabels = useShowRoomLabels();
  const labels = showLabels ? labelsOfRoom(layout, "voice", nest.id) : [];

  const { setRemoteTrackVolume, setRemoteTrackMuted, stopScreenShare } = media;
  const satelliteActions = useMemo<SatelliteActions>(() => ({
    setVolume: async (satellite, gainDb) => {
      if (satellite.remote) await setRemoteTrackVolume(satellite.remote.participantId, satellite.remote.trackId, gainDb);
    },
    setMutedForMe: async (satellite, muted) => {
      if (satellite.remote) await setRemoteTrackMuted(satellite.remote.participantId, satellite.remote.trackId, muted);
    },
    openMixer: () => onNavigate({ kind: "mixer" }),
    stopShare: () => void stopScreenShare().catch(() => undefined),
  }), [onNavigate, setRemoteTrackMuted, setRemoteTrackVolume, stopScreenShare]);

  // A person's microphone, as loud as you set it. Someone can send more than one; they move together.
  const { audioState } = media;
  const audioOf = useCallback((userId: string) => {
    const [first] = userId === localUserId ? [] : remoteMicTracks(audioState, userId);
    return first ? { gainDb: first.receiverChannelStrip.gainDb, mutedForMe: first.receiverChannelStrip.mute.muted } : undefined;
  }, [audioState, localUserId]);
  const audioActions = useMemo<PersonAudioActions>(() => ({
    setVolume: async (userId, gainDb) => {
      await Promise.all(remoteMicTracks(audioState, userId).map(({ track }) => setRemoteTrackVolume(track.participantId, track.trackId, gainDb)));
    },
    setMutedForMe: async (userId, muted) => {
      await Promise.all(remoteMicTracks(audioState, userId).map(({ track }) => setRemoteTrackMuted(track.participantId, track.trackId, muted)));
    },
  }), [audioState, setRemoteTrackMuted, setRemoteTrackVolume]);

  const callSince = useCallSince(nest.id, inside, activeSession?.participants.find((participant) => participant.userId === localUserId)?.joinedAt);
  const callChat = useCallChatRoom(inside ? chat : null, data, nest.id, treeId);
  const [beside, setBeside] = useState<{ id: string; at?: number } | null>(null);
  const besideKnown = beside !== null && callChat.groups.some((group) => group.rooms.some((room) => room.id === beside.id));
  const readBeside = useCallback((id: string, at?: number) => setBeside({ id, at }), []);

  if (inside) {
    const stage = (
      <LiveMediaStage
        roomId={nest.id}
        title={nest.name}
        callTime={<ElapsedTime since={callSince} />}
        subtitle={[treeNameFor(data, nest.treeId), media.localListenOnly ? LISTEN_ONLY_TITLE : null, accessUntil(access, now)].filter(Boolean).join(" · ")}
        connected={media.phase === "connected"}
        phase={media.phase}
        audioNotice={media.audioNotice}
        audioNoticeKind={media.audioNoticeKind}
        videoState={media.videoState}
        voiceReconnecting={media.reconnecting}
        voicePeople={peopleByVoice}
        speakingActivity={media.speakingActivity}
        videoStreamEndpoint={media.videoStreamEndpoint}
        selfMediaPreviewMode={media.selfMediaPreviewMode}
        watchNewShares={watchNewSharesPreference(data.preferences)}
        onWatchNewSharesChange={(watchNewShares) => void data.updatePreferences({ watchNewShares }).catch(() => undefined)}
        headerExtra={<PortsControl placeKind="nest" placeId={nest.id} userId={localUserId} people={nestPeople(nest, data).filter((person) => person.id !== localUserId)} />}
        headerEnd={(
          <>
            {callChat.first ? (
              <Button variant={besideKnown ? "default" : "secondary"} size="sm" aria-pressed={besideKnown} onClick={() => setBeside(besideKnown ? null : { id: callChat.first! })}>
                <MessageSquare className="h-4 w-4" />
                <span className="raven-stage-label">Chat</span>
              </Button>
            ) : null}
            <RoomMenu nest={nest} data={data} here showing />
          </>
        )}
        audioOf={audioOf}
        audioActions={audioActions}
        onStopScreenShare={() => void media.stopScreenShare().catch(() => undefined)}
        onRetryAudio={() => void media.retryIncomingAudio()}
        satellites={satellites}
        satelliteActions={satelliteActions}
        roomLabel={data.labels.nestSingular}
        connectedPeerIds={connectedPeers}
        callStates={callStates}
        voiceModeration={voiceModeration}
        callVote={media.callVote}
        localUserId={localUserId}
        localDisplayName={activeSession?.participants.find((participant) => participant.userId === localUserId)?.displayName || data.user?.displayName || ""}
        pictureInPictureKeys={media.pictureInPictureKeys}
        onOpenPictureInPicture={media.openPictureInPicture}
        onClosePictureInPicture={media.closePictureInPicture}
      />
    );
    return (
      <div className="flex min-h-0 min-w-0 flex-1">
        {stage}
        {beside && besideKnown ? (
          <CallChat
            roomId={beside.id}
            at={beside.at}
            groups={callChat.groups}
            nestId={nest.id}
            chat={chat}
            data={data}
            media={media}
            entry={entry}
            onRoom={readBeside}
            onNavigate={onNavigate}
            onClose={() => setBeside(null)}
          />
        ) : null}
      </div>
    );
  }

  return <NestThreshold nest={nest} data={data} media={media} entry={entry} access={access} labels={labels} now={now} onNavigate={onNavigate} onBack={onBack} />;
}

/** When this call began for you, kept while you look at other rooms so the time does not start over. */
let lastCall: { nestId: string; joinedAt?: string; since: string } | null = null;

function useCallSince(nestId: string, inside: boolean, joinedAt: string | undefined) {
  // Joined while looking at this room: the clock starts now, like the dock's. Opened later: when the server says you came.
  const wasOutside = useRef(false);
  if (!inside) {
    wasOutside.current = true;
    return null;
  }
  const same = lastCall?.nestId === nestId && !wasOutside.current && (!lastCall.joinedAt || !joinedAt || lastCall.joinedAt === joinedAt);
  if (!same) lastCall = { nestId, joinedAt, since: wasOutside.current || !joinedAt ? new Date().toISOString() : joinedAt };
  else if (lastCall && !lastCall.joinedAt) lastCall.joinedAt = joinedAt;
  wasOutside.current = false;
  return lastCall!.since;
}

/**
 * A room from outside: a smaller, dimmed window into it, your own empty place beside the
 * people in it, what joining will reveal, and one way in. Nothing here reaches the room.
 */
function NestThreshold({
  nest,
  data,
  media,
  entry,
  access,
  labels,
  now,
  onNavigate,
  onBack,
}: {
  nest: Nest | LauncherNest;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  access: RoomAccess | undefined;
  labels: readonly TreeLabel[];
  now: number;
  onNavigate: (view: RavenView) => void;
  onBack: () => void;
}) {
  const nestLabel = data.labels.nestSingular.toLowerCase();
  const treeLabel = data.labels.treeSingular.toLowerCase();
  const tree = nest.treeId ? data.getTree(nest.treeId) : undefined;
  const selfId = data.user?.id;
  const everyone = nestPeople(nest, data);
  const people = everyone.filter((person) => person.id !== selfId);
  // A room that keeps names to itself sends none, only how many are inside.
  const count = Math.max(people.length, roomCount(nest, data) - (everyone.length - people.length));
  const session = data.getActiveSession(nest.id);
  const participants = roomParticipants(nest, session);
  const fullNames = new Map(everyone.map((person) => [person.id, person.name]));
  const seen = outsideLine(nest, Boolean(data.serverProperties.properties.outsideView), nestLabel);
  const enteringHere = entry.enteringNestId === nest.id;
  const pending = entry.pending?.nestId === nest.id ? entry.pending : null;
  const countdown = pending?.phase === "counting" ? pending : null;
  const requested = entry.requestedNestId === nest.id;
  const busyElsewhere = Boolean(entry.enteringNestId && !enteringHere) || media.phase === "leaving";
  const otherNest = media.activeNestId && media.activeNestId !== nest.id ? data.getNest(media.activeNestId) : undefined;
  const closed = nest.lifecycleState === "expired" || nest.lifecycleState === "closed" || nest.status === "ended";
  const quiet = nest.door === "quiet";
  // The server said to knock even though this client thought it could walk in.
  const [refused, setRefused] = useState(false);
  useEffect(() => setRefused(false), [nest.id, count]);
  const joinRoom = () => {
    void entry
      .enter(nest.id, { muted: quiet })
      .then((result) => {
        if (result === "joined") onNavigate({ kind: "nest", id: nest.id });
      })
      .catch((err: unknown) => {
        if (refusedForKnock(err)) setRefused(true);
      });
  };
  const roomKnock = useRoomKnock(nest.id, selfId, joinRoom);
  const knockFirst = roomKnock.phase !== "admitted" && !enteringHere && (refused || mustKnock({
    door: nest.door,
    peopleInside: count,
    canManage: treeCan(nest.treeId ? data.getTreeDetails(nest.treeId) : undefined, "rooms.manage"),
    selfInside: everyone.length > people.length,
  }));
  const knockSent = roomKnock.phase === "waiting" || roomKnock.phase === "sending";
  const failed = !enteringHere && !knockFirst && media.phase === "error" && Boolean(media.error);
  // The API refuses a voted-out person with "You were voted out of this call. You can come back in N minutes."
  const votedOut = failed ? /^You were voted out of this call\.\s*(.*)$/.exec(media.error ?? "")?.[1] || null : null;

  const joinsMuted = data.preferences.alwaysJoinMuted || quiet;
  const joinsCameraOff = data.preferences.joinWithCameraOff;
  const listenOnly = listenOnlyIn(data, nest.id) ?? access?.level === "view";
  const until = listenOnly ? "" : accessUntil(access, now);
  const boundary = boundaryLine(access);
  const pushToTalk = usePushToTalk().settings;
  // "Join muted" holds the mic outside a call (`joinMutedHoldsMic`), so the chip shows the setting rather than a choice.
  const micOn = media.audioSupported && !joinsMuted && media.localMicOn;
  const cameraOn = media.cameraSupported && !joinsCameraOff && media.localCameraEnabled;
  // Leaving a call ends its screen share and any app sound chosen for it, so a move carries neither.
  const moving = Boolean(media.activeNestId && media.activeNestId !== nest.id);
  const sharing = !moving && media.screenSharing && !data.preferences.joinWithoutScreenSharing;
  const sounds = moving || listenOnly ? [] : media.sharedAudio;
  const summary = joinSummary({
    micOn,
    pushToTalkKey: pushToTalk?.supported && pushToTalk.enabled ? pushToTalkKeyLabel(pushToTalk.key) : null,
    cameraOn,
    sharing,
    sounds: sounds.filter((source) => !source.muted).map((source) => source.name),
    treeName: tree?.name,
    listenOnly,
    limited: access?.limited,
    nestLabel,
  });
  const settingNote = listenOnly
    ? null
    : !media.audioSupported
    ? "No microphone found."
    : data.preferences.alwaysJoinMuted && joinsCameraOff
      ? "Your settings are to join muted with your camera off."
      : data.preferences.alwaysJoinMuted
        ? "Your setting is to join muted."
        : joinsCameraOff
          ? "Your setting is to join with your camera off."
          : null;

  // An empty room in a tree: offer the people who are open to talk, so the room does not stay empty.
  const treeDetails = nest.treeId ? data.getTreeDetails(nest.treeId) : undefined;
  const askable = useMemo(() => {
    if (!treeDetails) return null;
    const memberIds = new Set(treeDetails.members.filter((member) => member.state === "joined").map((member) => member.userId));
    return data.people
      .filter((person) => person.id !== selfId && person.presence === "open" && memberIds.has(person.id))
      .sort((a, b) => reachRank(a) - reachRank(b) || a.name.localeCompare(b.name))
      .slice(0, 3);
  }, [data.people, selfId, treeDetails]);

  // The fill runs once across the whole countdown, so it needs the number it started from.
  const [countdownFrom, setCountdownFrom] = useState<number | null>(null);
  const secondsLeft = countdown?.secondsLeft ?? null;
  useEffect(() => {
    setCountdownFrom((from) => (secondsLeft === null ? null : from ?? secondsLeft));
  }, [secondsLeft]);

  // Enter joins, unless the person was typing somewhere or a dialog is open.
  const joinRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && (active.closest("[role='dialog']") || active.matches("input, textarea, [contenteditable='true']"))) return;
    joinRef.current?.focus({ preventScroll: true });
  }, [nest.id]);

  const settingsLink = (
    <button type="button" onClick={() => onNavigate({ kind: "settings", section: "audio-video" })} className="rounded-chip text-foreground underline underline-offset-4 transition-colors hover:text-muted-foreground">
      Change this in Settings
    </button>
  );

  const waiting = Boolean(countdown) || enteringHere;
  const joinLabel = knockFirst
    ? knockSent ? "Knocked. Waiting for someone inside…" : "Knock"
    : countdown
    ? `Joining in ${countdown.secondsLeft}…`
    : enteringHere
      ? "Connecting…"
      : failed
        ? "Try again"
        : requested
          ? "Ask again"
          : otherNest
            ? "Move here"
            : `Join ${nest.name}`;

  const toSpace = () => (tree ? onNavigate({ kind: "tree", id: tree.id }) : onBack());
  const you = (
    <div className="flex w-24 min-w-0 flex-col items-center" data-rv="your-place">
      <span aria-hidden className="h-16 w-16 rounded-full border-[1.5px] border-dashed border-muted-foreground/70" />
      <span className="mt-1.5 block w-full text-center text-caption text-muted-foreground">You, if you join</span>
      <span aria-hidden className="h-4" />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex min-h-14 shrink-0 items-center gap-3 px-6 py-2">
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-title-sm font-semibold">
            <bdi dir="auto">{nest.name}</bdi>
          </h1>
          {tree ? (
            <button type="button" onClick={toSpace} className="block max-w-full truncate rounded-chip text-left text-caption text-muted-foreground transition-colors hover:text-foreground">
              <bdi>{tree.name}</bdi>
            </button>
          ) : (
            <p className="truncate text-caption text-muted-foreground">
              {data.labels.temporaryNest}
              {nest.expiresAt && !closed ? ` · closes ${formatRelativeTime(nest.expiresAt)}` : ""}
            </p>
          )}
        </div>
        <RoomMenu nest={nest} data={data} showing />
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
        <div className="mx-auto flex w-full max-w-[860px] flex-col items-center text-center">
          <h2 className="max-w-full text-display font-semibold">
            {closed ? <>This {nestLabel} has closed</> : <>You’re outside <bdi dir="auto">{nest.name}</bdi></>}
          </h2>
          {closed ? null : <p className="text-body text-muted-foreground">{count ? "You can’t hear them and they can’t hear you." : "Nobody is in it."}</p>}
          {boundary || labels.length || until ? (
            <div className="mt-1 flex max-w-full items-baseline justify-center gap-2 text-small text-muted-foreground">
              {boundary || until ? <span className="min-w-0 truncate">{[boundary, until].filter(Boolean).join(" · ")}</span> : null}
              <RoomMeta kind="voice" labels={labels} focusable className="max-w-[45%] shrink-0" />
            </div>
          ) : null}

          {closed ? (
            <div className="mt-6">
              <Button variant="secondary" onClick={toSpace}>
                {tree ? <>Back to <bdi className="truncate">{tree.name}</bdi></> : "Back"}
              </Button>
            </div>
          ) : (
            <>
              <div data-rv="outside-window" className="mt-5 flex min-h-64 w-full flex-col items-center justify-center gap-4 rounded-panel border border-border bg-background px-6 py-8">
                {count && !participants.some((person) => person.userId !== selfId) ? (
                  <p className="flex items-center gap-2 text-title-sm text-muted-foreground">
                    {peopleInside(count)}
                    {roomSharesScreen(nest, session) ? (
                      <>
                        <MonitorUp className="h-4 w-4" aria-hidden />
                        <span className="sr-only">A screen is being shared</span>
                      </>
                    ) : null}
                  </p>
                ) : null}
                <div className="flex w-full flex-wrap items-start justify-center gap-x-2 gap-y-4">
                  {participants
                    .filter((person) => person.userId !== selfId)
                    .map((person) => (
                      <RoomFace
                        key={person.userId}
                        id={person.userId}
                        name={fullNames.get(person.userId) ?? person.displayName}
                        size="lg"
                        dim
                        speaking={person.speaking}
                        muted={person.muted}
                        camera={person.camera}
                        screen={person.screen}
                      />
                    ))}
                  {you}
                </div>
              </div>
              {seen ? (
                <p className="mt-2 max-w-prose text-caption text-muted-foreground">
                  {seen.now}
                  {seen.pending ? ` ${seen.pending}` : null}
                </p>
              ) : null}

              <HouseRulesLine rules={treeDetails?.rules ?? []} />

              {listenOnly ? (
                <div className="mt-5 flex w-full max-w-[520px] items-start gap-3 rounded-card bg-secondary px-3.5 py-3 text-left text-small">
                  <Ear className="mt-px h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0">
                    <p>{summary.reveal}</p>
                    {accessReason(access, now) ? <p className="mt-0.5 text-muted-foreground">{accessReason(access, now)}</p> : null}
                  </div>
                </div>
              ) : null}

              {otherNest && !waiting ? (
                <p role="status" className="mt-5 text-small text-muted-foreground">
                  You’re in <bdi>{otherNest.name}</bdi>. Joining here leaves it.
                  {media.sharedAudio.length ? ` It also stops sharing sound from ${media.sharedAudio.map((source) => source.name).join(", ")}.` : null}
                </p>
              ) : null}

              <div data-rv="lookbar" className={cn("flex flex-wrap items-center justify-center gap-2", otherNest && !waiting ? "mt-2" : "mt-5")} role="group" aria-label="What you will share, and joining">
                {listenOnly ? null : (
                  <>
                    <JoinChip
                      on={micOn}
                      icon={micOn ? <Mic /> : <MicOff />}
                      label={micOn ? "Microphone on" : "Microphone off"}
                      disabled={!media.audioSupported || joinsMuted || media.busy}
                      onToggle={() => void media.toggleMic().catch(() => undefined)}
                    />
                    <JoinChip
                      on={cameraOn}
                      icon={cameraOn ? <Video /> : <VideoOff />}
                      label={cameraOn ? "Camera on" : "Camera off"}
                      disabled={!media.cameraSupported || joinsCameraOff || media.busy}
                      onToggle={() => void media.toggleCamera().catch(() => undefined)}
                    />
                    {sharing ? <JoinChip on icon={<MonitorUp />} label="Screen" name="Screen share. Press to stop sharing" onToggle={() => void media.stopScreenShare().catch(() => undefined)} /> : null}
                    {sounds.map((source) => (
                      <JoinChip
                        key={source.id}
                        on
                        icon={source.muted ? <VolumeX /> : <Volume2 />}
                        label={source.name === "your computer" ? "Computer sound" : source.name}
                        name={`Sound from ${source.name}. Press to stop sharing`}
                        onToggle={() => void media.stopSharedAudio(source.id)}
                      />
                    ))}
                  </>
                )}
                <Button
                  ref={joinRef}
                  className={cn("relative h-11 min-w-48 max-w-64 overflow-hidden rounded-full px-6 text-body font-semibold", count && !knockFirst ? "bg-live text-live-foreground hover:bg-live hover:brightness-110" : null)}
                  disabled={busyElsewhere || enteringHere || (knockFirst && knockSent)}
                  aria-disabled={countdown ? true : undefined}
                  onClick={knockFirst ? roomKnock.knock : waiting ? undefined : joinRoom}
                >
                  {countdown && countdownFrom ? (
                    <span aria-hidden className="absolute inset-0 origin-left bg-current opacity-15 motion-reduce:hidden" style={{ animation: `raven-fill ${countdownFrom}s linear forwards` }} />
                  ) : null}
                  {enteringHere ? <Loader2 className="relative h-4 w-4 animate-spin" /> : null}
                  <span className="relative min-w-0 truncate" aria-live="polite">{joinLabel}</span>
                </Button>
                {knockFirst && knockSent ? (
                  <Button variant="ghost" className="h-11 rounded-full px-5" onClick={roomKnock.cancel}>Cancel</Button>
                ) : waiting ? (
                  <Button variant="ghost" className="h-11 rounded-full px-5" onClick={entry.cancel}>Cancel</Button>
                ) : null}
              </div>

              <p className="mt-3 max-w-prose text-small text-muted-foreground">
                {listenOnly ? null : `${summary.reveal} `}
                {summary.audience}
              </p>
              {settingNote ? (
                <p className="mt-1 text-small text-muted-foreground">
                  {settingNote} {media.audioSupported ? settingsLink : null}
                </p>
              ) : null}
              {quiet && !listenOnly ? <p className="mt-1 text-small text-muted-foreground">You’ll join muted. Unmute when you want to talk.</p> : null}

              {/* Room for one notice, so it appearing does not move what is above or below. */}
              <div className="mt-3 flex min-h-10 w-full max-w-[520px] flex-col items-center">
                {failed ? (
                  <div role="alert" className="flex w-full items-start gap-2.5 rounded-card bg-destructive/10 px-3.5 py-3 text-left text-small">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                    <div className="min-w-0">
                      {votedOut ? (
                        <>
                          <div className="font-medium">You were voted out of this call.</div>
                          <p className="mt-0.5 text-muted-foreground">{votedOut}</p>
                        </>
                      ) : (
                        <>
                          <div className="font-medium">Couldn’t connect. You are not in the {nestLabel}.</div>
                          {/* A device or connection failure says what to do; the raw engine text stays out of it. A refusal from the server is already written for people. */}
                          <p className="mt-0.5 text-muted-foreground">{media.lastError ? media.lastError.action : media.error}</p>
                        </>
                      )}
                    </div>
                  </div>
                ) : knockFirst ? (
                  knockSent ? null : (
                    <p role="status" className="text-small text-muted-foreground">
                      {roomKnock.phase === "declined" ? "Not now. Try again later." : "Someone inside lets you in. They see your name."}
                    </p>
                  )
                ) : requested && !enteringHere ? (
                  <p role="status" className="text-small text-muted-foreground">You asked to join. Someone inside needs to let you in.</p>
                ) : pending ? (
                  <p role="status" className="text-small tabular-nums text-muted-foreground">{entryLine(pending)}</p>
                ) : count ? (
                  <p className="text-small text-muted-foreground">People inside get a few seconds’ notice before you enter.</p>
                ) : null}
              </div>

              {!count && askable ? (
                <section className="mt-4 w-full max-w-[520px] text-left">
                  <SectionLabel className="mb-1">Ask someone to join</SectionLabel>
                  {askable.length ? (
                    <GroupedList>
                      {askable.map((person) => (
                        <ReachableRow key={person.id} person={person} data={data} onNavigate={onNavigate} />
                      ))}
                    </GroupedList>
                  ) : (
                    <p className="text-small text-muted-foreground">Nobody is reachable right now. They’ll see it come alive when you join.</p>
                  )}
                </section>
              ) : null}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A choice made before joining. Pressed shows the choice, not what the engine sends: that is only known inside. */
function JoinChip({ on, icon, label, name, disabled, onToggle }: { on: boolean; icon: ReactNode; label: string; name?: string; disabled?: boolean; onToggle: () => void }) {
  return (
    <Button
      variant={on ? "secondary" : "outline"}
      aria-pressed={on}
      aria-label={name}
      disabled={disabled}
      onClick={onToggle}
      className={cn("h-11 gap-2 rounded-full px-4 text-body", !on && "text-muted-foreground")}
    >
      <span className="[&>svg]:h-4 [&>svg]:w-4" aria-hidden>{icon}</span>
      {label}
    </Button>
  );
}
