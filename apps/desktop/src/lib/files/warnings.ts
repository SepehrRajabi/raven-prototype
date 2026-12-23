// What people are told about copies of files: a forwarded or saved file goes when its
// sender deletes the original, and what was downloaded stays where it is.

import type { ChatMessage } from "../chat/types";

/** True of every file someone may have downloaded, whoever deletes it. */
export const DOWNLOADS_STAY = "Copies already downloaded stay on people’s computers.";

const holdsFile = (message: Pick<ChatMessage, "attachments" | "deletedAt">) => !message.deletedAt && Boolean(message.attachments?.some((attachment) => attachment.kind === "file"));

/**
 * What to say when copying messages, or null when none holds someone else's file. The
 * original's sender is named only if this person may know who that is.
 */
export function copyWarning(messages: Array<ChatMessage | undefined>, me: string): string | null {
  const owners = new Map<string, string>();
  let files = 0;
  for (const message of messages) {
    if (!message || !holdsFile(message)) continue;
    const { origin } = message;
    const senderId = origin ? origin.senderId : message.senderId;
    if (senderId === me) continue;
    files += message.attachments!.filter((attachment) => attachment.kind === "file").length;
    owners.set(senderId ?? "", (origin ? origin.senderName : message.senderName) || "the sender");
  }
  if (files === 0) return null;
  if (owners.size > 1) return "If the people who sent these files delete them, your copies go too. Download them to keep them.";
  const [name] = owners.values();
  return files === 1
    ? `If ${name} deletes this file, your copy goes too. Download it to keep it.`
    : `If ${name} deletes these files, your copies go too. Download them to keep them.`;
}

/** The body of "Delete this message for everyone?". */
export function deleteForEveryoneText(message: Pick<ChatMessage, "attachments" | "origin" | "body">): string {
  const attachments = message.attachments ?? [];
  const files = attachments.filter((attachment) => attachment.kind === "file").length;
  const others = attachments.length - files;
  const text = message.body.trim() ? " and text" : "";
  const what = files && others
    ? (text ? "Its images, files and text are" : "Its images and files are")
    : files ? `Its ${files === 1 ? "file" : "files"}${text} ${files === 1 && !text ? "is" : "are"}`
    : others ? "Its images and text are" : "Its text is";
  // The server erases every copy of an original. A copy goes alone.
  const copies = message.origin ? "The original and any other copies stay." : "Copies that people forwarded or saved are deleted too.";
  return `${what} erased for everyone in the conversation and can’t be brought back. ${copies}${files ? ` ${DOWNLOADS_STAY}` : ""} A note stays where it was.`;
}

/** The body of "Delete <file>?" in Settings, where the message isn't there to be seen. */
export const DELETE_FILE_TEXT = `The message it was sent in is deleted for everyone and can’t be brought back. Copies that people forwarded or saved are deleted too. ${DOWNLOADS_STAY}`;
