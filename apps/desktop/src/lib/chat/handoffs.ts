// Files whose upload has not been handed to the transfer engine yet.
//
// A file's bytes go up after its message is sent, and the pending message that knows
// where the file is goes away the moment the message arrives, sometimes by an event that
// overtakes the answer to the send. So what the upload needs is written down before the
// message is sent, and crossed out once the engine has taken the file over. If Raven
// closes in between, the next start finds it here and carries on.

import type { PickedFile } from "../files/transfers";
import type { OutboxStorage } from "./outbox";

export interface Handoff {
  conversationId: string;
  clientMessageId: string;
  attachmentId: string;
  /** What the file is called for everyone else. */
  name: string;
  file: PickedFile;
  chunkSize: number;
  /** The message is known to have arrived. */
  sent: boolean;
}

const STORAGE_PREFIX = "raven.chat.uploads.";
const storageKey = (scope: string) => `${STORAGE_PREFIX}${scope}`;

const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function readPickedFile(value: unknown): PickedFile | null {
  if (!value || typeof value !== "object") return null;
  const { path, name, size, modifiedMs, contentType } = value as Partial<PickedFile>;
  if (!isString(path) || !path || !isString(name) || !isNumber(size) || !isNumber(modifiedMs) || !isString(contentType)) return null;
  return { path, name, size, modifiedMs, contentType };
}

function readHandoff(value: unknown): Handoff | null {
  if (!value || typeof value !== "object") return null;
  const { conversationId, clientMessageId, attachmentId, name, file, chunkSize, sent } = value as Partial<Handoff>;
  const picked = readPickedFile(file);
  if (!picked || !isString(conversationId) || !isString(clientMessageId) || !isString(attachmentId) || !isString(name) || !isNumber(chunkSize)) return null;
  return { conversationId, clientMessageId, attachmentId, name, file: picked, chunkSize, sent: sent === true };
}

export function clearHandoffs(storage: OutboxStorage, scope: string): void {
  try {
    storage.removeItem(storageKey(scope));
  } catch {
    // Nothing to clear.
  }
}

export class HandoffLedger {
  private records: Handoff[] = [];

  constructor(private readonly storage: OutboxStorage | null, private readonly scope: string) {
    try {
      const saved: unknown = JSON.parse(storage?.getItem(storageKey(scope)) ?? "null");
      if (Array.isArray(saved)) this.records = saved.map(readHandoff).filter((record): record is Handoff => record !== null);
    } catch {
      // Unreadable: those files stay unsent, and their cards offer to stop them.
    }
  }

  all(): readonly Handoff[] {
    return this.records;
  }

  has(attachmentId: string): boolean {
    return this.records.some((record) => record.attachmentId === attachmentId);
  }

  /** Written before the message is sent. The same file again replaces what was there. */
  add(records: Handoff[]) {
    if (records.length === 0) return;
    const ids = new Set(records.map((record) => record.attachmentId));
    this.save([...this.records.filter((record) => !ids.has(record.attachmentId)), ...records]);
  }

  /** The message arrived. Returns its files. */
  markSent(clientMessageId: string): Handoff[] {
    const mine = this.records.filter((record) => record.clientMessageId === clientMessageId);
    if (mine.some((record) => !record.sent)) this.save(this.records.map((record) => (record.clientMessageId === clientMessageId ? { ...record, sent: true } : record)));
    return mine.map((record) => ({ ...record, sent: true }));
  }

  forget(attachmentId: string) {
    if (this.has(attachmentId)) this.save(this.records.filter((record) => record.attachmentId !== attachmentId));
  }

  forgetMessage(clientMessageId: string) {
    if (this.records.some((record) => record.clientMessageId === clientMessageId)) this.save(this.records.filter((record) => record.clientMessageId !== clientMessageId));
  }

  private save(records: Handoff[]) {
    this.records = records;
    if (!this.storage) return;
    try {
      if (records.length === 0) this.storage.removeItem(storageKey(this.scope));
      else this.storage.setItem(storageKey(this.scope), JSON.stringify(records));
    } catch {
      // Storage is full or unavailable: it holds for this session.
    }
  }
}
