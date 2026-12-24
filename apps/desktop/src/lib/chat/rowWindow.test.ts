import { describe, expect, test } from "bun:test";
import { buildRows } from "./rows";
import { EMPTY_WINDOW, FIRST_INDEX, MAX_LET_GO, nextWindow, type RowWindow } from "./rowWindow";
import type { ChatMessage } from "./types";

const all: ChatMessage[] = Array.from({ length: 2_600 }, (_, index) => ({
  id: `m${index + 1}`, conversationId: "c", seq: index + 1, changedSeq: index + 1, senderId: index % 3 ? "ava" : "me", senderName: "x", clientMessageId: `k${index + 1}`, kind: "text", body: "x", createdAt: new Date(Date.UTC(2026, 2, 1) + index * 60_000).toISOString(),
}));
const step = (before: RowWindow, messages: ChatMessage[], hasMoreBefore = true) =>
  nextWindow(before, buildRows({ messages, pending: [], me: "me", dividerAfterSeq: null, hasMoreBefore, hasMoreAfter: false }), messages, hasMoreBefore);
const span = (from: number, to: number) => all.slice(from - 1, to);
const seqs = (window: RowWindow) => window.rows.map((row) => row.message.seq);
/** Where a message stands in the list's own count, which is what must not change. */
const indexOf = (window: RowWindow, seq: number) => window.first + seqs(window).indexOf(seq);

describe("the window of rows the list draws", () => {
  test("older messages in front leave every other row its index", () => {
    const before = step(EMPTY_WINDOW, span(501, 550));
    const after = step(before, span(451, 550));
    expect(indexOf(after, 520)).toBe(indexOf(before, 520));
    expect(after.epoch).toBe(before.epoch);
    expect(after.letGo).toBe(0);
    expect(after.whole).toBe(false);
  });

  test("rows the store lets go of stay, with no gap and no copy", () => {
    const before = step(EMPTY_WINDOW, span(1, 600), false);
    const after = step(before, span(202, 601));
    expect(seqs(after)).toEqual(Array.from({ length: 601 }, (_, index) => index + 1));
    expect(after.letGo).toBe(202);
    expect(after.whole).toBe(true);
    expect(indexOf(after, 600)).toBe(indexOf(before, 600));
    // The next message changes nothing about that.
    const next = step(after, span(202, 602));
    expect(seqs(next).length).toBe(602);
    expect(indexOf(next, 600)).toBe(indexOf(before, 600));
  });

  test("scrolling back to them puts the loaded ones in their place", () => {
    const trimmed = step(step(EMPTY_WINDOW, span(1, 600), false), span(202, 601));
    const edited = span(152, 601).map((message) => (message.seq === 180 ? { ...message, body: "edited since" } : message));
    const back = step(trimmed, edited);
    expect(back.letGo).toBe(152);
    expect(indexOf(back, 400)).toBe(indexOf(trimmed, 400));
    expect(back.rows.find((row) => row.message.seq === 180)!.message.body).toBe("edited since");
    const whole = step(back, span(1, 601), false);
    expect(whole.letGo).toBe(0);
    expect(whole.first).toBe(FIRST_INDEX);
    expect(seqs(whole).length).toBe(601);
  });

  test("a deleted message does not stay behind as one let go of", () => {
    const before = step(EMPTY_WINDOW, span(501, 550));
    expect(seqs(before)[0]).toBe(502);
    const after = step(before, span(501, 550).filter((message) => message.seq !== 502));
    expect(seqs(after)[0]).toBe(503);
    expect(indexOf(after, 520)).toBe(indexOf(before, 520));
  });

  test("another part of the conversation, or too many rows let go, starts the list over", () => {
    const before = step(EMPTY_WINDOW, span(1, 60), false);
    expect(step(before, span(900, 950)).epoch).toBe(before.epoch + 1);
    const long = step(EMPTY_WINDOW, span(1, 2_500), false);
    const after = step(long, span(MAX_LET_GO + 101, 2_500));
    expect(after.epoch).toBe(long.epoch + 1);
    expect(after.letGo).toBe(0);
  });

  test("clearing the conversation empties it", () => {
    expect(step(step(EMPTY_WINDOW, span(1, 60), false), [], false).rows).toEqual([]);
  });
});
