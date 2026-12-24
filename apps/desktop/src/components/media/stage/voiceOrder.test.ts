import { describe, expect, test } from "bun:test";
import { applyOrder, moveTo } from "./voiceOrder";

describe("the reader's order in Voices", () => {
  test("nobody moved: the order people came in", () => {
    expect(applyOrder(null, ["me", "a", "b"])).toEqual(["me", "a", "b"]);
    expect(applyOrder([], ["me", "a"])).toEqual(["me", "a"]);
  });

  test("newcomers go last, in the order they came", () => {
    expect(applyOrder(["b", "me"], ["me", "a", "b", "c"])).toEqual(["b", "me", "a", "c"]);
  });

  test("moving up, down and past the ends", () => {
    const keys = ["me", "a", "b", "c"];
    expect(moveTo(null, keys, "c", 0)).toEqual(["c", "me", "a", "b"]);
    expect(moveTo(["c", "me", "a", "b"], keys, "c", 2)).toEqual(["me", "a", "c", "b"]);
    expect(moveTo(null, keys, "me", 99)).toEqual(["a", "b", "c", "me"]);
    expect(moveTo(null, keys, "me", -5)).toEqual(keys);
  });

  test("someone away from the room keeps their place", () => {
    const order = moveTo(["a", "gone", "b", "me"], ["me", "a", "b"], "me", 0);
    expect(order).toEqual(["me", "gone", "a", "b"]);
    expect(applyOrder(order, ["me", "a", "b", "gone"])).toEqual(["me", "gone", "a", "b"]);
  });

  test("moving someone who has just left changes nothing", () => {
    expect(moveTo(["a", "b"], ["a"], "b", 0)).toEqual(["a", "b"]);
    expect(moveTo(null, ["a"], "b", 0)).toEqual([]);
  });

  test("nobody is lost or doubled, whatever is moved", () => {
    const keys = ["me", "a", "b", "c", "d"];
    let order: string[] | null = null;
    for (let step = 0; step < 200; step += 1) {
      const here = keys.filter((_, index) => (step * 7 + index) % 5 !== 0);
      order = moveTo(order, here, here[step % here.length], (step * 3) % 6);
      expect(new Set(order).size).toBe(order.length);
      expect(applyOrder(order, here).sort()).toEqual([...here].sort());
    }
  });
});
