import { describe, expect, test } from "bun:test";
import { stageFaces } from "./useStageFaces";
import type { StageTile } from "./stageTypes";

const tile = (participantId: string, extra: Partial<StageTile> = {}) => ({
  key: `${participantId}:${extra.source ?? "camera"}`, participantId, displayName: participantId, isLocal: false, source: "camera", speaking: false, speakingIntensity: 0,
  audioMuted: false, cameraEnabled: false, cameraPublished: false, screenSharing: false, connectionQuality: "good", videoAvailable: false, receiving: true, watchedShares: [], shareWatchers: [], ...extra,
}) as StageTile;

describe("stageFaces", () => {
  test("people keep their place when the engine lists them differently, and newcomers come last", () => {
    const first = stageFaces([], [tile("me-id", { isLocal: true }), tile("sara"), tile("leo")]);
    expect(first.map((face) => face.key)).toEqual(["me", "sara", "leo"]);
    const next = stageFaces(first, [tile("omid"), tile("leo"), tile("sara"), tile("me-id", { isLocal: true })]);
    expect(next.map((face) => face.key)).toEqual(["me", "sara", "leo", "omid"]);
  });
  test("nothing is a new object while only the level changes", () => {
    const first = stageFaces([], [tile("sara"), tile("leo")]);
    expect(stageFaces(first, [tile("sara", { speakingIntensity: 0.5 }), tile("leo")])).toBe(first);
    const talking = stageFaces(first, [tile("sara", { speaking: true }), tile("leo")]);
    expect(talking[0]).not.toBe(first[0]);
    expect(talking[1]).toBe(first[1]);
  });
  test("a share belongs to its person, and leaves with it", () => {
    const shared = stageFaces([], [tile("sara"), tile("sara", { source: "screenshare" })]);
    expect(shared).toHaveLength(1);
    expect(shared[0].share?.source).toBe("screenshare");
    expect(stageFaces(shared, [tile("sara")])[0].share).toBeUndefined();
  });
});
