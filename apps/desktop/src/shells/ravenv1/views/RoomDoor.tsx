import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { NestDoor } from "@/lib/api";
import { failureText } from "@/lib/chat/errors";
import { cn } from "@/lib/utils";

const DOOR_NOTE: Record<NestDoor, string> = {
  open: "Members walk in.",
  knock: "Someone inside lets people in.",
  quiet: "Everyone joins muted.",
};

const DOOR_OPTIONS: { id: NestDoor; label: string }[] = [
  { id: "open", label: "Open" },
  { id: "knock", label: "Knock first" },
  { id: "quiet", label: "Quiet" },
];

export function DoorControl({ value, onChange }: { value: NestDoor; onChange: (door: NestDoor) => void }) {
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
              "h-8 flex-1 rounded-chip px-2 text-small transition-colors",
              value === option.id ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        ))}
      </div>
      <p className="text-caption text-muted-foreground">{DOOR_NOTE[value]}</p>
    </div>
  );
}

/** Name and door of a new room. Changing one is in its settings (`RoomSettingsDialog`). */
export function RoomDialog({
  open,
  onOpenChange,
  title,
  description,
  placeholder,
  submitLabel,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  placeholder?: string;
  submitLabel: string;
  onSubmit: (name: string, door: NestDoor) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [door, setDoor] = useState<NestDoor>("open");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setName("");
    setDoor("open");
    setError("");
  }, [open]);

  const ready = name.trim() !== "" && !working;
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title} description={description} widthClassName="max-w-sm">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!ready) return;
          setWorking(true);
          setError("");
          void onSubmit(name.trim(), door)
            .then(() => onOpenChange(false))
            .catch((failure) => setError(failureText(failure, "Couldn’t save that.")))
            .finally(() => setWorking(false));
        }}
      >
        <label className="block space-y-1.5 text-small text-muted-foreground">
          Name
          <Input value={name} onChange={(event) => setName(event.currentTarget.value)} maxLength={80} placeholder={placeholder} dir="auto" autoFocus />
        </label>
        <DoorControl value={door} onChange={setDoor} />
        {error ? <p className="text-small text-destructive" role="alert">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" disabled={!ready}>{working ? "Saving…" : submitLabel}</Button>
        </div>
      </form>
    </Dialog>
  );
}
