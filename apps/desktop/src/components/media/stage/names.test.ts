import { expect, test } from "bun:test";
import { DEFAULT_CALL_VIEW, parseCallView } from "./callView";
import { initialsFrom, shortNames } from "./names";

test("one letter for a Persian name, the whole name otherwise", () => {
  expect(initialsFrom("سارا محمدی")).toBe("س");
  expect(initialsFrom("Ava Lin")).toBe("Ava Lin");
  expect(initialsFrom("")).toBe("");
});

test("first names, unless two people share one", () => {
  const names = shortNames([{ key: "a", name: "Sara Karimi" }, { key: "b", name: "Leo Hart" }, { key: "c", name: "Sara Ahmadi" }, { key: "d", name: "سارا محمدی" }]);
  expect([...names.values()]).toEqual(["Sara Karimi", "Leo", "Sara Ahmadi", "سارا"]);
});

test("an unknown stored view falls back to Drops", () => {
  expect(parseCallView("voices")).toBe("voices");
  expect(parseCallView("mosaic")).toBe(DEFAULT_CALL_VIEW);
  expect(parseCallView(null)).toBe("drops");
});
