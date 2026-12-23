// The files a person has sent and the space they take, as the server counts them.

import { api } from "../api";

export interface FileUsage {
  usedBytes: number;
  /** Absent when this account has no limit. */
  limitBytes?: number;
  /** The administrator lets this account send files. */
  allowed: boolean;
}

export interface SentFile {
  id: string;
  name: string;
  size: number;
  state: "uploading" | "complete" | "stopped" | string;
  createdAt: string;
  /** Where it was sent, while this person can still open it. */
  conversationId?: string;
  messageId?: string;
  seq?: number;
}

export interface SentFiles extends FileUsage {
  /** Largest first. */
  files: SentFile[];
  more: boolean;
}

let usage: FileUsage | null = null;
const listeners = new Set<() => void>();

function setUsage(next: FileUsage | null) {
  usage = next;
  for (const listener of listeners) listener();
}

export const fileUsage = {
  get: () => usage,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Another account's numbers must not stay behind. */
  clear: () => setUsage(null),
};

export const filesApi = {
  /** A page of sent files. It also renews what is known about the space left. */
  async list(offset = 0): Promise<SentFiles> {
    const session = api.getSessionId();
    const answer = await api.call<SentFiles>(`/v1/account/files?offset=${offset}`);
    if (api.getSessionId() === session) setUsage({ usedBytes: answer.usedBytes, limitBytes: answer.limitBytes, allowed: answer.allowed });
    return answer;
  },
  /** Erases every message holding the file, copies included. */
  remove: (id: string): Promise<void> => api.call(`/v1/account/files/${encodeURIComponent(id)}`, { method: "DELETE" }),
};
