import { useEffect, useId, useState } from "react";
import { Smile, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { EmojiPicker } from "@/components/chat/EmojiPicker";
import {
  STATUS_CLEAR_LABEL,
  STATUS_TEXT_MAX,
  statusAudience,
  statusClearsAt,
  statusClearsLine,
  type StatusClearChoice,
} from "@/lib/status";
import { cn } from "@/lib/utils";
import type { RavenShellData } from "./state";

const CLEAR_CHOICES: StatusClearChoice[] = ["1h", "4h", "today", "never"];

/**
 * Type the line you share, pick an emoji and when it clears. It says who will see it
 * before you save, and offers the page where you choose the spaces.
 */
export function StatusDialog({
  open,
  onOpenChange,
  data,
  onChooseSpaces,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: Pick<RavenShellData, "status" | "setStatus" | "clearStatus" | "trees" | "treeDetails" | "labels" | "presence">;
  /** Opens Settings › Status, where the spaces are chosen. */
  onChooseSpaces: () => void;
}) {
  const current = data.status;
  const [text, setText] = useState("");
  const [emoji, setEmoji] = useState("");
  // "keep" leaves the time a status that is already set clears at.
  const [clear, setClear] = useState<StatusClearChoice | "keep">("today");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const textId = useId();
  const clearId = useId();

  useEffect(() => {
    if (!open) return;
    setText(current?.text ?? "");
    setEmoji(current?.emoji ?? "");
    setClear(current?.text || current?.emoji ? (current.clearsAt ? "keep" : "never") : "today");
    setSaving(false);
    // Filled from what is set when it opens, not while it is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const typed = text.replace(/\s+/g, " ").trim();
  const length = Array.from(typed).length;
  const tooLong = length > STATUS_TEXT_MAX;
  const hasLine = Boolean(typed || emoji);
  const hadLine = Boolean(current?.text || current?.emoji);
  const sharedSpaces = data.trees.filter((tree) => data.treeDetails[tree.id]?.viewer?.shareStatus).length;
  const invisible = data.presence?.state === "invisible";
  const keptTime = current?.clearsAt ? statusClearsLine(current.clearsAt, new Date()) : "";

  const save = async () => {
    if (tooLong || saving) return;
    setSaving(true);
    try {
      if (!hasLine) await data.clearStatus();
      else await data.setStatus({ text: typed, emoji, clearsAt: clear === "keep" ? current?.clearsAt ?? null : statusClearsAt(clear, new Date()) });
      onOpenChange(false);
    } catch {
      // Shown as a toast by the shell. The dialog stays so nothing typed is lost.
      setSaving(false);
    }
  };

  const clearNow = async () => {
    setSaving(true);
    try {
      await data.clearStatus();
      onOpenChange(false);
    } catch {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={hadLine ? "Your status" : "Set a status"}>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className="space-y-1.5">
          <label htmlFor={textId} className="sr-only">
            Status
          </label>
          <div className="flex items-center gap-2">
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <Tooltip label={emoji ? "Change emoji" : "Add an emoji"}>
                <PopoverTrigger asChild>
                  <Button type="button" size="icon" variant="secondary" title="" aria-label={emoji ? `Emoji ${emoji}. Change it` : "Add an emoji"}>
                    {emoji ? <span className="text-title-sm leading-none">{emoji}</span> : <Smile className="h-4 w-4" />}
                  </Button>
                </PopoverTrigger>
              </Tooltip>
              <PopoverContent side="bottom" align="start" className="w-auto p-0">
                <EmojiPicker
                  autoFocus
                  onPick={(picked) => {
                    setEmoji(picked);
                    setPickerOpen(false);
                  }}
                />
              </PopoverContent>
            </Popover>
            <div className="relative min-w-0 flex-1">
              <Input
                id={textId}
                value={text}
                maxLength={STATUS_TEXT_MAX + 20}
                placeholder="Say what you’re up to"
                onChange={(event) => setText(event.target.value)}
                className={cn(hasLine && "pr-9")}
              />
              {hasLine ? (
                <button
                  type="button"
                  aria-label="Empty the status"
                  title="Empty"
                  onClick={() => {
                    setText("");
                    setEmoji("");
                  }}
                  className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
          </div>
          <p className={cn("text-right text-caption tabular-nums", tooLong ? "text-destructive" : "text-subtle")}>
            {length} / {STATUS_TEXT_MAX}
          </p>
        </div>

        <div className="flex items-center justify-between gap-4">
          <label htmlFor={clearId} className="text-small font-medium">
            Clear it
          </label>
          <Select value={clear} onValueChange={(value) => setClear(value as StatusClearChoice | "keep")} disabled={!hasLine}>
            <SelectTrigger id={clearId} className="w-52">
              <SelectValue>{clear === "keep" ? keptTime : STATUS_CLEAR_LABEL[clear]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {keptTime ? <SelectItem value="keep">{keptTime}</SelectItem> : null}
              {CLEAR_CHOICES.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {STATUS_CLEAR_LABEL[choice]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-1 text-small text-muted-foreground">
          <p>
            {statusAudience(sharedSpaces, data.labels)}{" "}
            <button type="button" onClick={onChooseSpaces} className="font-medium text-foreground underline-offset-2 hover:underline">
              Choose {data.labels.treePlural.toLowerCase()}
            </button>
          </p>
          <p>{invisible ? "Nobody sees it while you’re Invisible, as now." : "Nobody sees it while you’re Invisible or offline."}</p>
        </div>

        <div className="flex items-center justify-between gap-2">
          {hadLine ? (
            <Button type="button" variant="ghost" disabled={saving} onClick={() => void clearNow()}>
              Clear status
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={tooLong || saving || (!hasLine && !hadLine)}>
              Save
            </Button>
          </div>
        </div>
      </form>
    </Dialog>
  );
}
