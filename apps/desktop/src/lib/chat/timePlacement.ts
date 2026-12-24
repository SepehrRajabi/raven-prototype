// Where a message's time goes, and which way its text reads.

import { parseMessage, type Inline } from "./format";

export type TimePlace =
  /** At the end of the last line of text. It takes a line of its own only when it does not fit. */
  | "line"
  /** On a line of its own, under something that is not text. */
  | "below"
  /** Over the corner of a picture that stands without a bubble. */
  | "over";

export type Direction = "ltr" | "rtl";

const LETTER = /\p{L}/u;
const RTL_LETTER = /[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

function firstLetter(nodes: Inline[]): string | undefined {
  for (const node of nodes) {
    // Names, code and addresses keep a direction of their own and do not decide the line's.
    if (node.type === "mention" || node.type === "code" || node.type === "link") continue;
    const found = node.type === "text" ? LETTER.exec(node.text)?.[0] : firstLetter(node.children);
    if (found) return found;
  }
  return undefined;
}

/** The direction a line takes from its first letter, as `dir="auto"` would. */
export function lineDirection(nodes: Inline[]): Direction {
  const letter = firstLetter(nodes);
  return letter && RTL_LETTER.test(letter) ? "rtl" : "ltr";
}

/** The direction of a whole message: that of its first line that has any letters. */
export function bodyDirection(body: string): Direction {
  for (const block of parseMessage(body)) {
    if (block.type !== "paragraph") continue;
    const letter = firstLetter(block.children);
    if (letter) return RTL_LETTER.test(letter) ? "rtl" : "ltr";
  }
  return "ltr";
}

export interface TimeInput {
  body: string;
  /** Emoji alone, drawn large and without a bubble. */
  bareEmoji?: boolean;
  /** Pictures alone, drawn without a bubble. */
  barePictures?: boolean;
  deleted?: boolean;
  /** Something is drawn after the text: a link's card, or a poll in place of it. */
  after?: boolean;
  /** There are reactions, and the time shares their line. */
  reactions?: boolean;
}

export function timePlace({ body, bareEmoji, barePictures, deleted, after, reactions }: TimeInput): TimePlace {
  if (barePictures) return "over";
  if (deleted) return "line";
  if (bareEmoji || after || reactions || body.trim() === "") return "below";
  const blocks = parseMessage(body);
  return blocks[blocks.length - 1]?.type === "paragraph" ? "line" : "below";
}
