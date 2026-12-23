import { useRef, useState } from "react";
import { Image as ImageIcon, Loader2, Pencil, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/tooltip";
import { couldBePhoto, trayFileName, type TrayItem } from "@/lib/chat/tray";
import { fileSize, shortFileName, splitFileName } from "@/lib/files/format";
import type { FileProblem } from "@/lib/files/limits";
import { FileIcon, FileName } from "./FileName";

const actionClass = "flex h-7 w-7 shrink-0 items-center justify-center rounded-control text-subtle transition-colors hover:bg-accent hover:text-foreground";

/** The box a file's name is changed in. Enter or leaving it keeps the name, Escape doesn't. */
function RenameField({ name, onDone }: { name: string; onDone: (typed: string | null) => void }) {
  const done = useRef(false);
  const finish = (typed: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(typed);
  };
  return (
    <Input
      autoFocus
      dir="auto"
      defaultValue={name}
      aria-label="File name"
      spellCheck={false}
      className="h-7 px-2 text-small"
      // The extension is left out of the selection, so typing doesn't take it away.
      onFocus={(event) => event.currentTarget.setSelectionRange(0, splitFileName(name).stem.length)}
      onBlur={(event) => finish(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        finish(event.key === "Enter" ? event.currentTarget.value : null);
      }}
    />
  );
}

/** One file waiting to be sent: what it is called, how big it is, and why it can't go when it can't. */
export function TrayFile({
  item,
  problem,
  canBePhoto,
  onRename,
  onSendAsPhoto,
  onRemove,
  onOpenSettings,
}: {
  item: TrayItem;
  problem?: FileProblem;
  /** This server shows photos in the conversation, so an image has the choice. */
  canBePhoto: boolean;
  onRename: (typed: string) => void;
  onSendAsPhoto: () => void;
  onRemove: () => void;
  /** Settings › Files: what takes the space, and deleting it. */
  onOpenSettings: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const pencil = useRef<HTMLButtonElement>(null);
  const name = trayFileName(item);
  const spoken = shortFileName(name);
  const wrong = item.error ? { text: item.error, settings: false } : problem;
  return (
    <li className="py-1">
      <div className="flex items-center gap-2.5">
        <FileIcon name={name} className="h-5 w-5" />
        {renaming ? (
          <div className="min-w-0 flex-1">
            <RenameField
              name={name}
              onDone={(typed) => {
                if (typed !== null) onRename(typed);
                setRenaming(false);
                requestAnimationFrame(() => pencil.current?.focus());
              }}
            />
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <FileName name={name} className="text-small font-medium" />
            {item.prepared ? <span className="shrink-0 text-caption tabular-nums text-subtle">{fileSize(item.prepared.size)}</span> : null}
          </div>
        )}
        {item.status === "preparing" ? (
          <span role="status" aria-label="Getting the file ready"><Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden /></span>
        ) : null}
        <div className="flex shrink-0">
          {canBePhoto && couldBePhoto(item) ? (
            <Tooltip label="Send as photo">
              <button type="button" aria-label={`Send as photo: ${spoken}`} onClick={onSendAsPhoto} className={actionClass}><ImageIcon className="h-3.5 w-3.5" aria-hidden /></button>
            </Tooltip>
          ) : null}
          <Tooltip label="Rename">
            <button ref={pencil} type="button" aria-label={`Rename ${spoken}`} onClick={() => setRenaming(true)} className={actionClass}><Pencil className="h-3.5 w-3.5" aria-hidden /></button>
          </Tooltip>
          <Tooltip label="Remove">
            <button type="button" aria-label={`Remove ${spoken}`} onClick={onRemove} className={actionClass}><X className="h-4 w-4" aria-hidden /></button>
          </Tooltip>
        </div>
      </div>
      {wrong ? (
        <p role="alert" className="ps-[30px] text-caption text-destructive">
          {wrong.text}
          {wrong.settings ? (
            <>
              {" "}
              <button type="button" onClick={onOpenSettings} className="rounded-chip text-foreground underline underline-offset-4 transition-colors hover:text-muted-foreground">Settings › Files</button>
            </>
          ) : null}
        </p>
      ) : null}
    </li>
  );
}
