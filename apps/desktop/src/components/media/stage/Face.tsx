import { memo, useCallback, useRef, useState, type CSSProperties } from "react";
import { Coffee, HeadphoneOff, Loader2, MicOff, MonitorUp, MoreHorizontal, PictureInPicture2, VideoOff, Wifi, WifiOff } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { personStyle } from "@/lib/personColor";
import { cn } from "@/lib/utils";
import type { AudioSatellite, SatelliteActions } from "../audioSatellites";
import { HandMark } from "../HandMark";
import { SatelliteCluster } from "../SatelliteCluster";
import { personNote, showsListening, type PersonNote } from "../stageState";
import { motionClass, type MotionPhase } from "../stageMotion";
import { VideoSurface } from "../VideoSurface";
import { ListeningMark, ServerVoiceMark } from "../VoiceModeration";
import { WatchingMark } from "../WatcherStack";
import type { StageMode } from "./layouts";
import { useInitialLift } from "./initialLift";
import { initialsFrom } from "./names";
import type { StageEngine } from "./stageEngine";
import type { FaceActions, StageFace } from "./stageTypes";

export interface FaceProps {
  face: StageFace;
  engine: StageEngine;
  mode: StageMode;
  compact: boolean;
  /** The name as written here; the full one is in the label and the tooltip. */
  name: string;
  fullName: string;
  phase: MotionPhase;
  speaking: boolean;
  /** The picture plays somewhere larger (a window, or the stage itself), so here it rests. */
  pictureElsewhere: "window" | "stage" | null;
  handsUp: number;
  yourTurn: boolean;
  satellites: AudioSatellite[];
  satelliteActions: SatelliteActions;
  satellitesArmed: boolean;
  /** Close-up: the viewer keeps this person large. */
  kept: boolean;
  /** Whether there is anything to do about this person. */
  hasCard: boolean;
  cardOpen: boolean;
  /** Voices: this row is in the hand. */
  dragged: boolean;
  /** Voices: where they are in the list. */
  position: { at: number; of: number } | null;
  actions: FaceActions;
}

/**
 * One person in a call. The same element for as long as they are here, whichever view is
 * chosen, so faces travel between views and video never restarts. Where it is and how
 * large is the engine's business (`data-part` names what it moves); this draws who it is.
 */
