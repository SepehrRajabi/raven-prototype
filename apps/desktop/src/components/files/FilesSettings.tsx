import { useCallback, useEffect, useRef, useState } from "react";
import { MessageSquare, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { failureText } from "@/lib/chat/errors";
import type { ChatStore } from "@/lib/chat/store";
import { fullTime, listTime } from "@/lib/chat/time";
import type { ChatState } from "@/lib/chat/types";
import { filesApi, type FileUsage, type SentFile } from "@/lib/files/filesApi";
import { fileSize, isolated, shortFileName } from "@/lib/files/format";
import { usageLine } from "@/lib/files/limits";
import { transfers, type DownloadSettings } from "@/lib/files/transfers";
import { DELETE_FILE_TEXT } from "@/lib/files/warnings";
import { cn } from "@/lib/utils";
import { SettingsHint, SettingsPage, SettingsRow, SettingsRows, SettingsSection, SettingsToggleRow } from "@/shells/ravenv1/SettingsScaffold";
import type { RavenShellData, RavenView } from "@/shells/ravenv1/state";
import { useChatState } from "@/shells/ravenv1/useChat";
import { FileIcon, FileName } from "./FileName";

function Storage({ usage }: { usage: FileUsage }) {
  const { usedBytes, limitBytes, allowed } = usage;
  const full = allowed && limitBytes !== undefined && usedBytes >= limitBytes;
  const line = usageLine(usage);
  return (
    <div className="space-y-2 rounded-card bg-secondary/50 px-4 py-3">
      <p className="text-body tabular-nums">{line}</p>
      {allowed && limitBytes ? (
        <div role="meter" aria-label="Storage used" aria-valuemin={0} aria-valuemax={limitBytes} aria-valuenow={Math.min(usedBytes, limitBytes)} aria-valuetext={line} className="h-1.5 overflow-hidden rounded-full bg-foreground/10">
          <div className={cn("h-full rounded-full", full ? "bg-warning" : "bg-muted-foreground")} style={{ width: `${Math.min(usedBytes / limitBytes, 1) * 100}%` }} />
        </div>
      ) : null}
      {!allowed ? <p className="text-caption text-muted-foreground">Sending files is turned off for your account.</p> : null}
      {full ? <p className="text-caption text-warning">It’s full. Delete a file below to send another.</p> : null}
    </div>
  );
}

/** Where a file was sent, in the words the sidebar uses, or null when it can't be opened any more. */
function placeOf(file: SentFile, state: ChatState | null, data: RavenShellData): string | null {
  const summary = file.conversationId ? state?.conversations[file.conversationId]?.summary : undefined;
  if (!summary) return null;
  if (summary.kind === "dm" && summary.peer) return data.getPerson(summary.peer.id)?.name ?? summary.name;
  return summary.name;
}

function SentFileRow({ file, place, onOpen, onDelete }: { file: SentFile; place: string | null; onOpen?: () => void; onDelete: () => void }) {
  const spoken = shortFileName(file.name);
  const state = file.state === "uploading" ? "Still being sent" : file.state === "stopped" ? "Stopped before it was fully sent" : "";
  return (
    <li className="flex min-h-14 items-center gap-3 px-4 py-2">
      <FileIcon name={file.name} className="h-5 w-5" />
      <div className="min-w-0 flex-1">
        <FileName name={file.name} className="text-body" />
        <p className="flex min-w-0 gap-1 text-caption text-muted-foreground">
          <span className="shrink-0 tabular-nums">{fileSize(file.size)} · <time dateTime={file.createdAt} title={fullTime(file.createdAt)}>{listTime(Date.parse(file.createdAt))}</time> ·</span>
          <bdi className="truncate">{state || place || "A conversation you can’t open now"}</bdi>
        </p>
      </div>
      <div className="flex shrink-0">
        {onOpen ? (
          <Tooltip label="Open message">
            <Button size="icon-sm" variant="ghost" title="" aria-label={`Open the message with ${spoken}`} onClick={onOpen}><MessageSquare className="h-4 w-4" /></Button>
          </Tooltip>
        ) : null}
        <Tooltip label="Delete">
          <Button size="icon-sm" variant="ghost" title="" aria-label={`Delete ${spoken}`} onClick={onDelete}><Trash2 className="h-4 w-4" /></Button>
        </Tooltip>
      </div>
    </li>
  );
}

function DownloadsSection() {
  const [settings, setSettings] = useState<DownloadSettings | null>(null);
  useEffect(() => {
    let live = true;
    void transfers.downloadSettings().then((next) => live && setSettings(next), () => undefined);
    return () => {
      live = false;
    };
  }, []);
  const change = async (work: () => Promise<DownloadSettings | null>) => {
    try {
      const next = await work();
      if (next) setSettings(next);
    } catch (error) {
      toast({ title: failureText(error, "Couldn’t save that setting."), tone: "error" });
    }
  };
  return (
    <SettingsSection title="Downloads">
      <SettingsRows>
        <SettingsRow
          label="Folder"
          description={<bdi className="block select-text break-all">{settings?.folder ?? "…"}</bdi>}
          control={<Button size="sm" variant="secondary" aria-label="Change the download folder" onClick={() => void change(() => transfers.pickFolder())}>Change</Button>}
        />
        <SettingsToggleRow
          label="Ask where to save each file"
          checked={settings?.askEachTime ?? false}
          disabled={!settings}
          onChange={(next) => void change(() => transfers.setAskEachTime(next))}
        />
      </SettingsRows>
      <SettingsHint>Nothing downloads until you ask for it.</SettingsHint>
    </SettingsSection>
  );
}

/** Settings › Files: the storage your files take, what you've sent, and where downloads go. */
export function FilesSettingsPage({ chat, data, onNavigate }: { chat: ChatStore | null; data: RavenShellData; onNavigate?: (view: RavenView) => void }) {
  const state = useChatState(chat);
  const [usage, setUsage] = useState<FileUsage | null>(null);
  const [files, setFiles] = useState<SentFile[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState("");
  const [deleting, setDeleting] = useState<SentFile | null>(null);
  const [working, setWorking] = useState(false);
  const live = useRef(true);

  const load = useCallback(async (offset: number) => {
    setLoading(true);
    setFailed("");
    try {
      const page = await filesApi.list(offset);
      if (!live.current) return;
      setUsage(page);
      setMore(page.more);
      // A file sent or deleted meanwhile moves the pages, so one can come twice.
      setFiles((current) => (offset === 0 ? page.files : [...current, ...page.files.filter((file) => !current.some((known) => known.id === file.id))]));
    } catch (error) {
      if (live.current) setFailed(failureText(error, "Couldn’t load your files."));
    } finally {
      if (live.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    void load(0);
    return () => {
      live.current = false;
    };
  }, [load]);

  const remove = async () => {
    if (!deleting) return;
    setWorking(true);
    // Its message goes, so whatever that was still sending has nowhere to go. A message
    // that isn't loaded is fine too: the engine is told at its next piece.
    const message = deleting.conversationId ? state?.conversations[deleting.conversationId]?.messages.find((item) => item.id === deleting.messageId) : undefined;
    const uploads = message?.attachments?.filter((attachment) => attachment.kind === "file").map((attachment) => attachment.id) ?? [];
    try {
      await filesApi.remove(deleting.id);
      for (const id of uploads) void transfers.abandon(id).catch(() => undefined);
      setDeleting(null);
      await load(0);
    } catch (error) {
      toast({ title: failureText(error, "Couldn’t delete that file."), tone: "error" });
    } finally {
      setWorking(false);
    }
  };

  return (
    <SettingsPage title="Files">
      <SettingsSection title="Storage">
        {usage ? <Storage usage={usage} /> : null}
        <SettingsHint>Files you’ve sent count until you delete them. Files other people send you don’t.</SettingsHint>
      </SettingsSection>
      <SettingsSection title="Files you’ve sent">
        {files.length > 0 ? (
          <ul className="divide-y divide-border/70 overflow-hidden rounded-card bg-secondary/50">
            {files.map((file) => {
              const { conversationId, seq } = file;
              return (
                <SentFileRow
                  key={file.id}
                  file={file}
                  place={placeOf(file, state, data)}
                  onOpen={onNavigate && conversationId ? () => onNavigate({ kind: "chat", id: conversationId, at: seq }) : undefined}
                  onDelete={() => setDeleting(file)}
                />
              );
            })}
          </ul>
        ) : !loading && !failed ? (
          <p className="text-small text-muted-foreground">Nothing yet. Files you send in a conversation are listed here, largest first.</p>
        ) : null}
        {loading && files.length === 0 ? <p className="text-small text-muted-foreground" role="status">Loading…</p> : null}
        {failed ? (
          <div className="flex items-center gap-3">
            <p role="alert" className="text-small text-destructive">{failed}</p>
            <Button size="sm" variant="secondary" onClick={() => void load(files.length)}>Try again</Button>
          </div>
        ) : more ? (
          <Button size="sm" variant="secondary" disabled={loading} onClick={() => void load(files.length)}>{loading ? "Loading…" : "Show more"}</Button>
        ) : null}
      </SettingsSection>
      <DownloadsSection />
      {deleting ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !working) setDeleting(null);
          }}
          title={`Delete ${isolated(shortFileName(deleting.name, 32))}?`}
          description={DELETE_FILE_TEXT}
          confirmLabel="Delete"
          destructive
          busy={working}
          onConfirm={remove}
        />
      ) : null}
    </SettingsPage>
  );
}
