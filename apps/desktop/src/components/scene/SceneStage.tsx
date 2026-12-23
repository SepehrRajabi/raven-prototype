import { useMemo, type CSSProperties } from "react";
import { Armchair, ChevronDown, LayoutGrid } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip } from "@/components/ui/tooltip";
import { VoiceModerationItems, type VoiceModeration } from "@/components/media/VoiceModeration";
import type { NativeMediaTile } from "@/components/media/useNativeMediaTiles";
import { stripSidecarIdentity } from "@/lib/mediaIdentity";
import { FIGURE_ASPECT, figureAnchorShare, figureBoxShare } from "@/lib/scenes/figureFrame";
import { layoutScene, nearestFreePlace, type SceneFigure } from "@/lib/scenes/layout";
import type { StageScene } from "@/lib/scenes/types";
import { cn } from "@/lib/utils";
import { Figure } from "./Figure";

/** Something worth seeing on the tile stage, such as a share or a camera. */
export type SceneVideoLine = { text: string; onSee: () => void };

/**
 * The room drawn as a place: the picture, people as line figures where they sit or
 * stand, and whatever stands in front of them. Moving is silent: nobody is told who sat
 * where or next to whom.
 */
export function SceneStage({ scene, people, moderation, voteToRemove, localUserId, videoLine }: {
  scene: StageScene;
  /** One entry per person (their camera tile, which stands for them in the call). */
  people: NativeMediaTile[];
  moderation?: VoiceModeration;
  voteToRemove: (person: NativeMediaTile) => (() => void) | undefined;
  localUserId?: string;
  videoLine: SceneVideoLine | null;
}) {
  const { manifest, places } = scene;
  const byKey = useMemo(() => new Map(people.map((person) => [person.key, person])), [people]);
  const figures = useMemo(
    () => layoutScene(manifest, people.map((person) => ({ id: person.key, place: places.get(stripSidecarIdentity(person.participantId)) }))),
    [manifest, people, places],
  );
  const occupied = new Set(figures.flatMap((figure) => (figure.place ? [figure.place.id] : [])));
  const free = manifest.places.filter((place) => !occupied.has(place.id));

  return (
    <div className="relative flex h-full items-center justify-center [container-type:size]">
      <div
        className="relative overflow-hidden rounded-card bg-background"
        style={{ aspectRatio: `${manifest.width} / ${manifest.height}`, width: `min(100cqw, 100cqh * ${manifest.width / manifest.height})` }}
      >
        <img src={manifest.backdrop} alt="" className="absolute inset-0 h-full w-full select-none" draggable={false} />
        {free.map((place) => (
          <Tooltip key={place.id} label={`Sit on ${place.label}`}>
            <button
              type="button"
              aria-label={`Sit on ${place.label}`}
              onClick={() => scene.sit(place.id)}
              className="absolute h-7 w-7 -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed border-white/35 transition-colors hover:border-solid hover:border-white/80 hover:bg-white/10"
              style={{ left: `${(place.x / manifest.width) * 100}%`, top: `${(place.y / manifest.height) * 100}%`, zIndex: 1000 }}
            />
          </Tooltip>
        ))}
        {figures.map((figure) => {
          const person = byKey.get(figure.id);
          return person ? (
            <PlacedFigure
              key={figure.id}
              figure={{ ...figure, left: figure.x / manifest.width, top: figure.y / manifest.height }}
              person={person}
              aspect={manifest.height / manifest.width}
              moderation={moderation}
              onVoteToRemove={voteToRemove(person)}
              isLocal={person.isLocal || stripSidecarIdentity(person.participantId) === localUserId}
            />
          ) : null;
        })}
        {manifest.foreground ? (
          <img src={manifest.foreground} alt="" className="pointer-events-none absolute inset-0 h-full w-full select-none" style={{ zIndex: 999 }} draggable={false} />
        ) : null}
        {videoLine || scene.note ? (
          <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 flex-col items-center gap-1.5" style={{ zIndex: 1001 }}>
            {scene.note ? (
              <p role="alert" className="animate-fade-in rounded-full bg-popover px-3 py-1.5 text-caption text-popover-foreground shadow-raised">{scene.note}</p>
            ) : null}
            {videoLine ? (
              <p role="status" className="flex animate-fade-in items-center gap-2 rounded-full bg-popover py-1 pl-3 pr-1 text-caption text-popover-foreground shadow-raised">
                <span>{videoLine.text}</span>
                <Button variant="secondary" size="xs" className="rounded-full" onClick={videoLine.onSee}>See it</Button>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PlacedFigure({ figure, person, aspect, moderation, onVoteToRemove, isLocal }: {
  /** `left` and `top` are the anchor as shares of the picture. */
  figure: SceneFigure & { left: number; top: number };
  person: NativeMediaTile;
  /** The picture's height over its width. */
  aspect: number;
  moderation?: VoiceModeration;
  onVoteToRemove?: () => void;
  isLocal: boolean;
}) {
  const heightShare = figure.scale * figureBoxShare(figure.pose);
  const name = isLocal ? "You" : person.displayName;
  const muted = person.audioMuted || Boolean(person.serverMuted);
  const deafened = Boolean(person.deafened || person.serverDeafened);
  const hand = (person.handOrder ?? 0) > 0;
  const states = [
    person.connecting ? "connecting" : null,
    person.speaking ? "speaking" : null,
    deafened ? "deafened" : muted ? "muted" : null,
    hand ? "would like to speak" : null,
    person.away ? "back in a bit" : null,
  ].filter(Boolean);
  const label = [name, figure.place ? `on ${figure.place.label}` : "standing", ...states].join(", ");
  const canModerate = Boolean(moderation) && !isLocal && moderation!.canModerate(stripSidecarIdentity(person.participantId));
  const body = (
    <>
      <Figure
        pose={figure.pose}
        facing={figure.facing}
        gesture={{ speaking: person.speaking, intensity: person.speakingIntensity, muted, deafened, hand, connecting: Boolean(person.connecting) }}
      />
      <span
        className={cn(
          "pointer-events-none absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded-chip bg-black/55 px-1.5 text-caption",
          person.away || person.connecting ? "text-muted-foreground" : "text-white",
        )}
      >
        {name}
        {person.away && !person.connecting ? " · Back in a bit" : ""}
      </span>
    </>
  );
  const frame: CSSProperties = {
    left: `${figure.left * 100}%`,
    top: `${figure.top * 100}%`,
    height: `${heightShare * 100}%`,
    width: `${heightShare * FIGURE_ASPECT * aspect * 100}%`,
    transform: `translate(-50%, -${figureAnchorShare(figure.pose) * 100}%)`,
    zIndex: figure.z,
  };
  const className = "absolute block rounded-sm";
  if (!canModerate && !onVoteToRemove) {
    return (
      <span role="img" tabIndex={0} aria-label={label} className={className} style={frame} data-figure>
        {body}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={label} className={className} style={frame} data-figure>
          {body}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        <DropdownMenuLabel>{person.displayName}</DropdownMenuLabel>
        {canModerate ? <VoiceModerationItems person={person} moderation={moderation!} /> : null}
        {canModerate && onVoteToRemove ? <DropdownMenuSeparator /> : null}
        {onVoteToRemove ? <DropdownMenuItem onSelect={onVoteToRemove}>Vote to remove from call…</DropdownMenuItem> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The scene's header controls: sit or stand, choose a seat by name, and switch to tiles. */
export function SceneControls({ scene, people }: { scene: StageScene; people: NativeMediaTile[] }) {
  const { manifest, places } = scene;
  const local = people.find((person) => person.isLocal);
  const localPlace = local ? places.get(stripSidecarIdentity(local.participantId)) : undefined;
  const seated = Boolean(localPlace && manifest.places.some((place) => place.id === localPlace));
  const occupied = new Set<string>();
  for (const person of people) {
    const place = places.get(stripSidecarIdentity(person.participantId));
    if (place && !person.isLocal) occupied.add(place);
  }
  const nearest = nearestFreePlace(manifest, occupied);
  return (
    <>
      {seated ? (
        <Button variant="ghost" size="sm" onClick={scene.stand}>Stand up</Button>
      ) : (
        <Button variant="ghost" size="sm" disabled={!nearest} onClick={() => nearest && scene.sit(nearest.id)}>
          <Armchair className="h-4 w-4" />
          Take a seat
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" aria-label="Choose a seat">
            Choose a seat
            <ChevronDown className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {manifest.places.map((place) => {
            const mine = place.id === localPlace;
            const taken = occupied.has(place.id);
            return (
              <DropdownMenuItem key={place.id} disabled={mine || taken} onSelect={() => scene.sit(place.id)}>
                <span className="flex-1">{seatName(place.label)}</span>
                {mine ? <span className="text-caption text-muted-foreground">You’re here</span> : taken ? <span className="text-caption text-muted-foreground">Taken</span> : null}
              </DropdownMenuItem>
            );
          })}
          {seated ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={scene.stand}>Stand up</DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      <Tooltip label="Show as tiles" side="bottom">
        <Button variant="ghost" size="icon-sm" aria-label="Show as tiles" onClick={scene.showTiles}>
          <LayoutGrid className="h-4 w-4" />
        </Button>
      </Tooltip>
    </>
  );
}

/** "the armchair" as a menu item: "Armchair". */
function seatName(label: string) {
  const name = label.replace(/^the /, "");
  return name.charAt(0).toUpperCase() + name.slice(1);
}
