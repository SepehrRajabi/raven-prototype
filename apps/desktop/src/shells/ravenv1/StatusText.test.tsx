import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { StatusText } from "./atoms";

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

  test("inline, one line: what they typed, or else what they use", () => {
    const typed = renderToStaticMarkup(<StatusText inline status={{ text: "Mixing tonight", emoji: "🎧", activityKind: "playing", activityName: "Chess" }} />);
    expect(typed).toContain("<bdi>Mixing tonight</bdi>");
    expect(typed).not.toContain("<bdi>Playing Chess</bdi>");
    expect(typed).toContain('title="🎧 Mixing tonight · Playing Chess"');
    const using = renderToStaticMarkup(<StatusText inline status={{ activityKind: "listening", activityName: "Music" }} />);
    expect(using).toContain("<bdi>Listening to Music</bdi>");
  });
});
