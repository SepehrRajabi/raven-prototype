import { describe, expect, test } from "bun:test";
import { layoutScene, nearestFreePlace } from "./layout";
import type { SceneManifest } from "./types";

const room: SceneManifest = {
  id: "test",
  name: "Test room",
  madeWith: "people",
  credits: "",
  width: 1000,
  height: 500,
  backdrop: "",
  arrival: { x: 500, y: 450, scale: 0.4 },
  places: [
    { id: "far", label: "the far chair", x: 100, y: 200, scale: 0.2, pose: "sit", facing: "right" },
    { id: "near", label: "the near chair", x: 600, y: 400, scale: 0.35, pose: "sit", facing: "left" },
    { id: "bed", label: "the bed", x: 300, y: 300, scale: 0.3, pose: "sit", facing: "front" },
  ],
};

describe("layoutScene", () => {
  test("puts people in their places", () => {
    const [figure] = layoutScene(room, [{ id: "a", place: "bed" }]);
    expect(figure).toMatchObject({ id: "a", x: 300, y: 300, scale: 0.3, pose: "sit", facing: "front" });
    expect(figure.place?.label).toBe("the bed");
  });

  test("spreads people standing around the arrival point", () => {
    const figures = layoutScene(room, [{ id: "a" }, { id: "b" }, { id: "c" }]);
    const gap = 0.32 * 0.4 * 500;
    expect(figures.map((figure) => figure.x)).toEqual([500, 500 + gap, 500 - gap]);
    expect(figures.every((figure) => figure.pose === "stand" && figure.place === null && figure.y === 450)).toBe(true);
  });

  test("leaves people on unknown or doubled places standing", () => {
    const figures = layoutScene(room, [{ id: "a", place: "sofa" }, { id: "b", place: "bed" }, { id: "c", place: "bed" }]);
    expect(figures.map((figure) => figure.place?.id ?? null)).toEqual([null, "bed", null]);
    expect(figures[0].x).toBe(500);
    expect(figures[2].x).not.toBe(500);
  });

  test("draws nearer figures later", () => {
    const figures = layoutScene(room, [{ id: "standing" }, { id: "far", place: "far" }, { id: "near", place: "near" }]);
    const z = Object.fromEntries(figures.map((figure) => [figure.id, figure.z]));
    expect(z.far).toBeLessThan(z.near);
    expect(z.near).toBeLessThan(z.standing);
  });
});

describe("nearestFreePlace", () => {
  test("picks the free place nearest the arrival point", () => {
    expect(nearestFreePlace(room, [])?.id).toBe("near");
    expect(nearestFreePlace(room, ["near"])?.id).toBe("bed");
    expect(nearestFreePlace(room, ["near", "bed", "far"])).toBeNull();
  });
});
