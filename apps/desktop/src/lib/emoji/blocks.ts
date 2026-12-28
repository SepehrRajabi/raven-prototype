// The emoji picker draws its grid in blocks of rows, so opening it lays out only what is near
// the view. The first layout of each emoji is slow in WebKit (font lookup and shaping), and
// the whole set is about 1,900 of them.

export const COLUMNS = 8;
export const CELL = 40;
/** Eight rows: a little more than the grid shows at once. */
export const BLOCK_SIZE = COLUMNS * 8;
/** Blocks drawn straight away, before the grid can report what it shows. */
export const FIRST_BLOCKS = 3;
/** Once the picker has opened, the other blocks follow one at a time: the wait before the first, and between them. */
export const FILL_AFTER_MS = 400;
export const FILL_EVERY_MS = 40;

export const blockKey = (section: string, index: number) => `${section}:${index}`;

export interface EmojiBlock<T> {
  /** Stable while the picker is open: the section name and the block's place in it. */
  key: string;
  section: string;
  items: T[];
  /** Index of the block's first item among all items, in order. */
  start: number;
  /** Height of the block's rows, so an undrawn block holds its place. */
  height: number;
}

export function emojiBlocks<T>(sections: { name: string; items: T[] }[], size = BLOCK_SIZE): EmojiBlock<T>[][] {
  let start = 0;
  return sections.map((section) => {
    const blocks: EmojiBlock<T>[] = [];
    for (let offset = 0; offset < section.items.length; offset += size) {
      const items = section.items.slice(offset, offset + size);
      blocks.push({ key: blockKey(section.name, offset / size), section: section.name, items, start, height: Math.ceil(items.length / COLUMNS) * CELL });
      start += items.length;
    }
    return blocks;
  });
}
