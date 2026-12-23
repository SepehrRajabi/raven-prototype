import { describe, expect, test } from "bun:test";
import { canCopy, canSelect } from "../chat/selection";
import type { PickedFile } from "./transfers";

if (typeof globalThis.localStorage === "undefined") {
  const memory = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => void memory.set(key, value), removeItem: (key: string) => void memory.delete(key) },
  });
}
const { fileCheck } = await import("./chatFiles");

const FILE: PickedFile = { path: "C:/a.zip", name: "a.zip", size: 10, modifiedMs: 5, contentType: "application/zip" };
const found = (...files: PickedFile[]) => ({ inspectPaths: async () => files });

describe("a file waiting to be sent", () => {
  test("can go when it is as it was", async () => {
    expect(await fileCheck(found(FILE), FILE, "a.zip")).toBeNull();
  });

  test("is named, as it will be seen, when it can't be opened or has changed", async () => {
    expect(await fileCheck(found(), FILE, "Contract.zip")).toBe("Raven can’t open \u2068Contract.zip\u2069 any more. Discard this and add the file again.");
    expect(await fileCheck(found({ ...FILE, size: 11 }), FILE, "a.zip")).toContain("has changed since you added it");
    expect(await fileCheck(found({ ...FILE, modifiedMs: 6 }), FILE, "a.zip")).toContain("has changed since you added it");
  });
});

test("a message can be copied somewhere only once its files are all there", () => {
  const holding = (...states: string[]) => ({ kind: "text", attachments: states.map((fileState, index) => ({ id: `${index}`, kind: "file", fileState })) }) as never;
  expect([holding("complete"), holding("complete", "uploading"), holding("stopped")].map(canCopy)).toEqual([true, false, false]);
  expect(canSelect(holding("uploading"))).toBe(false);
});
