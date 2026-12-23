// What is waiting above the composer to go with the next message: images and files
// pasted, dropped or picked. An image sent as a photo is prepared on this computer before
// it can be sent; a file goes as it is, from where it is.
//
// One tray per conversation, kept while the app is open, like the text draft. It lives
// outside React because things arrive from two places (a paste in the composer, a drop
// anywhere on the conversation) and must outlive the composer when the person looks
// elsewhere for a moment.

import { fitName, renamedFile } from "../files/format";
import { isPhotoType } from "../files/limits";
import type { PickedFile } from "../files/transfers";
import type { PrepareMode } from "./attachmentPrep";
import type { PreparedAttachment } from "./types";

/** Where an item's bytes come from, kept so it can be prepared again in another mode. */
export type TraySource =
  | { kind: "bytes"; bytes: ArrayBuffer; name: string; contentType?: string }
  /** `file` is what the engine said about it, where this server takes files. */
  | { kind: "path"; path: string; file?: PickedFile; /** Pasted, and kept by Raven until it is sent. */ staged?: true };

/** How something goes: a photo everyone sees in the conversation, or the file as it is. */
export type SendAs = "photo" | "file";

export interface TrayInput {
  source: TraySource;
  as: SendAs;
}

export interface TrayItem extends TrayInput {
  id: string;
  status: "preparing" | "ready" | "failed";
  prepared?: PreparedAttachment;
  /** Why it could not be prepared, in words. */
  error?: string;
  /** What the person called the file, when they renamed it. */
  name?: string;
}

export interface Tray {
  items: TrayItem[];
  fullQuality: boolean;
}

export interface TrayBackend {
  prepare(source: TraySource, mode: PrepareMode): Promise<PreparedAttachment>;
  /** Keeps pasted bytes on disk until they are sent as a file. Only where files can be sent. */
  stage?(bytes: ArrayBuffer, name: string): Promise<PickedFile>;
  discard(handle: string): Promise<void>;
  /** Lets go of pasted bytes that `stage` kept. */
  unstage?(path: string): Promise<void>;
  /** Settles once it is safe to prepare (the startup sweep has run). */
  ready(): Promise<void>;
}

const EMPTY: Tray = { items: [], fullQuality: false };

let nextId = 0;

/** What a file in the tray is called now. */
export function trayFileName(item: Pick<TrayItem, "name" | "prepared" | "source">): string {
  const { source } = item;
  return item.name ?? item.prepared?.name ?? (source.kind === "bytes" ? source.name : source.file?.name ?? source.path.split(/[\\/]/).pop() ?? "");
}

/** Whether something in the tray could go as a photo too. */
export function couldBePhoto({ source }: Pick<TrayItem, "source">): boolean {
  return isPhotoType((source.kind === "bytes" ? source.contentType : source.file?.contentType) ?? "");
}

function describeFile(file: PickedFile, name: string | undefined): PreparedAttachment {
  return {
    handle: "",
    kind: "file",
    contentType: file.contentType || "application/octet-stream",
    size: file.size,
    name: fitName(name ?? file.name),
    width: 0,
    height: 0,
    placeholder: "",
    animated: false,
    variants: [],
    file,
  };
}

export class TrayStore {
  private readonly trays = new Map<string, Tray>();
  private readonly listeners = new Set<() => void>();
  /** Bumped when an item is prepared again, so an older answer is ignored. */
  private readonly generations = new Map<string, number>();

  constructor(private readonly backend: TrayBackend) {}

