import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PresenceLine, StatusText } from "./atoms";

describe("StatusText", () => {
  test("nothing for no status", () => {
    expect(renderToStaticMarkup(<StatusText status={undefined} />)).toBe("");
    expect(renderToStaticMarkup(<StatusText status={{}} />)).toBe("");
  });

  test("the typed line and the activity each get a line", () => {
    const html = renderToStaticMarkup(<StatusText status={{ text: "Mixing tonight", emoji: "🎧", activityKind: "playing", activityName: "Chess" }} />);
    expect(html).toContain("🎧");
    expect(html).toContain("<bdi>Mixing tonight</bdi>");
    expect(html).toContain("<bdi>Playing Chess</bdi>");
  });
});

describe("PresenceLine", () => {
  const parts = (status?: object, words: string | null = "Around") =>
    [...renderToStaticMarkup(<PresenceLine words={words} status={status} />).matchAll(/<span dir="auto"[^>]*>([^<]*)<\/span>/g)].map((match) => match[1]);

  test("Raven's words, then what they typed, or else what they use, each on its own", () => {
    expect(parts({ text: "Mixing tonight", emoji: "🎧", activityKind: "playing", activityName: "Chess" })).toEqual(["Around", "🎧 Mixing tonight"]);
    expect(parts({ activityKind: "listening", activityName: "Music" })).toEqual(["Around", "Listening to Music"]);
    expect(parts()).toEqual(["Around"]);
    expect(parts({ text: "Hi" }, null)).toEqual(["Hi"]);
    expect(parts(undefined, null)).toEqual([]);
  });
});
