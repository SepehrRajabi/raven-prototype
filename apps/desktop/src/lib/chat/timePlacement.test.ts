import { describe, expect, test } from "bun:test";
import { bodyDirection, lineDirection, timePlace } from "./timePlacement";
import { parseMessage } from "./format";

const lastLine = (body: string) => {
  const block = parseMessage(body).at(-1)!;
  return block.type === "paragraph" ? lineDirection(block.children) : null;
};

describe("where the time goes", () => {
  test("text carries it on its last line", () => {
    expect(timePlace({ body: "ok" })).toBe("line");
    expect(timePlace({ body: "one\ntwo\nthree" })).toBe("line");
    expect(timePlace({ body: "سلام، صبح بخیر" })).toBe("line");
    expect(timePlace({ body: "```\ncode\n```\nand then a sentence" })).toBe("line");
    expect(timePlace({ body: "", deleted: true })).toBe("line");
  });

  test("anything that is not text gets a line under it", () => {
    expect(timePlace({ body: "look\n```ts\nconst a = 1\n```" })).toBe("below");
    expect(timePlace({ body: "" })).toBe("below");
    expect(timePlace({ body: "😄", bareEmoji: true })).toBe("below");
    expect(timePlace({ body: "https://example.com", after: true })).toBe("below");
    expect(timePlace({ body: "ok", reactions: true })).toBe("below");
  });

  test("a picture alone has it over its corner", () => {
    expect(timePlace({ body: "", barePictures: true })).toBe("over");
    expect(timePlace({ body: "", barePictures: true, reactions: true })).toBe("over");
  });
});

describe("which way a message reads", () => {
  test("the first letter decides, not digits, marks or emoji", () => {
    expect(lastLine("سلام Raven")).toBe("rtl");
    expect(lastLine("Raven سلام")).toBe("ltr");
    expect(lastLine("12:30 😄 — باشه")).toBe("rtl");
    expect(lastLine("**باشه**")).toBe("rtl");
    expect(lastLine("👍 12")).toBe("ltr");
  });

  test("a mention, code or an address does not decide it", () => {
    expect(lastLine("<@u:sara> سلام")).toBe("rtl");
    expect(lastLine("`npm run` رو بزن")).toBe("rtl");
    expect(lastLine("https://example.com رو ببین")).toBe("rtl");
  });

  test("each line has its own, and the time follows the last", () => {
    const body = "فایل‌ها رو گذاشتم.\nThe link is in the notes.";
    expect(lastLine(body)).toBe("ltr");
    expect(bodyDirection(body)).toBe("rtl");
    expect(bodyDirection("12\n۳۴\nسلام")).toBe("rtl");
    expect(bodyDirection("")).toBe("ltr");
  });
});
