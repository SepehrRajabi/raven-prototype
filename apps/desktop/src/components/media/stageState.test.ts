import { describe, expect, test } from "bun:test";
import { newShareKeys, personNote, shareOnStage, showsListening, unseenShares, watchNewSharesPreference, type StageShare } from "./stageState";

const share = (key: string, shareStartedAt: number, receiving = true, isLocal = false): StageShare => ({ key, shareStartedAt, receiving, isLocal });
const noWindows = () => false;

describe("the listening mark", () => {
  test("stands where muted would, unless they hear nothing or are not here yet", () => {
    expect(showsListening({ listenOnly: true })).toBe(true);
    expect(showsListening({ listenOnly: true, deafened: true })).toBe(false);
    expect(showsListening({ listenOnly: true, serverDeafened: true })).toBe(false);
    expect(showsListening({ listenOnly: true, connecting: true })).toBe(false);
    expect(showsListening({})).toBe(false);
  });
});

describe("the one screen on the stage", () => {
  test("nothing is shown until a share is watched", () => {
    expect(shareOnStage([share("sara", 1, false), share("omid", 2, false)], null, noWindows)).toBeNull();
    expect(shareOnStage([], "gone", noWindows)).toBeNull();
  });

  test("the share you picked stays, and otherwise the newest you watch", () => {
    const shares = [share("sara", 1), share("omid", 2)];
    expect(shareOnStage(shares, null, noWindows)).toBe("omid");
    expect(shareOnStage(shares, "sara", noWindows)).toBe("sara");
    expect(shareOnStage([share("sara", 1, false), share("omid", 2)], "sara", noWindows)).toBe("omid");
  });

  test("your own preview gives way to someone else's screen unless you picked it", () => {
    const shares = [share("me", 5, true, true), share("sara", 1)];
    expect(shareOnStage(shares, null, noWindows)).toBe("sara");
    expect(shareOnStage(shares, "me", noWindows)).toBe("me");
    expect(shareOnStage([share("me", 5, true, true)], null, noWindows)).toBe("me");
  });

  test("a share in its own window leaves the stage", () => {
    expect(shareOnStage([share("sara", 1)], "sara", (key) => key === "sara")).toBeNull();
  });

  test("a watched share nobody sees is stopped; one in a window or behind your preview is not", () => {
    const shares = [share("sara", 1), share("omid", 2), share("ava", 3)];
    expect(unseenShares(shares, "sara", (key) => key === "ava").map((each) => each.key)).toEqual(["omid"]);
    expect(unseenShares([...shares, share("me", 4, true, true)], "me", noWindows)).toEqual([]);
    expect(unseenShares(shares, null, noWindows)).toEqual([]);
  });
});

describe("the line under a name", () => {
  const fine = { connectionQuality: "good" };
  test("says nothing when there is nothing to say", () => {
    expect(personNote(fine)).toBeNull();
  });

  test("what stops them being heard comes before what they chose", () => {
    expect(personNote({ ...fine, connecting: true, away: true })?.kind).toBe("connecting");
    expect(personNote({ connectionQuality: "lost", away: true })?.text).toBe("Connection lost");
    expect(personNote({ connectionQuality: "poor" })?.kind).toBe("weak");
    expect(personNote({ ...fine, away: true }, { yourTurn: true })?.kind).toBe("turn");
    expect(personNote({ ...fine, away: true, loading: true })?.text).toBe("Back in a bit");
    expect(personNote({ ...fine, loading: true })?.kind).toBe("starting");
  });
});

describe("new shares", () => {
  test("nothing is new before the stage has looked once", () => {
    expect(newShareKeys(null, ["sara:screen"])).toEqual([]);
  });

  test("only shares that were not there last time are new", () => {
    expect(newShareKeys(new Set(["sara:screen"]), ["sara:screen", "omid:screen"])).toEqual(["omid:screen"]);
  });
});

describe("watch new shares preference", () => {
  test("the old follow preference is not carried over", () => {
    expect(watchNewSharesPreference({ followScreenShares: true })).toBe(false);
    expect(watchNewSharesPreference({ followScreenShares: true, watchNewShares: false })).toBe(false);
  });

  test("an explicit choice is kept", () => {
    expect(watchNewSharesPreference({ followScreenShares: false, watchNewShares: true })).toBe(true);
  });
});
