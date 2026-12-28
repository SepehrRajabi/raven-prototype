import { describe, expect, test } from "bun:test";
import { BLOCK_SIZE, blockKey, emojiBlocks } from "./blocks";

const range = (count: number) => Array.from({ length: count }, (_, index) => index);

describe("emojiBlocks", () => {
  test("splits each section into blocks of rows that keep the section's height", () => {
    const [smileys, food] = emojiBlocks([{ name: "Smileys", items: range(BLOCK_SIZE + 3) }, { name: "Food", items: range(9) }]);
    expect(smileys.map((block) => block.items.length)).toEqual([BLOCK_SIZE, 3]);
    expect(smileys.map((block) => block.height)).toEqual([8 * 40, 40]);
    expect(food.map((block) => block.height)).toEqual([2 * 40]);
  });

  test("numbers items across sections, so keyboard focus can find its cell", () => {
    const [first, second] = emojiBlocks([{ name: "A", items: range(BLOCK_SIZE + 1) }, { name: "B", items: range(2) }]);
    expect(first.map((block) => block.start)).toEqual([0, BLOCK_SIZE]);
    expect(second[0].start).toBe(BLOCK_SIZE + 1);
  });

  test("keys stay the same when the items change, so a skin tone change keeps blocks drawn", () => {
    const keys = (items: string[]) => emojiBlocks([{ name: "People", items }])[0].map((block) => block.key);
    expect(keys(range(70).map(String))).toEqual(keys(range(70).map((value) => `${value}🏽`)));
  });

  test("a block can be named without the sections at hand, as a jump out of a search does", () => {
    const [flags] = emojiBlocks([{ name: "Flags", items: range(BLOCK_SIZE + 1) }]);
    expect(flags.map((block) => block.key)).toEqual([blockKey("Flags", 0), blockKey("Flags", 1)]);
  });

  test("an empty section has no blocks", () => {
    expect(emojiBlocks([{ name: "Recent", items: [] }])).toEqual([[]]);
  });
});