  get(conversationId: string): Tray {
    return this.trays.get(conversationId) ?? EMPTY;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private set(conversationId: string, tray: Tray) {
    if (tray.items.length === 0 && !tray.fullQuality) this.trays.delete(conversationId);
    else this.trays.set(conversationId, tray);
    for (const listener of this.listeners) listener();
  }

  private patch(conversationId: string, id: string, patch: Partial<TrayItem>) {
    const tray = this.get(conversationId);
    if (!tray.items.some((item) => item.id === id)) return;
    this.set(conversationId, { ...tray, items: tray.items.map((item) => (item.id === id ? { ...item, ...patch } : item)) });
  }

  /** The item will not be sent. Pasted bytes go too; any other file is left where it is. */
  private drop(item: Pick<TrayItem, "prepared" | "source">) {
    this.release(item);
    if (item.source.kind === "path" && item.source.staged) void this.backend.unstage?.(item.source.path).catch(() => undefined);
  }

  /** Lets go of what was prepared for a photo. A file is left where it is. */
  private release(item: Pick<TrayItem, "prepared"> | undefined) {
    if (item?.prepared?.handle) void this.backend.discard(item.prepared.handle).catch(() => undefined);
  }

  /**
   * Adds what was pasted, dropped or picked, up to `max` items in the tray. Returns how
   * many were left out for being over that.
   */
  add(conversationId: string, inputs: TrayInput[], max: number): number {
    const tray = this.get(conversationId);
    const room = Math.max(max - tray.items.length, 0);
    const taken = inputs.slice(0, room).map(({ source, as }): TrayItem => ({ id: `tray-${(nextId += 1)}`, source, as, status: "preparing" }));
    if (taken.length) {
      this.set(conversationId, { ...tray, items: [...tray.items, ...taken] });
      for (const item of taken) void this.prepare(conversationId, item.id);
    }
    return inputs.length - taken.length;
  }

  private async prepareAs(item: TrayItem, mode: PrepareMode): Promise<{ prepared: PreparedAttachment; source?: TraySource }> {
    const { source } = item;
    if (item.as === "photo") {
      await this.backend.ready();
      return { prepared: await this.backend.prepare(source, mode) };
    }
    if (source.kind === "path") {
      if (!source.file) throw new Error("That file couldn’t be read.");
      return { prepared: describeFile(source.file, item.name) };
    }
    if (!this.backend.stage) throw new Error("Files can’t be sent from here.");
    const file = await this.backend.stage(source.bytes, source.name);
    // From here on it is a file like any other. Its type is what the clipboard said.
    const contentType = source.contentType || file.contentType;
    return { prepared: describeFile({ ...file, contentType }, item.name), source: { kind: "path", path: file.path, file: { ...file, contentType }, staged: true } };
  }

  private async prepare(conversationId: string, id: string) {
    const generation = (this.generations.get(id) ?? 0) + 1;
    this.generations.set(id, generation);
    const item = this.get(conversationId).items.find((candidate) => candidate.id === id);
    if (!item) return;
    const mode: PrepareMode = this.get(conversationId).fullQuality ? "full" : "standard";
    try {
      const { prepared, source } = await this.prepareAs(item, mode);
      const now = this.get(conversationId).items.find((candidate) => candidate.id === id);
      if (!now || this.generations.get(id) !== generation) {
        // Removed, or asked for again another way, while it was being prepared.
        if (now) this.release({ prepared });
        else this.drop({ prepared, source: source ?? item.source });
        return;
      }
      // It may have been renamed in the meantime.
      this.patch(conversationId, id, { status: "ready", prepared: now.name && prepared.file ? { ...prepared, name: now.name } : prepared, error: undefined, ...(source ? { source } : {}) });
    } catch (error) {
      if (this.generations.get(id) !== generation) return;
      const fallback = item.as === "photo" ? "Couldn’t get that image ready." : "Couldn’t read that file.";
      this.patch(conversationId, id, { status: "failed", prepared: undefined, error: error instanceof Error ? error.message : fallback });
    }
  }

  remove(conversationId: string, id: string) {
    const tray = this.get(conversationId);
    const item = tray.items.find((candidate) => candidate.id === id);
    if (!item) return;
    this.generations.delete(id);
    this.drop(item);
    this.set(conversationId, { ...tray, items: tray.items.filter((candidate) => candidate.id !== id) });
  }

  /** Sends things another way than they would go: a photo as the file it is, or back. */
  sendAs(conversationId: string, ids: string[], as: SendAs) {
    const tray = this.get(conversationId);
    const changing = tray.items.filter((item) => ids.includes(item.id) && item.as !== as && (as === "file" || couldBePhoto(item)));
    if (changing.length === 0) return;
    for (const item of changing) this.release(item);
    this.set(conversationId, { ...tray, items: tray.items.map((item) => (changing.includes(item) ? { ...item, as, status: "preparing", prepared: undefined, error: undefined } : item)) });
    for (const item of changing) void this.prepare(conversationId, item.id);
  }

  /** Renames a file for everyone who gets it. The one on this computer keeps its name. */
  rename(conversationId: string, id: string, typed: string) {
    const item = this.get(conversationId).items.find((candidate) => candidate.id === id);
    const name = renamedFile(typed);
    if (!item || item.as !== "file" || !name) return;
    this.patch(conversationId, id, { name, ...(item.prepared ? { prepared: { ...item.prepared, name } } : {}) });
  }

  /** Full quality: not resized or re-encoded. Every photo in the tray is prepared again. */
  setFullQuality(conversationId: string, fullQuality: boolean) {
    const tray = this.get(conversationId);
    if (tray.fullQuality === fullQuality) return;
    const photos = tray.items.filter((item) => item.as === "photo");
    for (const item of photos) this.release(item);
    this.set(conversationId, { fullQuality, items: tray.items.map((item) => (item.as === "photo" ? { ...item, status: "preparing", prepared: undefined, error: undefined } : item)) });
    for (const item of photos) void this.prepare(conversationId, item.id);
  }

  /** Empties the tray and lets its files go. */
  clear(conversationId: string) {
    const tray = this.get(conversationId);
    for (const item of tray.items) {
      this.generations.delete(item.id);
      this.drop(item);
    }
    this.set(conversationId, { ...tray, items: [] });
  }

  /** Empties every tray: the account changed. */
  clearAll() {
    for (const conversationId of [...this.trays.keys()]) this.clear(conversationId);
  }

  /**
   * Hands over everything prepared, for sending, and empties the tray. The files now
   * belong to the outgoing message, so they are not discarded here.
   */
  take(conversationId: string): PreparedAttachment[] {
    const tray = this.get(conversationId);
    const prepared = tray.items.flatMap((item) => (item.prepared ? [item.prepared] : []));
    for (const item of tray.items) this.generations.delete(item.id);
    this.set(conversationId, { ...tray, items: [] });
    return prepared;
  }
}

/** Whether the tray can go with a message: nothing still preparing and nothing failed. */
export function trayReady(tray: Tray): boolean {
  return tray.items.every((item) => item.status === "ready");
}
