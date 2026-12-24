import { describe, expect, test } from "bun:test";
import { closeUpSlots, fitPicture, layoutStage, nameRect, placesCollide, SPEAKING_STEP, withSpeakers, type CallView, type Place, type StageLayout, type StagePerson } from "./layouts";

const crowd = (count: number, caption = false): StagePerson[] => Array.from({ length: count }, (_, index) => ({ key: index === 0 ? "me" : `p${index}`, isLocal: index === 0, caption: caption && index % 3 === 0 }));
const VIEWS: CallView[] = ["drops", "table", "close", "voices"];
/** The panel at the default window, the largest, 900 px wide, and with the chat open beside it. */
const BOXES: [number, number][] = [[1012, 640], [1600, 900], [644, 560], [860, 560], [420, 560]];
const COUNTS = Array.from({ length: 20 }, (_, index) => index + 1);

const numbers = (layout: StageLayout) => [...layout.places.values()].flatMap((place) => [place.x, place.y, place.r, place.nameWidth, ...(place.row ? Object.values(place.row) : [])]);
const pictures = (layout: StageLayout) => [...layout.places.values()];
function touching(places: Place[], gap = 0) {
  return places.some((a, i) => places.slice(i + 1).some((b) => (a.round < 1 || b.round < 1
    ? Math.abs(a.x - b.x) < a.r + b.r + gap && Math.abs(a.y - b.y) < a.r + b.r + gap
    : Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + gap)));
}

describe("every view, 1 to 20 people", () => {
  for (const view of VIEWS) {
    for (const [width, height] of BOXES) {
      test(`${view} at ${width}×${height}`, () => {
        for (const count of COUNTS) {
          const people = crowd(count, true);
          const layout = layoutStage({ people, width, height, view, focus: "p1" });
          expect(layout.places.size).toBe(count);
          expect(numbers(layout).every((value) => Number.isInteger(value))).toBe(true);
          expect(touching(pictures(layout), 1)).toBe(false);
          for (const place of layout.places.values()) {
            expect(place.x - place.r).toBeGreaterThanOrEqual(0);
            expect(place.x + place.r).toBeLessThanOrEqual(width);
            expect(place.y - place.r).toBeGreaterThanOrEqual(0);
            expect(place.y + place.r).toBeLessThanOrEqual(height);
          }
          if (view !== "voices") expect(placesCollide(pictures(layout).filter((place) => place.label !== "none"))).toBe(false);
        }
      });
    }
  }
});

describe("drops", () => {
  test("everyone is the same size, and two or three people stand level", () => {
    for (const count of [1, 2, 3]) {
      const places = pictures(layoutStage({ people: crowd(count), width: 1012, height: 640, view: "drops" }));
      expect(new Set(places.map((place) => place.y)).size).toBe(1);
      expect(new Set(places.map((place) => place.r)).size).toBe(1);
      const left = Math.min(...places.map((place) => place.x - place.r));
      const right = Math.max(...places.map((place) => place.x + place.r));
      expect(Math.abs(left - (1012 - right))).toBeLessThanOrEqual(1);
    }
  });

  test("a speaker takes one step, nobody overlaps, and silence brings the same places back", () => {
    for (const count of [2, 8, 20]) {
      const people = crowd(count);
      const rest = layoutStage({ people, width: 1012, height: 640, view: "drops" });
      const loud = withSpeakers(rest, people, new Set(["p1", "p2", "p5"]));
      expect(loud.places.get("p1")!.r).toBe(Math.round(rest.places.get("p1")!.r * SPEAKING_STEP));
      expect(loud.places.get("me")!.r).toBe(rest.places.get("me")!.r);
      expect(touching(pictures(loud))).toBe(false);
      expect(placesCollide([...loud.places.values()])).toBe(false);
      expect(withSpeakers(rest, people, new Set())).toBe(rest);
    }
  });

  test("someone leaving moves the others only a little", () => {
    const people = crowd(8);
    const before = layoutStage({ people, width: 1012, height: 640, view: "drops" });
    const after = layoutStage({ people: people.slice(0, 7), width: 1012, height: 640, view: "drops", previous: before.places });
    for (const person of people.slice(0, 7)) {
      const [a, b] = [before.places.get(person.key)!, after.places.get(person.key)!];
      expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(220);
    }
  });
});