export const Face = memo(function Face({
  face,
  engine,
  mode,
  compact,
  name,
  fullName,
  phase,
  speaking,
  pictureElsewhere,
  handsUp,
  yourTurn,
  satellites,
  satelliteActions,
  satellitesArmed,
  kept,
  hasCard,
  cardOpen,
  dragged,
  position,
  actions,
}: FaceProps) {
  const { key, tile, share } = face;
  const leaving = phase === "leave";
  const [shownStream, setShownStream] = useState<string | null>(null);
  const [videoPaused, setVideoPaused] = useState(false);
  const attach = useCallback((element: HTMLDivElement | null) => {
    engine.face(key, element);
    return () => engine.face(key, null);
  }, [engine, key]);

  const initials = initialsFrom(tile.displayName);
  const pictureRef = useRef<HTMLDivElement | null>(null);
  const lift = useInitialLift([...initials].length === 1 ? initials : null, pictureRef);

  const playing = Boolean(tile.streamUrl) && tile.receiving && pictureElsewhere === null;
  const pictureShown = playing && shownStream === tile.streamUrl && !videoPaused;
  const note = personNote(tile, { yourTurn: yourTurn && tile.handOrder === 1, videoPaused: playing && videoPaused });
  const watchable = share && !share.isLocal && !share.receiving ? share : undefined;
  const pressWatches = mode === "rail" && Boolean(watchable);
  const pressable = !leaving && (mode === "voices" || mode === "close" || pressWatches || hasCard);
  const cardOnPress = mode !== "close" && !pressWatches;

  const states = describe(tile, note, share, pictureElsewhere);
  const described = states ? `${fullName}, ${states}` : fullName;
  const label = pressWatches
    ? `Watch ${fullName}’s screen`
    : [
      described,
      mode === "close" ? (kept ? "Kept large" : "Keep large") : "",
      position ? `${position.at} of ${position.of}. Up and down arrows move ${tile.isLocal ? "you" : "them"} in your list` : "",
    ].filter(Boolean).join(". ");

  const satelliteCluster = (variant: "face" | "line", className: string) => (
    <SatelliteCluster
      satellites={satellites}
      ownerName={tile.isLocal ? "You" : tile.displayName}
      variant={variant}
      slots={compact ? 1 : undefined}
      armed={satellitesArmed}
      actions={satelliteActions}
      className={className}
    />
  );

  return (
    <div
      ref={attach}
      className="raven-face raven-person group/face"
      style={personStyle(face.userId)}
      data-face={key}
      data-speaking={speaking || undefined}
      data-muted={(tile.audioMuted || tile.serverMuted || tile.deafened || tile.serverDeafened) && !speaking ? "" : undefined}
      data-camera={pictureShown || undefined}
      data-leaving={leaving || undefined}
      data-card={cardOpen || undefined}
      data-drag={dragged || undefined}
      aria-hidden={leaving || undefined}
    >
      <div data-part="body" className="raven-face-body">
        <div className={cn("raven-face-body", motionClass(phase, "animate-fade-in"))}>
          <span data-part="light" className="raven-face-light raven-voice-glow" aria-hidden />
          <div
            ref={pictureRef}
            data-part="picture"
            style={lift ? { "--lift": lift } as CSSProperties : undefined}
            className={cn("raven-face-picture", tile.connecting && "raven-connecting-avatar", tile.away && !tile.connecting && "raven-away-avatar")}
          >
            <Avatar name={initials} person={face.userId} src={api.userAvatarUrl(face.userId)} className="h-full w-full rounded-[inherit] text-[length:inherit]" />
            {playing ? (
              <VideoSurface
                src={tile.streamUrl!}
                onFirstFrame={() => {
                  setVideoPaused(false);
                  setShownStream(tile.streamUrl ?? null);
                }}
                onStreamError={() => setVideoPaused(true)}
                className={cn("absolute inset-0 h-full w-full object-cover transition-opacity duration-200", pictureShown ? "opacity-100" : "opacity-0")}
              />
            ) : null}
          </div>
          {pressable ? (
            <button
              type="button"
              data-part="hit"
              className="raven-face-hit"
              aria-label={label}
              // Small faces have no room for a whole name, and none for one at all when many share a row.
              title={pressWatches ? label : compact ? described : name.length > 14 ? fullName : undefined}
              aria-pressed={mode === "close" ? kept : undefined}
              aria-haspopup={cardOnPress && hasCard ? "dialog" : undefined}
              aria-expanded={cardOnPress && hasCard ? cardOpen : undefined}
              onPointerDown={(event) => actions.pointerDown(key, event)}
              onClick={(event) => actions.press(key, event.detail === 0)}
              onContextMenu={(event) => {
                event.preventDefault();
                if (hasCard) actions.openCard(key, event.button !== 2);
              }}
              onKeyDown={(event) => {
                if (mode !== "voices" || event.altKey || event.ctrlKey || event.metaKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
                event.preventDefault();
                actions.move(key, event.key === "ArrowUp" ? -1 : 1);
              }}
            >
              <svg viewBox="0 0 10 16" aria-hidden className="raven-face-grip">
                {[3, 8, 13].flatMap((y) => [2.5, 7.5].map((x) => <circle key={`${x} ${y}`} cx={x} cy={y} r="1.3" />))}
              </svg>
            </button>
          ) : null}
          {!leaving && (tile.handOrder ?? 0) > 0 ? (
            <span className="raven-face-corner" data-corner="hand">
              <HandMark order={tile.handOrder ?? 0} raisedCount={handsUp} yourTurn={yourTurn} className="h-6 min-w-6 px-1" />
            </span>
          ) : null}
          {!leaving && hasCard ? (
            <span className="raven-face-corner" data-corner="more">
              <button
                type="button"
                // Where a click on the face already opens the card, one Tab stop is enough.
                tabIndex={cardOnPress ? -1 : 0}
                aria-label={`More for ${fullName}`}
                title={`More for ${fullName}`}
                aria-haspopup="dialog"
                aria-expanded={cardOpen}
                onClick={(event) => actions.openCard(key, event.detail === 0)}
                className={cn(
                  "flex h-6 w-6 items-center justify-center rounded-full bg-popover text-muted-foreground opacity-0 transition-[color,opacity] hover:text-foreground focus-visible:opacity-100 group-hover/face:opacity-100",
                  cardOpen && "opacity-100",
                )}
              >
                <MoreHorizontal className="h-3.5 w-3.5" />
              </button>
            </span>
          ) : null}
          {mode !== "voices" && satellites.length ? (
            <span className="raven-face-corner" data-corner={compact ? "satellites-small" : "satellites"}>{satelliteCluster("face", "")}</span>
          ) : null}
        </div>
      </div>

      <div data-part="label" className="raven-face-label">
        <div className={cn("raven-face-words", motionClass(phase, "animate-fade-in"))}>
          <span className="raven-face-name">
            <bdi dir="auto" className="min-w-0 truncate">{name}</bdi>
            <FaceMarks face={face} note={compact ? note : null} pictureElsewhere={pictureElsewhere} onWatch={actions.watch} />
          </span>
          {note && !compact ? <NoteLine note={note} /> : null}
          {mode === "voices" && satellites.length ? satelliteCluster("line", "shrink-0") : null}
        </div>
      </div>
    </div>
  );
});

const MARK = "flex h-4 w-4 shrink-0 items-center justify-center";

/** What is worth knowing about someone, as small shapes after their name. */
export function FaceMarks({ face, note, pictureElsewhere, onWatch }: { face: StageFace; note: PersonNote | null; pictureElsewhere: FaceProps["pictureElsewhere"]; onWatch: (key: string) => void }) {
  const { tile, share } = face;
  const here = !tile.connecting;
  return (
    <>
      {note ? <NoteIcon note={note} /> : null}
      {!here ? null : showsListening(tile) ? (
        <ListeningMark className={MARK} />
      ) : tile.serverMuted || tile.serverDeafened ? (
        <ServerVoiceMark person={tile} className={MARK} />
      ) : tile.deafened ? (
        <span className={cn(MARK, "text-destructive")} title="Deafened" aria-label="Deafened" role="img"><HeadphoneOff className="h-3.5 w-3.5" /></span>
      ) : tile.audioMuted ? (
        <span className={cn(MARK, "text-destructive")} title="Muted" aria-label="Muted" role="img"><MicOff className="h-3.5 w-3.5" /></span>
      ) : null}
      {share ? <SharingMark face={face} share={share} onWatch={onWatch} /> : null}
      <WatchingMark targets={tile.watchedShares} />
      {tile.cameraEnabled && !tile.receiving ? (
        <span className={cn(MARK, "text-muted-foreground")} title="Video hidden for you" aria-label="Video hidden for you" role="img"><VideoOff className="h-3.5 w-3.5" /></span>
      ) : pictureElsewhere === "window" ? (
        <span className={cn(MARK, "text-muted-foreground")} title="In picture in picture" aria-label="In picture in picture" role="img"><PictureInPicture2 className="h-3.5 w-3.5" /></span>
      ) : null}
    </>
  );
}

/** They are sharing, and Watch until you do. */
function SharingMark({ face, share, onWatch }: { face: StageFace; share: NonNullable<StageFace["share"]>; onWatch: (key: string) => void }) {
  if (share.isLocal || share.receiving) {
    const label = share.isLocal ? "You’re sharing your screen" : `${share.displayName} is sharing their screen`;
    return <span className={cn(MARK, "text-foreground")} title={label} aria-label={label} role="img"><MonitorUp className="h-3.5 w-3.5" /></span>;
  }
  const label = `Watch ${share.displayName}’s screen`;
  return (
    <Tooltip label={label}>
      <button type="button" aria-label={label} onClick={() => onWatch(face.key)} className={cn(MARK, "pointer-events-auto rounded-chip text-foreground transition-colors hover:bg-accent")}>
        <MonitorUp className="h-3.5 w-3.5" />
      </button>
    </Tooltip>
  );
}

function NoteIcon({ note }: { note: PersonNote }) {
  if (note.kind === "turn") return null;
  const Icon = note.kind === "connecting" || note.kind === "starting" ? Loader2 : note.kind === "lost" ? WifiOff : note.kind === "weak" ? Wifi : note.kind === "away" ? Coffee : VideoOff;
  return (
    <span className={cn(MARK, noteTone(note))} title={note.text} aria-label={note.text} role="img">
      <Icon className={cn("h-3.5 w-3.5", Icon === Loader2 && "animate-spin")} />
    </span>
  );
}

export function NoteLine({ note }: { note: PersonNote }) {
  const spins = note.kind === "connecting" || note.kind === "starting";
  return (
    <span className={cn("raven-face-note flex shrink-0 animate-fade-in items-center gap-1 whitespace-nowrap text-caption", noteTone(note))}>
      {spins ? <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> : note.kind === "lost" ? <WifiOff className="h-3 w-3" aria-hidden /> : note.kind === "weak" ? <Wifi className="h-3 w-3" aria-hidden /> : null}
      {note.text}
    </span>
  );
}

function noteTone(note: PersonNote) {
  if (note.kind === "lost" || note.kind === "weak" || note.kind === "stopped" || note.kind === "paused") return "text-warning";
  return note.kind === "turn" ? "text-foreground" : "text-muted-foreground";
}

/** The same states in words, for the label of the face. Speaking is left out: it changes too often to be read. */
function describe(tile: StageFace["tile"], note: PersonNote | null, share: StageFace["share"], pictureElsewhere: FaceProps["pictureElsewhere"]) {
  return [
    note ? note.text.replace("…", "").toLowerCase() : "",
    tile.connecting ? "" : showsListening(tile) ? "listening" : tile.serverDeafened ? "deafened by a moderator" : tile.serverMuted ? "muted by a moderator" : tile.deafened ? "deafened" : tile.audioMuted ? "muted" : "",
    (tile.handOrder ?? 0) > 0 ? "would like to speak" : "",
    tile.cameraEnabled ? (tile.receiving ? "camera on" : "video hidden for you") : "",
    pictureElsewhere === "window" ? "in picture in picture" : "",
    share ? "sharing a screen" : "",
  ].filter(Boolean).join(", ");
}
