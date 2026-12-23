import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
if (typeof globalThis.localStorage === "undefined") {
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => undefined } });
}
const { MessageText } = await import("./MessageText");
const { copyInlineCode } = await import("@/lib/chat/copyCode");

function rig(options: { selected?: string; fails?: boolean } = {}) {
  const written: string[] = [];
  const said: string[] = [];
  const deps = {
    copy: (text: string) => {
      written.push(text);
      return Promise.resolve(!options.fails);
    },
    selectedText: () => options.selected ?? "",
    report: (copied: boolean) => said.push(copied ? "copied" : "failed"),
  };
  return { deps, written, said };
}

/** A click as the browser reports it: `detail` counts mouse clicks, and is 0 from a key. */
function click(detail: number) {
  const event = { detail, stopped: false, stopPropagation: () => { event.stopped = true; } };
  return event;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("inline code in a message", () => {
  test("stays plain code in the line, with a labelled button before it for the keyboard", () => {
    const html = renderToStaticMarkup(<MessageText body="Run `bun test` first" />);
    expect(html).toContain('Run <button type="button" aria-label="Copy bun test" class="peer sr-only"></button><code dir="ltr" title="Copy"');
    expect(html).toContain(">bun test</code> first");
    // The code itself is not focusable, so a drag that starts on it still selects.
    expect(html).not.toMatch(/<code[^>]*tabindex/);
    expect(html).toContain("cursor-pointer");
    expect(html).toContain("[.peer:focus-visible+&amp;]:outline-ring");
  });

  test("two pieces of code each get their own button", () => {
    const html = renderToStaticMarkup(<MessageText body="`a` and **`b`**" />);
    expect(html).toContain('aria-label="Copy a"');
    expect(html).toContain('<strong class="font-semibold"><button type="button" aria-label="Copy b"');
  });

  test("is never read as markup", () => {
    const html = renderToStaticMarkup(<MessageText body={"`<img src=x onerror=alert(1)>`"} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  test("a plain click copies the text exactly and says so", async () => {
    const { deps, written, said } = rig();
    const event = click(1);
    expect(copyInlineCode(event, "  git log --oneline  ", deps)).toBe(true);
    await settle();
    expect(written).toEqual(["  git log --oneline  "]);
    expect(said).toEqual(["copied"]);
    // The row around the code does not react to it.
    expect(event.stopped).toBe(true);
  });

  test("a click that ends a text selection copies nothing", async () => {
    const { deps, written, said } = rig({ selected: "log --one" });
    const event = click(1);
    expect(copyInlineCode(event, "git log --oneline", deps)).toBe(false);
    await settle();
    expect(written).toEqual([]);
    expect(said).toEqual([]);
    expect(event.stopped).toBe(true);
  });

  test("a double click that picks a word copies nothing", () => {
    const { deps, written } = rig({ selected: "git" });
    expect(copyInlineCode(click(2), "git log", deps)).toBe(false);
    expect(copyInlineCode(click(3), "git log", rig().deps)).toBe(false);
    expect(written).toEqual([]);
  });

  test("the keyboard copies, even while text elsewhere is selected", async () => {
    // Enter or the space bar on the button arrive as a click with detail 0.
    const { deps, written, said } = rig({ selected: "something else" });
    expect(copyInlineCode(click(0), "make build", deps)).toBe(true);
    await settle();
    expect(written).toEqual(["make build"]);
    expect(said).toEqual(["copied"]);
  });

  test("a clipboard that refuses is reported", async () => {
    const { deps, said } = rig({ fails: true });
    copyInlineCode(click(1), "make", deps);
    await settle();
    expect(said).toEqual(["failed"]);
  });
});
