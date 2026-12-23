import { beforeAll, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { copyCode } from "@/lib/chat/copyCode";
if (typeof globalThis.localStorage === "undefined") {
  Object.assign(globalThis, { localStorage: { getItem: () => null, setItem: () => undefined } });
}
const { MessageText } = await import("./MessageText");
const { loadHighlighter } = await import("@/lib/chat/highlight");

describe("fenced code in a message", () => {
  beforeAll(() => loadHighlighter());

  test("is coloured when the fence names a language", () => {
    const html = renderToStaticMarkup(<MessageText body={'```go\nfunc main() { return "hi" }\n```'} />);
    expect(html).toContain('<span class="rv-code-keyword">func</span>');
    expect(html).toContain('<span class="rv-code-string">&quot;hi&quot;</span>');
  });

  test("stays plain without a language or with an unknown one", () => {
    for (const fence of ["```", "```notalanguage"]) {
      const html = renderToStaticMarkup(<MessageText body={`${fence}\nfunc main() {}\n\`\`\``} />);
      expect(html).toContain("func main() {}");
      expect(html).not.toContain("rv-code-");
    }
  });

  test("never treats the code as markup", () => {
    const html = renderToStaticMarkup(<MessageText body={'```html\n<img src=x onerror="alert(1)">\n```'} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;");
    expect(html).toContain("rv-code-");
  });
});

describe("copying a fenced block", () => {
  test("offers a labelled button beside the code, outside the scrolling text", () => {
    const html = renderToStaticMarkup(<MessageText body={"```\nnpm run build\n```"} />);
    expect(html).toContain('aria-label="Copy code"');
    // The button follows the closing </pre>: it is not part of the text a drag selects,
    // and it does not scroll with a long line.
    const preEnd = html.indexOf("</pre>");
    expect(preEnd).toBeGreaterThan(-1);
    expect(html.indexOf('aria-label="Copy code"')).toBeGreaterThan(preEnd);
    // It shows to the keyboard, not only on hover.
    expect(html).toContain("focus-visible:opacity-100");
  });

  test("keeps the block's text as written inside the pre", () => {
    const code = "  indented\n\n\ttabbed  \nlast";
    const html = renderToStaticMarkup(<MessageText body={`\`\`\`\n${code}\n\`\`\``} />);
    const inner = html.slice(html.indexOf(">", html.indexOf("<pre")) + 1, html.indexOf("</pre>"));
    expect(inner).toBe(code);
  });

  test("puts one button on each block", () => {
    const html = renderToStaticMarkup(<MessageText body={"```\na\n```\nbetween\n```\nb\n```"} />);
    expect(html.split('aria-label="Copy code"').length - 1).toBe(2);
  });
});

describe("copyCode", () => {
  test("writes the text exactly, whitespace and newlines included", async () => {
    const written: string[] = [];
    const clipboard = { writeText: async (text: string) => { written.push(text); } };
    const code = "  first\n\n\tsecond  \n";
    expect(await copyCode(code, clipboard)).toBe(true);
    expect(written).toEqual([code]);
  });

  test("reports a refused write instead of throwing", async () => {
    expect(await copyCode("x", { writeText: () => Promise.reject(new Error("denied")) })).toBe(false);
    expect(await copyCode("x", { writeText: () => { throw new Error("sync"); } })).toBe(false);
  });

  test("reports a missing clipboard", async () => {
    expect(await copyCode("x", null)).toBe(false);
  });
});
