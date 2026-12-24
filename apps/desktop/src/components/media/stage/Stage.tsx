import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { focusPanelOnOpen } from "@/lib/focusHandoff";
import { motionIsInstant } from "@/lib/motion/spring";
import { currentVoiceLevels, resolveParticipantVoicePresentation, subscribeVoiceLevels, type ParticipantVoiceActivityMap } from "@/lib/speakingActivity";
import type { VideoPresentationProfile } from "@/lib/video";
import { sameSatellites, type AudioSatellite, type AudioSatellites, type SatelliteActions } from "../audioSatellites";
import { personNote } from "../stageState";
import { useStageMotion } from "../stageMotion";
import { snapshotVideo } from "../VideoSurface";
import type { VoiceModeration } from "../VoiceModeration";
import { CloseUpTitle } from "./CloseUpTitle";
import { useCloseUpFocus } from "./closeUpFocus";
import { Face } from "./Face";
import { closeUpSlots, layoutStage, withSpeakers, type CallView, type Rect, type StageLayout, type StageMode, type StagePerson } from "./layouts";
import { shortNames } from "./names";
import { PersonCard, type PersonAudio, type PersonAudioActions, type PersonCardActions } from "./PersonCard";
import { StageEngine } from "./stageEngine";
import type { FaceActions, StageFace, StageTile } from "./stageTypes";
import { applyOrder, moveTo } from "./voiceOrder";

const DRAG_AFTER_PX = 4;
const CROSSFADE_MS = 300;
const NO_SATELLITES: AudioSatellite[] = [];
const faceKey = (face: StageFace) => face.key;

export interface StageProps {
  /** Everyone in the call, in the order they came. */
  faces: readonly StageFace[];
  view: CallView;
  order: readonly string[] | null;
  onOrder: (order: string[] | null) => void;
  /** The shared picture, given the space it may fill. */
  screen: ((area: Rect) => ReactNode) | null;
  /** Whose camera is the shared picture, if it is a camera. */
  enlarged: string | null;
  inWindow: (tile: StageTile) => boolean;
  /** Arrivals and departures move only once the room has settled. */
  armed: boolean;
  yourTurn: boolean;
  satellites: AudioSatellites;
  satelliteActions: SatelliteActions;
  localUserId?: string;
  audioOf?: (userId: string) => PersonAudio | undefined;
  audioActions?: PersonAudioActions;
  cardActions: (face: StageFace) => PersonCardActions;
  moderation?: VoiceModeration;
  presentationProfile: VideoPresentationProfile;
  onWatch: (share: StageTile) => void;
}

