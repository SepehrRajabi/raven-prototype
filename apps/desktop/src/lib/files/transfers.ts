// Files on their way: the page's side of the native transfer engine (src-tauri/src/transfers).
//
// The engine moves the bytes and keeps its own records across restarts; the page only
// says what to move and draws what it is told. One store holds what the engine last said
// about each transfer, and each card listens to its own, so progress (up to four times a
// second for each file) redraws one card and nothing else.

import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { listen as tauriListen } from "@tauri-apps/api/event";
import { logUiError } from "../diagnostics";
import { asciiJson } from "../chat/attachmentPrep";

/** Whose transfers these are. `server` is the API's base address. */
export interface TransferAccount {
  server: string;
  userId: string;
}

/** A file on this computer that the person picked, dropped or pasted. */
export interface PickedFile {
  path: string;
  name: string;
  size: number;
  modifiedMs: number;
  contentType: string;
}

export type TransferErrorCode =
  | "changed"
  | "missing"
  | "disk-full"
  | "denied"
  | "gone"
  | "stopped"
  | "quota"
  | "not-allowed"
  | "network"
  | "io"
  | "invalid";

export interface Transfer {
  /** The attachment's id for an upload, `d:` and that id for a download. */
  id: string;
  kind: "upload" | "download";
  conversationId: string;
  attachmentId: string;
  name: string;
  size: number;
  doneBytes: number;
  /** Smoothed; 0 while nothing moves. */
  bytesPerSecond: number;
  state: "queued" | "running" | "waiting" | "paused" | "complete" | "failed";
  waitingFor: "network" | "sender" | null;
  /** Held back because of a call. */
  slowed: boolean;
  error: { code: TransferErrorCode | string; message: string } | null;
  /** Where a finished download is. */
  path: string | null;
}

export interface DownloadSettings {
  folder: string;
  askEachTime: boolean;
}

export interface UploadRequest {
  conversationId: string;
  attachmentId: string;
  /** What the file is called for everyone else; may differ from its name on this computer. */
  name: string;
  file: PickedFile;
  chunkSize: number;
}

export interface DownloadRequest {
  conversationId: string;
  attachmentId: string;
  name: string;
  size: number;
  chunkSize: number;
}

/** A refused command. `message` is a finished sentence for the person. */
export class TransferError extends Error {
  constructor(readonly code: string, message: string, readonly retryAfterSeconds?: number) {
    super(message);
    this.name = "TransferError";
  }
}

export function asTransferError(error: unknown): TransferError {
  if (error instanceof TransferError) return error;
  const { code, message, retryAfterSeconds } = (error && typeof error === "object" ? error : {}) as { code?: unknown; message?: unknown; retryAfterSeconds?: unknown };
  return new TransferError(typeof code === "string" ? code : "unknown", typeof message === "string" && message ? message : "That didn’t work. Try again.", typeof retryAfterSeconds === "number" ? retryAfterSeconds : undefined);
}

export const downloadId = (attachmentId: string) => `d:${attachmentId}`;

/** The most pasted bytes that can be kept until they are sent. */
export const MAX_STAGED_BYTES = 64 * 1024 * 1024;

export interface NativeBridge {
  invoke<T>(command: string, args?: Record<string, unknown> | Uint8Array, options?: { headers: Record<string, string> }): Promise<T>;
  listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

const tauriBridge: NativeBridge = {
  invoke: (command, args, options) => tauriInvoke(command, args, options),
  listen: (event, handler) => tauriListen(event, ({ payload }) => handler(payload as never)),
};

export class TransferStore {
  private readonly transfers = new Map<string, Transfer>();
  private readonly listeners = new Map<string, Set<() => void>>();
  /** Counts what the engine has said about each transfer, to tell an answer it has already overtaken. */
  private readonly told = new Map<string, number>();
  /** Shown from here while the engine is being asked to start them. */
  private readonly provisional = new Set<string>();
  private readonly openable = new Map<string, Promise<boolean>>();
  private account: TransferAccount | null = null;
  /** The engine has this account's session. Until then nothing can be handed to it. */
  private connected = false;
  private listening: Promise<unknown> | null = null;
  /** Connecting and disconnecting go one at a time, in the order asked. */
  private connecting: Promise<void> = Promise.resolve();

  constructor(private readonly bridge: NativeBridge = tauriBridge) {}

  // ---- reading ----------------------------------------------------------------------

  get(id: string): Transfer | undefined {
    return this.transfers.get(id);
  }

