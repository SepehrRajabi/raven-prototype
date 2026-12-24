import { describe, expect, test } from "bun:test";
import { joinOpensPage, joinSummary, mustKnock, type JoinFacts } from "./threshold";

describe("mustKnock", () => {
  const room = { door: "knock" as const, peopleInside: 1, canManage: false, selfInside: false };
  test("a knock-first room with someone inside asks for a knock", () => expect(mustKnock(room)).toBe(true));
  test("an empty room does not", () => expect(mustKnock({ ...room, peopleInside: 0 })).toBe(false));
  test("people who run the room walk in", () => expect(mustKnock({ ...room, canManage: true })).toBe(false));
  test("someone already inside walks back in", () => expect(mustKnock({ ...room, selfInside: true })).toBe(false));
  test("open, quiet and older servers do not", () => {
    expect(mustKnock({ ...room, door: "open" })).toBe(false);
    expect(mustKnock({ ...room, door: "quiet" })).toBe(false);
    expect(mustKnock({ ...room, door: undefined })).toBe(false);
  });
});

describe("joinSummary", () => {
  test("muted with the camera off", () => {
    expect(joinSummary({ micOn: false, cameraOn: false, sharing: false, treeName: "Weekend crew" })).toEqual({
      reveal: "You’ll join muted with your camera off.",
      audience: "Members of Weekend crew will see you arrive.",
    });
  });

  test("heard and seen", () => {
    expect(joinSummary({ micOn: true, cameraOn: true, sharing: false }).reveal).toBe("People will hear you and see you.");
  });

  test("push to talk names the key", () => {
    expect(joinSummary({ micOn: true, pushToTalkKey: "F8", cameraOn: false, sharing: false }).reveal).toBe("People will hear you while you hold F8.");
  });

  test("app sound is named, whatever the mic does", () => {
    expect(joinSummary({ micOn: false, cameraOn: false, sharing: false, sounds: ["Spotify"] }).reveal)
      .toBe("You’ll join muted with your camera off. They’ll also hear sound from Spotify.");
    expect(joinSummary({ micOn: true, cameraOn: false, sharing: false, sounds: ["Spotify", "your computer"] }).reveal)
      .toBe("People will hear you. They’ll also hear sound from Spotify and your computer.");
  });

  test("seen but muted, and a screen counts as being seen", () => {
    expect(joinSummary({ micOn: false, cameraOn: true, sharing: false }).reveal).toBe("You’ll join muted. People will see you.");
    expect(joinSummary({ micOn: false, cameraOn: false, sharing: true }).reveal).toBe("You’ll join muted. People will see your screen.");
    expect(joinSummary({ micOn: true, cameraOn: true, sharing: true }).reveal).toBe("People will hear you and see you and your screen.");
  });

  test("listening only says what stays off, whatever is on", () => {
    expect(joinSummary({ micOn: true, cameraOn: true, sharing: true, treeName: "Weekend crew", listenOnly: true })).toEqual({
      reveal: "You can listen here. Your microphone, camera and screen stay off.",
      audience: "Members of Weekend crew will see you arrive.",
    });
  });

  test("a limited room is seen by the members who can open it", () => {
    expect(joinSummary({ micOn: false, cameraOn: false, sharing: false, treeName: "Weekend crew", limited: true, nestLabel: "nest" }).audience)
      .toBe("Members of Weekend crew who can open this nest will see you arrive.");
  });

  test("a temporary nest is seen by the people let in", () => {
    expect(joinSummary({ micOn: true, cameraOn: false, sharing: false }).audience).toBe("People invited or let in will see you arrive.");
  });
});

describe("joinOpensPage", () => {
  const quiet: JoinFacts = {
    door: "open",
    peopleInside: 2,
    canManage: false,
    selfInside: false,
    listenOnly: false,
    cameraSupported: true,
    cameraChosen: false,
    joinWithCameraOff: false,
    screenChosen: false,
    joinWithoutScreenSharing: false,
    sounds: [],
    moving: false,
  };
  const table: [string, Partial<JoinFacts>, boolean][] = [
    ["an open room with nothing to reveal", {}, false],
    ["a room you join muted", { door: "quiet" }, false],
    ["an older server with no doors", { door: undefined }, false],
    ["knock-first with someone inside", { door: "knock" }, true],
    ["knock-first and empty", { door: "knock", peopleInside: 0 }, false],
    ["knock-first that you run", { door: "knock", canManage: true }, false],
    ["listening only", { listenOnly: true }, true],
    ["camera chosen", { cameraChosen: true }, true],
    ["camera chosen but held off by the setting", { cameraChosen: true, joinWithCameraOff: true }, false],
    ["camera chosen on a device without one", { cameraChosen: true, cameraSupported: false }, false],
    ["screen chosen", { screenChosen: true }, true],
    ["screen chosen but held back by the setting", { screenChosen: true, joinWithoutScreenSharing: true }, false],
    ["app sound published", { sounds: [{ muted: false }] }, true],
    ["app sound published but muted", { sounds: [{ muted: true }] }, false],
    ["moving from a call with a screen share, which ends with that call", { moving: true, screenChosen: true }, false],
    ["moving from a call with app sound, which ends with that call", { moving: true, sounds: [{ muted: false }] }, false],
    ["moving from a call with the camera on, which carries over", { moving: true, cameraChosen: true }, true],
  ];
  for (const [name, patch, opens] of table) {
    test(`${name}: ${opens ? "the room's page" : "straight in"}`, () => expect(joinOpensPage({ ...quiet, ...patch })).toBe(opens));
  }
});
