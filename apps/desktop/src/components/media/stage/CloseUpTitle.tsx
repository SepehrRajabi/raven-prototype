import { Pin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { personNote } from "../stageState";
import { FaceMarks, NoteLine } from "./Face";
import type { StageLayout } from "./layouts";
import type { StageFace } from "./stageTypes";

/** Close-up: the name of whoever is large, and what is worth knowing about them, on one line below it. */
export function CloseUpTitle({ title, face, name, inWindow, kept, onRelease, onWatch }: {
  title: NonNullable<StageLayout["title"]>;
  face: StageFace;
  name: string;
  inWindow: boolean;
  kept: boolean;
  onRelease: () => void;
  onWatch: (key: string) => void;
}) {
  const note = personNote(face.tile);
  // A long name is written smaller, then on two lines, so it is never cut where it could be read.
  const fontSize = Math.max(22, Math.min(title.fontSize, Math.floor(title.width / (name.length * 0.56))));
  return (
    <div className="raven-stage-title" style={{ width: title.width, height: title.height, transform: `translate(${title.x}px, ${title.y}px)` }}>
      <div className="flex h-[54px] items-end">
        <h2 key={face.key} className="raven-stage-title-name" style={{ fontSize }}><bdi>{name}</bdi></h2>
      </div>
      <div className="mt-1.5 flex h-[22px] items-center gap-2 text-small text-muted-foreground">
        <FaceMarks face={face} note={null} pictureElsewhere={inWindow ? "window" : null} onWatch={onWatch} />
        {note ? <NoteLine note={note} /> : null}
        {kept ? (
          <Button variant="ghost" size="xs" className="-ml-2 animate-fade-in" title="Follow whoever speaks" aria-label={`${name} is kept here. Follow whoever speaks`} onClick={onRelease}>
            <Pin className="h-3.5 w-3.5" />
            Kept here
          </Button>
        ) : null}
      </div>
    </div>
  );
}