test("table: you sit nearest and the two sides mirror each other", () => {
  for (const count of [2, 5, 8, 20]) {
    const { places } = layoutStage({ people: crowd(count), width: 1012, height: 640, view: "table" });
    const all = [...places.values()];
    expect(places.get("me")!.x).toBe(506);
    expect(places.get("me")!.y).toBe(Math.max(...all.map((place) => place.y)));
    for (const place of all) expect(all.some((other) => other.y === place.y && other.x - 506 === 506 - place.x)).toBe(true);
  }
});

describe("close-up", () => {
  test("the large picture is the same size whoever is in it", () => {
    const people = crowd(8);
    const sizes = new Set(people.map((person) => {
      const place = layoutStage({ people, width: 1012, height: 640, view: "close", focus: person.key }).places.get(person.key)!;
      return `${place.x} ${place.y} ${place.r}`;
    }));
    expect(sizes.size).toBe(1);
  });

  test("the first small face starts where the name does", () => {
    const layout = layoutStage({ people: crowd(8), width: 1012, height: 640, view: "close", focus: "p1", slots: closeUpSlots([], crowd(8).map((person) => person.key), null, "p1") });
    const me = layout.places.get("me")!;
    expect(me.x - me.r).toBe(layout.title!.x);
  });

  test("changing the large picture trades two places and moves nobody else", () => {
    const keys = ["me", "a", "b", "c"];
    const first = closeUpSlots([], keys, null, "a");
    expect(first).toEqual(["me", "b", "c"]);
    expect(closeUpSlots(first, keys, "a", "b")).toEqual(["me", "a", "c"]);
    expect(closeUpSlots(first, ["me", "b", "c", "d", "a"], "a", "a")).toEqual(["me", "b", "c", "d"]);
    expect(closeUpSlots(first, ["me", "b"], "a", "b")).toEqual(["me"]);
  });
});

test("voices: pictures and names share one edge, and a name never reaches the trace", () => {
  for (const count of [2, 8, 20]) {
    const all = pictures(layoutStage({ people: crowd(count), width: 1012, height: 640, view: "voices" }));
    const columns = count > 6 ? 2 : 1;
    expect(new Set(all.map((place) => place.x - place.r)).size).toBe(columns);
    expect(new Set(all.map((place) => place.row!.nameX)).size).toBe(columns);
    for (const place of all) expect(place.row!.nameX + place.nameWidth).toBeLessThan(place.row!.traceX);
  }
});

describe("a shared picture", () => {
  test("everyone sits in one row of equal faces, whichever view was chosen", () => {
    for (const view of VIEWS) {
      for (const count of COUNTS) {
        const layout = layoutStage({ people: crowd(count), width: 644, height: 560, view, hasScreen: true });
        const places = pictures(layout);
        expect(layout.mode).toBe("rail");
        expect(new Set(places.map((place) => place.y)).size).toBe(1);
        expect(new Set(places.map((place) => place.r)).size).toBe(1);
        expect(new Set(places.slice(1).map((place, index) => place.x - places[index].x)).size).toBeLessThanOrEqual(1);
        expect(touching(places, 1)).toBe(false);
        expect(layout.screen!.height).toBeLessThanOrEqual(places[0].y - places[0].r - 14);
        for (const place of places) expect((nameRect(place)?.y ?? 0) + 18).toBeLessThanOrEqual(560);
      }
    }
  });

  test("the picture keeps its shape", () => {
    expect(fitPicture({ x: 0, y: 0, width: 1000, height: 400 }, 2)).toEqual({ x: 100, y: 0, width: 800, height: 400 });
    expect(fitPicture({ x: 0, y: 0, width: 160, height: 400 }, Number.NaN)).toEqual({ x: 0, y: 155, width: 160, height: 90 });
  });
});