/** Everyone in the call, arranged the way this person chose. */
export function Stage(props: StageProps) {
  const { faces, view, order, onOrder, screen, enlarged, inWindow, armed, yourTurn, satellites, satelliteActions, localUserId, audioOf, audioActions, cardActions, moderation, presentationProfile, onWatch } = props;
  const [engine] = useState(() => new StageEngine());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const ghostsRef = useRef<HTMLDivElement | null>(null);
  const size = useElementSize(containerRef);
  const [kept, setKept] = useState<string | null>(null);
  const [card, setCard] = useState<{ key: string; byKeyboard: boolean } | null>(null);
  const [drag, setDrag] = useState<{ key: string; order: string[] } | null>(null);
  const [moved, setMoved] = useState("");

  const mode: StageMode = screen ? "rail" : view;
  const byKey = useMemo(() => new Map(faces.map((face) => [face.key, face])), [faces]);
  const joined = useMemo(() => faces.map(faceKey), [faces]);
  const joinedKey = joined.join(" ");
  const handsUp = faces.filter((face) => (face.tile.handOrder ?? 0) > 0).length;
  const names = useMemo(() => shortNames(faces.map(({ key, tile }) => ({ key, name: tile.isLocal ? "You" : tile.displayName }))), [faces]);

  const speakingKey = faces.filter((face) => face.tile.speaking && !face.tile.connecting).map(faceKey).join(" ");
  const speaking = useMemo(() => new Set(speakingKey ? speakingKey.split(" ") : []), [speakingKey]);
  const focus = useCloseUpFocus({ active: mode === "close", people: joined, speaking, self: byKey.has("me") ? "me" : null, kept });
  // Someone kept large who leaves the call is not waited for.
  if (kept && !byKey.has(kept)) setKept(null);

  // ---------- Where everyone goes ----------

  const listed = useMemo(() => (mode === "voices" ? applyOrder(order, joined) : joined), [joined, mode, order]);
  const placedKey = (mode === "voices" && drag ? applyOrder(drag.order, joined) : listed).join(" ");
  const captionsKey = faces.filter(({ tile }) => personNote(tile) || (tile.isLocal && (tile.handOrder ?? 0) > 0)).map(faceKey).join(" ");
  const people = useMemo<StagePerson[]>(() => {
    const captions = new Set(captionsKey.split(" "));
    // Room for "Your turn" is kept while your hand is up, so nobody moves when it comes and goes.
    return (placedKey ? placedKey.split(" ") : []).map((key) => ({ key, isLocal: key === "me", caption: captions.has(key) }));
  }, [captionsKey, placedKey]);

  const slotsRef = useRef<{ focus: string | null; slots: string[] }>({ focus: null, slots: [] });
  const slots = useMemo(
    () => (mode === "close" ? closeUpSlots(slotsRef.current.slots, joinedKey ? joinedKey.split(" ") : [], slotsRef.current.focus, focus) : []),
    [focus, joinedKey, mode],
  );
  // Drops start from where they were, so someone coming or going moves the others little.
  const dropsRef = useRef<{ input: string; layout: StageLayout } | null>(null);
  const dropsInput = `${size.width} ${size.height} ${placedKey} | ${captionsKey}`;
  const resting = useMemo<StageLayout | null>(() => {
    if (!size.width || !size.height) return null;
    if (mode === "drops" && dropsRef.current?.input === dropsInput) return dropsRef.current.layout;
    return layoutStage({ people, width: size.width, height: size.height, view, hasScreen: mode === "rail", focus, slots, previous: dropsRef.current?.layout.places });
  }, [dropsInput, focus, mode, people, size.height, size.width, slots, view]);
  const layout = useMemo(() => (resting ? withSpeakers(resting, people, speaking) : null), [people, resting, speaking]);

  useLayoutEffect(() => {
    engine.attach(containerRef.current, canvasRef.current);
    return () => engine.attach(null, null);
  }, [engine]);

  const shownRef = useRef<{ joinedKey: string; layout: StageLayout; focus: string | null } | null>(null);
  useLayoutEffect(() => {
    if (!layout || !resting) return;
    const before = shownRef.current;
    const swap = layout.mode === "close" && before?.layout.mode === "close" && before.focus && focus && before.focus !== focus && layout.places.has(before.focus);
    let jump: Set<string> | undefined;
    if (swap && !motionIsInstant() && ghostsRef.current) {
      jump = new Set([before.focus!, focus!]);
      for (const key of jump) crossfade(faceRoot(containerRef.current, key), ghostsRef.current);
    }
    // The stage changing size (the sidebar folding, the window resized) is not anyone moving:
    // everyone goes straight to their new place, as the rest of the panel does.
    const resized =
      before !== null &&
      before.joinedKey === joinedKey &&
      before.focus === focus &&
      before.layout.mode === layout.mode &&
      (before.layout.width !== layout.width || before.layout.height !== layout.height);
    engine.setLayout(layout, { instant: !before || resized || (!armed && before.joinedKey !== joinedKey), jump });
    shownRef.current = { joinedKey, layout, focus };
    if (resting.mode === "drops") dropsRef.current = { input: dropsInput, layout: resting };
    slotsRef.current = { focus, slots };
  }, [armed, dropsInput, engine, focus, joinedKey, layout, resting, slots]);

  // ---------- Voices ----------

  const facesRef = useRef(faces);
  facesRef.current = faces;
  useEffect(() => {
    engine.forgetVoices(new Set(facesRef.current.map(faceKey)));
    const follow = (levels: ParticipantVoiceActivityMap) => {
      for (const { key, userId, tile } of facesRef.current) {
        const voice = resolveParticipantVoicePresentation(tile.speaking, levels[userId] ?? (tile.isLocal && localUserId ? levels[localUserId] : undefined));
        engine.setVoice(key, voice.speaking && !tile.connecting, voice.intensity);
      }
    };
    follow(currentVoiceLevels());
    return subscribeVoiceLevels(follow);
    // `speakingKey`: people without a meter are lit by what the call says of them.
  }, [engine, joinedKey, localUserId, speakingKey]);

  // The canvas reads its colours once, so a new theme or speaking colour has to be read again.
  useEffect(() => {
    const observer = new MutationObserver(() => engine.repaint());
    observer.observe(document.documentElement, { attributes: true });
    return () => observer.disconnect();
  }, [engine]);

  // ---------- Your own order in Voices ----------

  const latest = useRef({ joined, order, onOrder, layout, listed });
  latest.current = { joined, order, onOrder, layout, listed };
  const endDragRef = useRef<((commit: boolean) => void) | null>(null);
  const quietClickRef = useRef(false);

  const startDrag = useCallback((key: string, down: React.PointerEvent) => {
    if (down.button !== 0 || !down.isPrimary || endDragRef.current) return;
    const from = { x: down.clientX, y: down.clientY };
    const home = engine.position(key)?.place;
    if (!home) return;
    let picked: string[] | null = null;
    const move = (event: PointerEvent) => {
      if (event.pointerId !== down.pointerId) return;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      if (!picked && Math.hypot(dx, dy) < DRAG_AFTER_PX) return;
      const { joined: present, order: current, layout: now } = latest.current;
      const at = { x: home.x + dx, y: home.y + dy };
      // Rows are places in a list; the nearest one is where it would go.
      const rows = now ? [...now.places.values()] : [];
      const nearest = rows.reduce((best, row, index) => (Math.hypot(row.x - at.x, row.y - at.y) < Math.hypot(rows[best].x - at.x, rows[best].y - at.y) ? index : best), 0);
      const next = moveTo(current, present, key, nearest);
      if (!picked || picked.join(" ") !== next.join(" ")) setDrag({ key, order: next });
      picked = next;
      engine.drag(key, at);
    };
    const end = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("keydown", escape, true);
      endDragRef.current = null;
      if (!picked) return;
      // The click that ends a drag is not a click on the person. After Escape the button may
      // still be down, so this holds until the next press.
      quietClickRef.current = true;
      engine.drag(key, null);
      setDrag(null);
      if (commit) latest.current.onOrder(picked);
    };
    const up = (event: PointerEvent) => { if (event.pointerId === down.pointerId) end(true); };
    const cancel = () => end(false);
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !picked) return;
      event.preventDefault();
      event.stopPropagation();
      end(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("keydown", escape, true);
    endDragRef.current = end;
  }, [engine]);

  // The person in the hand left, or the view changed under it: nothing is moved.
  const dragLost = drag !== null && (mode !== "voices" || !byKey.has(drag.key));
  useEffect(() => {
    if (dragLost) endDragRef.current?.(false);
  }, [dragLost]);
  useEffect(() => () => endDragRef.current?.(false), []);

  const refocusRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    // Moving a row in the list drops its focus; the keyboard goes on from the same person.
    if (refocusRef.current) hitOf(containerRef.current, refocusRef.current)?.focus({ preventScroll: true });
    refocusRef.current = null;
  }, [order]);

  // ---------- What a face does ----------

  const cardAtPointerDownRef = useRef<string | null>(null);
  const openCard = (key: string, byKeyboard: boolean) => setCard((open) => (open?.key === key ? null : { key, byKeyboard }));
  const handlers: FaceActions = {
    pointerDown: (key, event) => {
      quietClickRef.current = false;
      cardAtPointerDownRef.current = card?.key ?? null;
      if (mode === "voices") startDrag(key, event);
    },
    press: (key, byKeyboard) => {
      if (quietClickRef.current && !byKeyboard) return;
      const face = byKey.get(key);
      if (!face) return;
      if (mode === "close") {
        setKept((current) => (current === key ? null : key));
        return;
      }
      if (mode === "rail" && face.share && !face.share.isLocal && !face.share.receiving) {
        onWatch(face.share);
        return;
      }
      // The press that closed this person's card does not open it again.
      if (!byKeyboard && cardAtPointerDownRef.current === key) return;
      if (hasCard(face)) openCard(key, byKeyboard);
    },
    openCard,
    watch: (key) => {
      const share = byKey.get(key)?.share;
      if (share) onWatch(share);
    },
    move: (key, by) => {
      const list = latest.current.listed;
      const at = list.indexOf(key) + by;
      if (at < 0 || at >= list.length) return;
      refocusRef.current = key;
      onOrder(moveTo(order, joined, key, at));
      setMoved(`${names.get(key)}, now ${at + 1} of ${list.length}`);
    },
  };
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const actions = useMemo<FaceActions>(() => ({
    press: (...args) => handlersRef.current.press(...args),
    openCard: (...args) => handlersRef.current.openCard(...args),
    watch: (...args) => handlersRef.current.watch(...args),
    pointerDown: (...args) => handlersRef.current.pointerDown(...args),
    move: (...args) => handlersRef.current.move(...args),
  }), []);

  function hasCard(face: StageFace) {
    if (face.tile.connecting) return false;
    if (audioOf?.(face.userId) || (moderation && !face.tile.isLocal && moderation.canModerate(face.userId))) return true;
    return Object.values(cardActions(face)).some(Boolean);
  }

  const satellitesOf = useStableSatellites(satellites);
  const motion = useStageMotion({ stage: listed.flatMap((key) => byKey.get(key) ?? []) }, faceKey, armed);
  const cardFace = card ? byKey.get(card.key) : undefined;
  const cardAnchor = useMemo(() => ({ current: { getBoundingClientRect: () => (pictureOf(containerRef.current, card?.key) ?? containerRef.current)!.getBoundingClientRect() } }), [card?.key]);
  const large = layout?.title && focus ? byKey.get(focus) : undefined;
  const nameOf = (face: StageFace) => (face.tile.isLocal ? "You" : face.tile.displayName);

  return (
    <div
      ref={containerRef}
      role="group"
      aria-label="People here"
      className="raven-stage absolute inset-0"
      data-dragging={drag ? "" : undefined}
      style={layout?.fontSize ? { "--voice-size": `${layout.fontSize}px` } as React.CSSProperties : undefined}
    >
      <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute left-0 top-0" />
      {layout?.screen && screen ? screen(layout.screen) : null}
      <div ref={ghostsRef} aria-hidden />
      {layout?.title && large ? (
        <CloseUpTitle title={layout.title} face={large} name={nameOf(large)} inWindow={inWindow(large.tile)} kept={kept === large.key} onRelease={() => setKept(null)} onWatch={actions.watch} />
      ) : null}
      {layout ? motion.stage.map(({ key, item, phase }) => {
        const compact = layout.places.get(key)?.compact ?? false;
        const fullName = nameOf(item);
        return (
          <Face
            key={key}
            face={item}
            engine={engine}
            mode={mode}
            compact={compact}
            name={compact ? names.get(key) ?? fullName : fullName}
            fullName={fullName}
            phase={phase}
            speaking={speaking.has(key)}
            pictureElsewhere={enlarged === key ? "stage" : inWindow(item.tile) ? "window" : null}
            handsUp={handsUp}
            yourTurn={key === "me" && yourTurn}
            satellites={satellitesOf(item)}
            satelliteActions={satelliteActions}
            satellitesArmed={armed}
            kept={kept === key}
            hasCard={hasCard(item)}
            cardOpen={card?.key === key}
            dragged={drag?.key === key}
            position={mode === "voices" ? positionIn(listed, key) : null}
            actions={actions}
          />
        );
      }) : null}
      <span className="sr-only" role="status">{moved}</span>

      <Popover open={Boolean(cardFace)} onOpenChange={(open) => { if (!open) setCard(null); }}>
        <PopoverAnchor virtualRef={cardAnchor} />
        {cardFace ? (
          <PopoverContent
            key={cardFace.key}
            // In Voices the name is to the right of the picture, so the card goes below.
            side={mode === "voices" ? "bottom" : "right"}
            align="start"
            updatePositionStrategy="always"
            className="w-72 p-1.5"
            aria-label={nameOf(cardFace)}
            onOpenAutoFocus={focusPanelOnOpen}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (card?.byKeyboard) hitOf(containerRef.current, cardFace.key)?.focus({ preventScroll: true });
            }}
          >
            <PersonCard
              face={cardFace}
              name={nameOf(cardFace)}
              audio={audioOf?.(cardFace.userId)}
              audioActions={audioActions}
              actions={{ ...cardActions(cardFace), keep: mode === "close" ? { kept: kept === cardFace.key, toggle: () => setKept(kept === cardFace.key ? null : cardFace.key) } : undefined }}
              moderation={moderation}
              presentationProfile={presentationProfile}
              onDone={() => setCard(null)}
            />
          </PopoverContent>
        ) : null}
      </Popover>
    </div>
  );
}

