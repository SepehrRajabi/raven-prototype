import { useEffect, useRef, useState } from "react";
import { Download, ExternalLink, FolderOpen, Pause, Play, RotateCw, X, type LucideIcon } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { chatApi } from "@/lib/chat/chatApi";
import type { ChatAttachment } from "@/lib/chat/types";
import { fileCardState, onlyShown, speedNote, unsentFileCard, type FileAction, type FileCardState } from "@/lib/files/card";
import { isolated, shortFileName } from "@/lib/files/format";
import { canTransferFiles } from "@/lib/files/available";
import { downloadId, transfers } from "@/lib/files/transfers";
import { useTransfer } from "@/lib/files/useFiles";
import { cn } from "@/lib/utils";
import { FileIcon, FileName } from "./FileName";

const ACTIONS: Record<FileAction, { label: string; icon: LucideIcon }> = {
  download: { label: "Download", icon: Download },
  pause: { label: "Pause", icon: Pause },
  resume: { label: "Resume", icon: Play },
  retry: { label: "Try again", icon: RotateCw },
  cancel: { label: "Cancel download", icon: X },
  stop: { label: "Stop sending", icon: X },
  open: { label: "Open", icon: ExternalLink },
  show: { label: "Show in folder", icon: FolderOpen },
};

/** Says a state once, when it changes. Never the moving numbers, and nothing for what was already there. */
function useAnnouncement(text: string): string {
  const [first] = useState(text);
  const changed = useRef(false);
  if (text !== first) changed.current = true;
  return changed.current ? text : "";
}

/** How a file looks wherever a conversation shows one. */
export function FileCardFrame({ name, card, onAction, busy = false }: { name: string | undefined; card: FileCardState; onAction?: (action: FileAction) => void; busy?: boolean }) {
  const announcement = useAnnouncement(card.announce);
  const note = speedNote(card);
  const spoken = shortFileName(name);
  return (
    <div role="group" aria-label={`File: ${spoken}`} className="w-80 max-w-full rounded-control bg-foreground/[0.05] p-2.5">
      <div className="flex items-center gap-2.5">
        <FileIcon name={name} className="h-6 w-6" />
        <div className="min-w-0 flex-1">
          <FileName name={name} className="text-body font-medium" />
          <Tooltip label={note} side="bottom" align="start">
            {/* A failure is a sentence, so it wraps. Everything else is one short line. */}
            <div className={cn("text-caption tabular-nums", card.failed ? "text-destructive" : "truncate text-muted-foreground")}>{card.status}</div>
          </Tooltip>
        </div>
        {onAction && card.actions.length > 0 ? (
          <div className="flex shrink-0 items-center">
            {card.actions.map((action, index) => {
              const { label, icon: Icon } = ACTIONS[action];
              return (
                // Keyed by place, so focus stays put when Download turns into Pause.
                <Tooltip key={index} label={label}>
                  <button
                    type="button"
                    aria-label={`${label}: ${spoken}`}
                    aria-disabled={busy || undefined}
                    onClick={() => {
                      if (!busy) onAction(action);
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
                  >
                    <Icon className="h-4 w-4" aria-hidden />
                  </button>
                </Tooltip>
              );
            })}
          </div>
        ) : null}
      </div>
      {card.progress !== null ? (
        <div
          role="progressbar"
          aria-label={spoken}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.floor(card.progress * 100)}
          aria-valuetext={[card.status, note].filter(Boolean).join(". ")}
          className="mt-2 h-1 overflow-hidden rounded-full bg-foreground/10"
        >
          <div className={cn("h-full rounded-full", card.failed ? "bg-foreground/25" : "bg-muted-foreground")} style={{ width: `${card.progress * 100}%` }} />
        </div>
      ) : null}
      <span className="sr-only" role="status">{announcement}</span>
    </div>
  );
}

/** Whether Raven will open this file itself. False for programs and scripts, and until it is known. */
function useCanOpen(name: string, wanted: boolean): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void transfers.canOpen(name).then((answer) => {
      if (live) setCan(answer);
    });
    return () => {
      live = false;
    };
  }, [name, wanted]);
  return wanted && can;
}

/** One file in a sent message, with what can be done with it now. */
export function FileCard({ conversationId, attachment, mine }: { conversationId: string; attachment: ChatAttachment; mine: boolean }) {
  const upload = useTransfer(attachment.id);
  const download = useTransfer(downloadId(attachment.id));
  const [busy, setBusy] = useState(false);
  const [stopping, setStopping] = useState(false);
  const known = fileCardState({ attachment, mine, upload, download });
  const card = canTransferFiles ? known : onlyShown(known);
  const canOpen = useCanOpen(download?.name ?? attachment.name ?? "", card.actions.includes("open"));
  const actions = canOpen ? card.actions : card.actions.filter((action) => action !== "open");
  // Pause, resume and retry are about whichever of the two the card is showing.
  const shown = card.actions.includes("stop") ? attachment.id : downloadId(attachment.id);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (error) {
      toast({ title: error instanceof Error && error.message ? error.message : "That didn’t work. Try again.", tone: "error" });
    } finally {
      setBusy(false);
    }
  };

  const act = (action: FileAction) => {
    switch (action) {
      case "download":
        return void run(() => transfers.download({ conversationId, attachmentId: attachment.id, name: attachment.name || "file", size: attachment.size, chunkSize: attachment.chunkSize ?? 0 }));
      case "pause":
        return void run(() => transfers.pause(shown));
      case "resume":
      case "retry":
        return void run(() => transfers.resume(shown));
      case "cancel":
        return void run(() => transfers.cancel(downloadId(attachment.id)));
      case "stop":
        return setStopping(true);
      case "open":
        return void run(() => transfers.open(downloadId(attachment.id)));
      case "show":
        return void run(() => transfers.show(downloadId(attachment.id)));
    }
  };

  // Another of this person's devices may be the one sending; then only the server is told.
  const stop = () => run(() => (transfers.get(attachment.id) ? transfers.cancel(attachment.id) : chatApi.stopFile(conversationId, attachment.id))).then(() => setStopping(false));

  return (
    <>
      <FileCardFrame name={attachment.name} card={{ ...card, actions }} onAction={act} busy={busy} />
      {stopping ? (
        <ConfirmDialog
          open
          onOpenChange={setStopping}
          title={`Stop sending ${isolated(shortFileName(attachment.name, 32))}?`}
          description="Nobody can download it after this. The message stays and says the file was stopped."
          confirmLabel="Stop sending"
          cancelLabel="Keep sending"
          destructive
          busy={busy}
          onConfirm={stop}
        />
      ) : null}
    </>
  );
}

/** A file in a message that has not reached the server yet. */
export function UnsentFileCard({ name, size }: { name: string; size: number }) {
  return <FileCardFrame name={name} card={unsentFileCard(size)} />;
}