  /** Hears about one transfer only. */
  subscribe(id: string, listener: () => void): () => void {
    const set = this.listeners.get(id) ?? new Set();
    set.add(listener);
    this.listeners.set(id, set);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.listeners.get(id) === set) this.listeners.delete(id);
    };
  }

  private put(transfer: Transfer) {
    this.transfers.set(transfer.id, transfer);
    this.tell(transfer.id);
  }

  private drop(id: string) {
    this.provisional.delete(id);
    if (this.transfers.delete(id)) this.tell(id);
  }

  private tell(id: string) {
    for (const listener of [...(this.listeners.get(id) ?? [])]) listener();
  }

  private toldAbout(id: string) {
    this.told.set(id, (this.told.get(id) ?? 0) + 1);
  }

  private onChanged = (changed: Transfer[]) => {
    if (!this.account) return;
    for (const transfer of changed) {
      this.toldAbout(transfer.id);
      this.provisional.delete(transfer.id);
      this.put(transfer);
      // The message already says the file was stopped, or was deleted with it. There is
      // nothing left to move. A download that is gone may still have a card to say so on.
      const code = transfer.state === "failed" ? transfer.error?.code : undefined;
      if (code === "stopped" || (code === "gone" && transfer.kind === "upload")) {
        void this.cancel(transfer.id).catch(() => undefined);
      }
    }
  };

  private onRemoved = ({ id }: { id: string }) => {
    this.toldAbout(id);
    this.drop(id);
  };

  // ---- the account ------------------------------------------------------------------

  /** Whose transfers run now, with their session. Again with the same account when the session changes. */
  connect(next: TransferAccount, token: string): Promise<void> {
    const same = this.account?.server === next.server && this.account.userId === next.userId;
    if (!same) this.clear();
    const account = same ? this.account! : next;
    this.account = account;
    return this.inOrder(async () => {
      this.listening ??= Promise.all([
        this.bridge.listen<Transfer[]>("transfers:changed", this.onChanged),
        this.bridge.listen<{ id: string }>("transfers:removed", this.onRemoved),
      ]);
      await this.listening;
      const before = new Map(this.told);
      this.connected = false;
      const list = await this.bridge.invoke<Transfer[]>("transfer_connect", { account, token });
      if (this.account !== account) return;
      this.connected = true;
      this.take(list, before);
    });
  }

  /**
   * Stops this account's transfers and keeps them for its next sign-in. `forget` also
   * drops the records, for a deleted account. Does nothing when nobody is connected.
   */
  disconnect(forget = false): Promise<void> {
    const account = this.account;
    if (!account) return this.connecting;
    this.account = null;
    this.connected = false;
    this.clear();
    return this.inOrder(() => this.bridge.invoke<void>("transfer_disconnect", { account, forget }));
  }

  private inOrder(run: () => Promise<void>): Promise<void> {
    this.connecting = this.connecting.then(run).catch((error: unknown) => {
      // Only the code: nothing here may carry the session into a log.
      logUiError("file transfers could not be connected", new Error(asTransferError(error).code));
    });
    return this.connecting;
  }

  private clear() {
    for (const id of [...this.transfers.keys()]) this.drop(id);
    this.told.clear();
  }

  /** Replaces what is known with a list, except where an event has already said something newer. */
  private take(list: Transfer[], before: ReadonlyMap<string, number>) {
    const overtaken = (id: string) => this.told.get(id) !== before.get(id);
    const listed = new Set(list.map((transfer) => transfer.id));
    for (const id of [...this.transfers.keys()]) if (!listed.has(id) && !overtaken(id) && !this.provisional.has(id)) this.drop(id);
    for (const transfer of list) {
      if (overtaken(transfer.id)) continue;
      this.provisional.delete(transfer.id);
      this.put(transfer);
    }
  }

  /** Asks which downloads are still where they were saved. */
  async refresh(): Promise<void> {
    const { account } = this;
    if (!account) return;
    const before = new Map(this.told);
    const list = await this.command<Transfer[]>("transfer_list", { account });
    if (this.account === account) this.take(list, before);
  }

  // ---- commands ---------------------------------------------------------------------

  private async command<T>(name: string, args: Record<string, unknown> | Uint8Array = {}, headers?: Record<string, string>): Promise<T> {
    try {
      return await (headers ? this.bridge.invoke<T>(name, args, { headers }) : this.bridge.invoke<T>(name, args));
    } catch (error) {
      throw asTransferError(error);
    }
  }

  /** Waits for a connection being made. Without one the engine would refuse, as if the file were at fault. */
  private async ready(account: TransferAccount) {
    await this.connecting;
    if (this.account !== account || !this.connected) throw new TransferError("not-connected", "Raven isn’t connected to the server. Try again in a moment.");
  }

  private signedIn(): TransferAccount {
    if (!this.account) throw new TransferError("not-connected", "Sign in to send and download files.");
    return this.account;
  }

  /** Runs a command that answers with a transfer, unless an event has said something newer by then. */
  private async change(id: string, name: string, args: Record<string, unknown>): Promise<Transfer | null> {
    const { account } = this;
    const before = this.told.get(id);
    const transfer = await this.command<Transfer | null>(name, args);
    if (transfer && this.account === account && this.told.get(id) === before) {
      this.provisional.delete(id);
      this.put(transfer);
    }
    return transfer;
  }

  /** Starts sending a file the server has already been told about. The same one twice is one upload. */
  async upload(request: UploadRequest): Promise<void> {
    const account = this.signedIn();
    const id = request.attachmentId;
    if (!this.transfers.has(id)) {
      // Shown at once, so its card never passes through "not being sent".
      this.provisional.add(id);
      this.put({ id, kind: "upload", conversationId: request.conversationId, attachmentId: id, name: request.name, size: request.file.size, doneBytes: 0, bytesPerSecond: 0, state: "queued", waitingFor: null, slowed: false, error: null, path: null });
    }
    try {
      await this.ready(account);
      await this.change(id, "transfer_upload", { account, ...request });
    } catch (error) {
      if (this.provisional.has(id)) this.drop(id);
      throw asTransferError(error);
    }
  }

  /** False when the person closed the save dialog. */
  async download(request: DownloadRequest): Promise<boolean> {
    const account = this.signedIn();
    await this.ready(account);
    return (await this.change(downloadId(request.attachmentId), "transfer_download", { account, ...request })) !== null;
  }

  async pause(id: string): Promise<void> {
    await this.change(id, "transfer_pause", { id });
  }

  /** Also tries a failed one again. */
  async resume(id: string): Promise<void> {
    await this.change(id, "transfer_resume", { id });
  }

  /** Gives a transfer up. For an upload the message stays and says the file was stopped. */
  async cancel(id: string): Promise<void> {
    await this.command<void>("transfer_cancel", { id });
    this.toldAbout(id);
    this.drop(id);
  }

  /** After its message was deleted: an unfinished upload has nowhere to go. */
  async abandon(attachmentId: string): Promise<void> {
    const transfer = this.get(attachmentId);
    if (transfer && transfer.state !== "complete") await this.cancel(attachmentId);
  }

  /** Shows a saved file in the file manager. One that has gone stops being shown as saved. */
  show(id: string): Promise<void> {
    return this.withSaved("transfer_show", id);
  }

  open(id: string): Promise<void> {
    return this.withSaved("transfer_open", id);
  }

  private async withSaved(command: string, id: string) {
    try {
      await this.command<void>(command, { id });
    } catch (error) {
      void this.refresh().catch(() => undefined);
      throw error;
    }
  }

  /** Whether a file of this name may be opened from Raven. Programs and scripts may not. */
  canOpen(name: string): Promise<boolean> {
    const dot = name.lastIndexOf(".");
    const key = dot < 0 ? "" : name.slice(dot).toLowerCase();
    let answer = this.openable.get(key);
    if (!answer) {
      answer = this.command<boolean>("transfer_can_open", { name }).catch(() => {
        this.openable.delete(key);
        return false;
      });
      this.openable.set(key, answer);
    }
    return answer;
  }

  pickFiles(): Promise<PickedFile[]> {
    return this.command("transfer_pick_files");
  }

  inspectPaths(paths: string[]): Promise<PickedFile[]> {
    return this.command("transfer_inspect_paths", { paths });
  }

  clipboardFiles(): Promise<PickedFile[]> {
    return this.command("transfer_clipboard_files");
  }

  /** Keeps pasted bytes on this computer until they are sent. */
  stage(bytes: ArrayBuffer, name: string): Promise<PickedFile> {
    return this.command("transfer_stage", new Uint8Array(bytes), { "X-Raven-File": asciiJson({ name }) });
  }

  /** Lets go of pasted bytes that were kept and will not be sent. */
  discard(path: string): Promise<void> {
    return this.command("transfer_discard", { path });
  }

  downloadSettings(): Promise<DownloadSettings> {
    return this.command("transfer_settings_get");
  }

  setAskEachTime(askEachTime: boolean): Promise<DownloadSettings> {
    return this.command("transfer_settings_set", { askEachTime });
  }

  /** Null when the person closed the picker. */
  pickFolder(): Promise<DownloadSettings | null> {
    return this.command("transfer_pick_folder");
  }

  /**
   * Saves a copy of the account's data, straight to disk. Null when the person closed the
   * save dialog. `onProgress` hears how much has arrived.
   */
  async exportAccount(account: TransferAccount, token: string, onProgress: (receivedBytes: number) => void): Promise<string | null> {
    const stop = await this.bridge.listen<{ receivedBytes: number }>("account-export:progress", ({ receivedBytes }) => onProgress(receivedBytes));
    try {
      return await this.command<string | null>("account_export_download", { account, token });
    } finally {
      stop();
    }
  }
}

export const transfers = new TransferStore();
