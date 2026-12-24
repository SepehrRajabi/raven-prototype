// Turns the loaded messages of a conversation into the rows the list draws.
//
// The one rule here that is easy to break: how tall a row is may depend only on its own
// message and the message directly before it. The list holds a window of a long
// conversation and adds earlier pages in front as the person scrolls up. A row that
// changed its height when that happened would move the page under the reader's eyes. The
// message after it may change how a row looks (its corner, whose face stands beside it),
// never how tall it is.

import { continuesRun } from "./text";
import { dayLabel, sameDay } from "./time";
import type { ChatMessage, PendingMessage } from "./types";

interface RowPlace {
  key: string;
  dayHeading?: string;
  continuation: boolean;
  /** Nothing of the same run follows: this row has the run's corner and its face. */
  last: boolean;
  /** The key of the run's first row, the same for every row of the run. */
  run: string;
}

export type ChatRow =
  | (RowPlace & { kind: "message"; message: ChatMessage; newDivider: boolean })
  | (RowPlace & { kind: "pending"; pending: PendingMessage; message: ChatMessage; newDivider: false });

export interface RowsInput {
  messages: ChatMessage[];
  pending: PendingMessage[];
  me: string;
  /** The last message that had been read when the conversation was opened, if any were unread. */
  dividerAfterSeq: number | null;
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}

const drafts = new WeakMap<PendingMessage, ChatMessage>();

/**
 * An unsent message in the shape of a sent one, so one component draws both and nothing
 * about the row changes when the server answers. The same object for the same pending
 * message, so its row is not drawn again for nothing.
 */
export function asMessage(pending: PendingMessage, me: string): ChatMessage {
  const known = drafts.get(pending);
  if (known && known.senderId === me) return known;
  const message: ChatMessage = {
    id: pending.clientMessageId,
    conversationId: pending.conversationId,
    seq: Number.MAX_SAFE_INTEGER,
    changedSeq: 0,
    senderId: me,
    senderName: "",
    clientMessageId: pending.clientMessageId,
    kind: "text",
    body: pending.body,
    createdAt: pending.createdAt,
    replyTo: pending.replyTo,
  };
  drafts.set(pending, message);
  return message;
}

export function buildRows({ messages, pending, me, dividerAfterSeq, hasMoreBefore, hasMoreAfter }: RowsInput): ChatRow[] {
  const rows: ChatRow[] = [];
  let previous: ChatMessage | undefined;
  const place = (key: string, message: ChatMessage, newDivider: boolean): RowPlace => {
    const dayHeading = !previous || !sameDay(previous.createdAt, message.createdAt) ? dayLabel(message.createdAt) : undefined;
    const continuation = !dayHeading && !newDivider && continuesRun(previous, message);
    const before = rows[rows.length - 1];
    if (continuation && before) before.last = false;
    return { key, dayHeading, continuation, last: true, run: continuation && before ? before.run : key };
  };
  // While there is history before the loaded window, its oldest message is kept back and
  // not drawn. Drawn, it could only guess at what came before it: whether a new day
  // starts there, whether it continues someone's run. It is drawn once its own
  // predecessor has been loaded.
  const heldBack = hasMoreBefore && messages.length > 1 ? 1 : 0;
  if (heldBack) previous = messages[0];
  for (let index = heldBack; index < messages.length; index += 1) {
    const message = messages[index];
    // "New messages" marks one fixed place: just after the last message that had been read.
    const newDivider = dividerAfterSeq !== null && message.seq > dividerAfterSeq && (!previous || previous.seq <= dividerAfterSeq);
    rows.push({
      // My own messages keep the key they had while pending, so the row does not jump.
      ...place(message.senderId === me ? `c:${message.clientMessageId}` : `m:${message.id}`, message, newDivider),
      kind: "message",
      message,
      newDivider,
    });
    previous = message;
  }
  // Unsent messages always sit at the newest end, whatever part of history is loaded. They
  // take the place and the look they will have once sent.
  if (!hasMoreAfter) {
    for (const item of pending) {
      const message = asMessage(item, me);
      // Written here, by this computer's clock; the one before it may already have the
      // server's time, a moment later. It was still written after it.
      const written = previous && message.createdAt < previous.createdAt ? { ...message, createdAt: previous.createdAt } : message;
      rows.push({ ...place(`c:${item.clientMessageId}`, written, false), kind: "pending", pending: item, message, newDivider: false });
      previous = written;
    }
  }
  return rows;
}
