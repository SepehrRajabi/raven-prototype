// Keeps the list still while its window of messages moves.

import type { ChatRow } from "./rows";
import type { ChatMessage } from "./types";

/** The list counts rows from here, leaving room to add older ones in front. */
export const FIRST_INDEX = 1_000_000;
/** Rows kept in front of the loaded messages, at most. Past this the list starts over. */
export const MAX_LET_GO = 2_000;

export interface RowWindow {
  /** What the list draws: rows the store has let go of, then the loaded ones. */
  rows: ChatRow[];
  /** How many of them the store no longer has. */
  letGo: number;
  /** The index of the first row. It moves when rows are added in front, so the others keep theirs. */
  first: number;
  /** Changes when this is a different part of the conversation: the list starts over. */
  epoch: number;
  /** The rows reach back to the first message, whether or not the store still has it. */
  whole: boolean;
}

export const EMPTY_WINDOW: RowWindow = { rows: [], letGo: 0, first: FIRST_INDEX, epoch: 0, whole: false };

/**
 * The next window, after `rows` were built anew from `messages`.
 *
 * Rows added in front move the first index back by as many. When the store lets go of its
 * oldest messages, their rows stay in the list: react-virtuoso loses track of its heights
 * when rows go from the front, and draws nothing until the next scroll. They are far above
 * the view, and scrolling towards them loads them again, which replaces them.
 */
export function nextWindow(before: RowWindow, rows: ChatRow[], messages: ChatMessage[], hasMoreBefore: boolean): RowWindow {
  const whole = !hasMoreBefore;
  if (rows.length === 0 || before.rows.length === 0) return { ...before, whole, rows, letGo: 0 };
  const oldest = messages[0];
  if (hasMoreBefore && oldest) {
    // The oldest loaded message is not drawn from the store (see buildRows). If its row is
    // still here, everything up to it joins on to the loaded rows without a gap.
    let join = -1;
    for (let index = 0; index < before.rows.length; index += 1) {
      const row = before.rows[index];
      if (row.kind !== "message" || row.message.seq > oldest.seq) break;
      join = row.message.id === oldest.id ? index : -1;
    }
    if (join >= 0 && join < MAX_LET_GO) return { ...before, rows: [...before.rows.slice(0, join + 1), ...rows], letGo: join + 1 };
    if (join >= MAX_LET_GO) return { rows, letGo: 0, first: FIRST_INDEX, epoch: before.epoch + 1, whole };
  }
  const first = before.rows[0].key;
  if (first === rows[0].key) return { ...before, whole, rows, letGo: 0 };
  const added = rows.findIndex((row) => row.key === first);
  if (added > 0) return { ...before, whole, rows, letGo: 0, first: before.first - added };
  // The first row itself was deleted.
  const dropped = before.rows.findIndex((row) => row.key === rows[0].key);
  if (dropped > 0) return { ...before, whole, rows, letGo: 0, first: before.first + dropped };
  return { rows, letGo: 0, first: FIRST_INDEX, epoch: before.epoch + 1, whole };
}