// The same object for the same place, so a row that did not move is not drawn again.
const positions = new Map<string, { at: number; of: number }>();
function positionIn(list: readonly string[], key: string) {
  const at = list.indexOf(key) + 1;
  if (!at) return null;
  const id = `${at}/${list.length}`;
  let position = positions.get(id);
  if (!position) positions.set(id, (position = { at, of: list.length }));
  return position;
}

function faceRoot(container: HTMLElement | null, key: string | undefined) {
  return key ? container?.querySelector<HTMLElement>(`[data-face="${CSS.escape(key)}"]`) ?? null : null;
}
const pictureOf = (container: HTMLElement | null, key: string | undefined) => faceRoot(container, key)?.querySelector<HTMLElement>('[data-part="picture"]');
const hitOf = (container: HTMLElement | null, key: string) => faceRoot(container, key)?.querySelector<HTMLElement>('[data-part="hit"]');

/** Close-up: leave a still of a face where it is, and let the face fade in over whoever is there next. */
function crossfade(root: HTMLElement | null, ghosts: HTMLElement) {
  if (!root) return;
  const ghost = root.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("data-face");
  ghost.dataset.ghost = "";
  for (const part of ghost.querySelectorAll('button, .raven-face-corner, [data-part="label"]')) part.remove();
  const picture = ghost.querySelector("[data-video-surface]");
  if (picture) {
    const still = snapshotVideo(root);
    if (still) {
      still.className = picture.className;
      picture.replaceWith(still);
    } else picture.remove();
  }
  ghosts.append(ghost);
  // Its light goes out while the new one comes up.
  requestAnimationFrame(() => ghost.querySelector<HTMLElement>('[data-part="light"]')?.style.setProperty("--glow", "0"));
  window.setTimeout(() => ghost.remove(), CROSSFADE_MS + 40);
  root.querySelector('[data-part="body"]')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: CROSSFADE_MS, easing: "ease-out" });
}

/** One list per person that stays the same object until something in it would be drawn differently. */
function useStableSatellites(satellites: AudioSatellites) {
  const seen = useRef(new Map<string, AudioSatellite[]>());
  return (face: StageFace) => {
    const next = face.tile.isLocal ? satellites.local : satellites.remote.get(face.userId) ?? NO_SATELLITES;
    const before = seen.current.get(face.key);
    if (before && sameSatellites(before, next)) return before;
    seen.current.set(face.key, next);
    return next;
  };
}

function useElementSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setSize((current) => (current.width === element.clientWidth && current.height === element.clientHeight ? current : { width: element.clientWidth, height: element.clientHeight }));
    update();
    // Observers run after layout and before paint. Rendering here puts everyone in their new
    // place in the same frame; left to React's schedule, one frame showed them at their old
    // offsets from a stage edge that had already moved.
    const observer = new ResizeObserver(() => flushSync(update));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}
