import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { personColor, personHue } from "./personColor";
import { THEME_COLORS, THEME_DEPTHS, THEME_STRENGTHS, themeTokens } from "./theme";

type Rgb = [number, number, number];

function linear(triplet: string): Rgb {
  const [h, s, l] = triplet.replaceAll("%", "").split(" ").map(Number);
  const chroma = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const value = l / 100 - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return [channel(0), channel(8), channel(4)];
}

/** `color-mix(in oklab, a share%, b)`, as the browser does it. */
function mix(a: Rgb, share: number, b: Rgb): Rgb {
  const lab = ([r, g, bl]: Rgb): Rgb => {
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const [x, y] = [lab(a), lab(b)];
  const [L, A, B] = x.map((value, index) => value * share + y[index] * (1 - share));
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function contrast(a: Rgb, b: Rgb) {
  const [high, low] = [a, b].map(([r, g, bl]) => 0.2126 * r + 0.7152 * g + 0.0722 * bl).sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

const PEOPLE = Array.from({ length: 400 }, (_, index) => `user-${index}`);

describe("personColor", () => {
  test("is the same every time and spreads people over every hue", () => {
    expect(personHue("3f1c")).toBe(personHue("3f1c"));
    const counts = new Map<number, number>();
    for (const id of PEOPLE) counts.set(personHue(id), (counts.get(personHue(id)) ?? 0) + 1);
    expect(counts.size).toBe(15);
    // An even share would be 27.
    expect(Math.max(...counts.values())).toBeLessThan(54);
  });

  test("initials stay readable in every theme", () => {
    // The shares the stylesheet uses; the test is worth nothing if they drift apart.
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    expect(css).toContain("color-mix(in oklab, hsl(var(--person)) 34%, hsl(var(--card)))");
    expect(css).toContain("color-mix(in oklab, hsl(var(--person)) 22%, hsl(var(--foreground)))");
    const colors = [...new Set(PEOPLE.map(personColor))];
    for (const { id: color } of THEME_COLORS) for (const { id: strength } of THEME_STRENGTHS) for (const { id: depth } of THEME_DEPTHS) {
      const tokens = themeTokens({ color, strength, depth, customHue: 0 });
      for (const person of colors) {
        const ground = mix(linear(person), 0.34, linear(tokens.card));
        const text = mix(linear(person), 0.22, linear(tokens.foreground));
        expect({ color, strength, depth, person, ok: contrast(text, ground) >= 4.5 }).toEqual({ color, strength, depth, person, ok: true });
      }
    }
  });
});
