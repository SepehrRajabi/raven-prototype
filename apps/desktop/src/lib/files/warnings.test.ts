import { describe, expect, test } from "bun:test";
import type { ChatMessage } from "../chat/types";
import { copyWarning, deleteForEveryoneText } from "./warnings";

const message = (senderId: string, senderName: string, kinds: string[], more: Partial<ChatMessage> = {}) =>
  ({ id: "m", senderId, senderName, attachments: kinds.map((kind, index) => ({ id: `${index}`, kind })), body: "", ...more }) as unknown as ChatMessage;

describe("copying someone else's file", () => {
  test("names who can take it back", () => {
    expect(copyWarning([message("ava", "Ava", ["file"])], "me")).toBe("If Ava deletes this file, your copy goes too. Download it to keep it.");
    expect(copyWarning([message("ava", "Ava", ["file", "file"])], "me")).toBe("If Ava deletes these files, your copies go too. Download them to keep them.");
    expect(copyWarning([message("ava", "Ava", ["file"]), message("sam", "Sam", ["file"])], "me")).toContain("the people who sent these files");
  });

  test("a forwarded file belongs to whoever sent the original, named only when shown", () => {
    const origin = { createdAt: "", senderId: "sam", senderName: "Sam" };
    expect(copyWarning([message("ava", "Ava", ["file"], { origin })], "me")).toContain("If Sam deletes");
    expect(copyWarning([message("ava", "Ava", ["file"], { origin: { createdAt: "" } })], "me")).toContain("If the sender deletes");
  });

  test("says nothing about my own files, photos, or messages no longer here", () => {
    expect(copyWarning([message("me", "Me", ["file"]), message("ava", "Ava", ["image"]), undefined], "me")).toBeNull();
    expect(copyWarning([message("ava", "Ava", ["file"], { deletedAt: "x" })], "me")).toBeNull();
  });
});

describe("deleting for everyone", () => {
  test("says what happens to copies, and to files already downloaded", () => {
    expect(deleteForEveryoneText({ body: "hi" })).toBe("Its text is erased for everyone in the conversation and can’t be brought back. Copies that people forwarded or saved are deleted too. A note stays where it was.");
    expect(deleteForEveryoneText(message("me", "Me", ["file"]))).toContain("Copies already downloaded stay on people’s computers.");
    expect(deleteForEveryoneText(message("me", "Me", ["file"]))).toStartWith("Its file is erased");
    expect(deleteForEveryoneText(message("me", "Me", ["file"], { body: "hi" }))).toStartWith("Its file and text are erased");
    expect(deleteForEveryoneText(message("me", "Me", ["image"]))).not.toContain("downloaded");
    expect(deleteForEveryoneText(message("me", "Me", ["file"], { origin: { createdAt: "" } }))).toContain("The original and any other copies stay.");
  });
});
