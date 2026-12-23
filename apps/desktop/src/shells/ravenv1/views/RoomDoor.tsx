import { useEffect, useState } from "react";
import { Hand, MicOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import type { NestDoor } from "@/lib/api";
import { failureText } from "@/lib/chat/errors";
import { BUILTIN_SCENES, MADE_WITH_LABEL } from "@/lib/scenes/builtin";
import { cn } from "@/lib/utils";

const DOOR_NOTE: Partial<Record<NestDoor, string>> = {
  knock: "Knock first. Someone inside lets you in.",
  quiet: "Quiet room. You join muted.",
};

const DOOR_OPTIONS: { id: NestDoor; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "knock", label: "Knock first" },
  { id: "quiet", label: "Quiet" },
];

/** A room's rule on its row, in a word. An open door shows nothing; the tooltip says what it means. */
export function DoorMark({ door }: { door: NestDoor | undefined }) {
  const note = door ? DOOR_NOTE[door] : undefined;
  if (!note) return null;
  const Icon = door === "knock" ? Hand : MicOff;
  const label = DOOR_OPTIONS.find((option) => option.id === door)?.label;
  return (
    <Tooltip label={note}>
      <span tabIndex={0} role="note" aria-label={note} className="mr-2 flex h-7 shrink-0 items-center gap-1.5 rounded-control px-1.5 text-caption text-subtle">
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {label}
      </span>
    </Tooltip>
  );
}

function DoorControl({ value, onChange }: { value: NestDoor; onChange: (door: NestDoor) => void }) {
  return (
    <div className="space-y-1.5">
      <span className="block text-small text-muted-foreground">Door</span>
      <div role="radiogroup" aria-label="Door" className="flex rounded-control bg-background/60 p-0.5">
        {DOOR_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={value === option.id}
            onClick={() => onChange(option.id)}
            className={cn(
              "h-7 flex-1 rounded-chip px-2 text-small transition-colors",
              value === option.id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="min-h-5 text-caption text-muted-foreground">{DOOR_NOTE[value] ?? " "}</p>
    </div>
  );
}

/** Whether the room is drawn as a place, and which one. "" is off. */
function SceneControl({ value, onChange }: { value: string; onChange: (scene: string) => void }) {
  const chosen = BUILTIN_SCENES.find((scene) => scene.id === value);
  return (
    <div className="space-y-1.5">
      <label className="flex items-center justify-between gap-3 text-small text-muted-foreground">
        Show this room as a place
        <Switch checked={value !== ""} onCheckedChange={(on) => onChange(on ? BUILTIN_SCENES[0].id : "")} />
      </label>
      {value !== "" ? (
        <>
          <div role="radiogroup" aria-label="Scene" className="flex rounded-control bg-background/60 p-0.5">
            {BUILTIN_SCENES.map((scene) => (
              <button
                key={scene.id}
                type="button"
                role="radio"
                aria-checked={value === scene.id}
                onClick={() => onChange(scene.id)}
                className={cn(
                  "h-7 flex-1 rounded-chip px-2 text-small transition-colors",
                  value === scene.id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {scene.name}
              </button>
            ))}
          </div>
          <p className="text-caption text-muted-foreground">
            {chosen ? `${MADE_WITH_LABEL[chosen.madeWith]}. People appear as figures and can take a seat.` : "This scene needs a newer Raven."}
          </p>
        </>
      ) : null}
    </div>
  );
}

/** Name and door of a room, for making one or changing one. */
export function RoomDialog({
  open,
  onOpenChange,
  title,
  description,
  initialName = "",
  initialDoor = "open",
  initialScene,
  placeholder,
  submitLabel,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  initialName?: string;
  initialDoor?: NestDoor;
  /** The room's scene, "" when off. Undefined hides the control (a new room, or a server without scenes). */
  initialScene?: string;
  placeholder?: string;
  submitLabel: string;
  /** `scene` is passed only when it changed. */
  onSubmit: (name: string, door: NestDoor, scene?: string) => Promise<void>;
}) {
  const [name, setName] = useState(initialName);
  const [door, setDoor] = useState<NestDoor>(initialDoor);
  const [scene, setScene] = useState(initialScene ?? "");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setDoor(initialDoor);
    setScene(initialScene ?? "");
    setError("");
  }, [initialDoor, initialName, initialScene, open]);

  const sceneChanged = initialScene !== undefined && scene !== initialScene;
  const changed = name.trim() !== initialName || door !== initialDoor || sceneChanged;
  const ready = name.trim() !== "" && changed && !working;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} description={description} widthClassName="max-w-sm">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          setWorking(true);
          setError("");
          void onSubmit(name.trim(), door, sceneChanged ? scene : undefined)
            .then(() => onOpenChange(false))
            .catch((failure) => setError(failureText(failure, "Couldn’t save that.")))
            .finally(() => setWorking(false));
        }}
      >
        <label className="block space-y-1.5 text-small text-muted-foreground">
          Name
          <Input value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={80} placeholder={placeholder} autoFocus />
        </label>
        <DoorControl value={door} onChange={setDoor} />
        {initialScene !== undefined ? <SceneControl value={scene} onChange={setScene} /> : null}
        {error ? <p className="text-small text-destructive" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" disabled={!ready}>{working ? "Saving…" : submitLabel}</Button>
        </div>
      </form>
    </Dialog>
  );
}
