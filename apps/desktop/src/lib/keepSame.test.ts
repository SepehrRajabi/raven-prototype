import { describe, expect, test } from "bun:test";
import { keepSame, keepSameEntries } from "./keepSame";

describe("keeping what did not change", () => {
  test("an equal answer keeps the held value, a different one replaces it", () => {
    const held = { a: [1, 2], b: "x" };
    expect(keepSame(held, { a: [1, 2], b: "x" })).toBe(held);
    const next = { a: [1], b: "x" };
    expect(keepSame(held, next)).toBe(next);
    expect(keepSame<typeof held | null>(null, held)).toBe(held);
  });

  test("records keep unchanged entries and stay the same when nothing changed", () => {
    const held = { one: { n: 1 }, two: { n: 2 } };
    expect(keepSameEntries(held, { one: { n: 1 }, two: { n: 2 } })).toBe(held);
    const merged = keepSameEntries(held, { one: { n: 1 }, two: { n: 3 } });
    expect(merged).not.toBe(held);
    expect(merged.one).toBe(held.one);
    expect(merged.two).toEqual({ n: 3 });
    expect(keepSameEntries(held, { one: { n: 1 } })).toEqual({ one: { n: 1 } });
  });

  test("a null entry differs from one that is absent", () => {
    const held: Record<string, null | number> = {};
    expect(keepSameEntries(held, { a: null })).toEqual({ a: null });
  });
});
