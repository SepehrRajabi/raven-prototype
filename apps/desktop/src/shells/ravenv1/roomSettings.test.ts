import { describe, expect, test } from "bun:test";
import type { NestOutsideSettings, TreeDetails } from "@/lib/api";
import type { ArrangeEntry } from "@/lib/chat/layout";
import {
  bothShow,
  canChangeRoom,
  deleteWords,
  movedToCategory,
  outsideLine,
  outsideMask,
  outsideNotice,
  outsideWords,
  roomChanges,
  roomMenuEntries,
  saveRoom,
  showsMore,
  type RoomValues,
  type RoomWrites,
} from "./roomSettings";

const outside = (patch: Partial<NestOutsideSettings> = {}): NestOutsideSettings => ({ names: true, speaking: false, muted: false, camera: false, screen: false, ...patch });

const space = (...permissions: string[]) => ({ viewer: { permissions } }) as unknown as TreeDetails;

describe("what a room's menu offers", () => {
  const voice = { kind: "voice" as const, here: false, showing: false, canJoin: true };

  test("someone who may change the door gets settings, a member does not", () => {
    expect(roomMenuEntries({ ...voice, mayChange: true })).toEqual(["look", "join", "settings"]);
    expect(roomMenuEntries({ ...voice, mayChange: false })).toEqual(["look", "join"]);
  });

  test("the room you are in is gone back to, and the page on screen is not offered", () => {
    expect(roomMenuEntries({ ...voice, here: true, mayChange: false })).toEqual(["back"]);
    expect(roomMenuEntries({ ...voice, showing: true, canJoin: false, mayChange: false })).toEqual([]);
  });

  test("a text room opens", () => {
    expect(roomMenuEntries({ kind: "text", here: false, showing: false, canJoin: false, mayChange: true })).toEqual(["open", "settings"]);
  });

  test("a temporary room belongs to whoever made it", () => {
    expect(canChangeRoom({ creatorUserId: "me" }, undefined, "me")).toBe(true);
    expect(canChangeRoom({ creatorUserId: "ava" }, undefined, "me")).toBe(false);
    expect(canChangeRoom({ creatorUserId: "me" }, undefined, undefined)).toBe(false);
  });

  test("a room of a space follows rooms.manage, not who made it", () => {
    expect(canChangeRoom({ treeId: "s", creatorUserId: "me" }, space(), "me")).toBe(false);
    expect(canChangeRoom({ treeId: "s", creatorUserId: "ava" }, space("rooms.manage"), "me")).toBe(true);
  });
});

describe("what outsiders see", () => {
  test("with names off nothing about one person is shown, though a screen can be", () => {
    const all = { names: false, speaking: true, muted: true, camera: true, screen: true };
    expect(outsideMask(all)).toEqual({ names: false, speaking: false, muted: false, camera: false, screen: true });
    expect(outsideWords(all)).toBe("how many are inside and whether a screen is shared");
  });

  test("the words follow the switches", () => {
    expect(outsideWords(outside())).toBe("who is inside");
    expect(outsideWords(outside({ speaking: true, muted: true, camera: true, screen: true }))).toBe("who is inside, who is speaking, who is muted, whose camera is on and whether a screen is shared");
    expect(outsideWords(outside({ names: false }))).toBe("how many are inside");
  });

  test("showing more is told apart from showing less", () => {
    expect(showsMore(outside({ muted: true }), outside())).toBe(true);
    expect(showsMore(outside({ names: false }), outside())).toBe(false);
    expect(bothShow(outside({ muted: true }), outside({ speaking: true }))).toEqual(outside());
  });

  test("the line says what is waiting for the room to empty, and nothing on a server without it", () => {
    expect(outsideLine({ outside: outside(), outsidePending: outside({ muted: true }) }, true, "Nest")).toEqual({
      now: "From outside, people see who is inside.",
      pending: "Once the nest is empty, they will see who is inside and who is muted.",
    });
    expect(outsideLine({ outside: outside() }, false, "Nest")).toBeNull();
  });

  test("people inside are told what starts now and what waits", () => {
    expect(outsideNotice("Lounge", "Nest", outside(), outside({ screen: true })).title).toBe("More will be shown outside Lounge");
    expect(outsideNotice("Lounge", "Nest", outside({ names: false }), null)).toEqual({ title: "What people outside Lounge see changed", description: "They now see how many are inside." });
  });
});

describe("saving room settings", () => {
  const live: RoomValues = { name: "Lounge", categoryId: "", door: "open", outside: outside(), membersCanPin: false };
  const recorder = (fail?: keyof RoomWrites) => {
    const calls: [keyof RoomWrites, unknown][] = [];
    const write = (key: keyof RoomWrites) => async (value: unknown) => {
      calls.push([key, value]);
      if (key === fail) throw new Error("no");
    };
    return { calls, writes: { settings: write("settings"), rename: write("rename"), pin: write("pin"), move: write("move") } as RoomWrites };
  };

  test("only what differs is sent", () => {
    expect(roomChanges(live, { name: " Lounge ", door: "open", outside: outside() })).toEqual({});
    expect(roomChanges(live, { name: "Den", categoryId: "c" })).toEqual({ name: "Den", categoryId: "c" });
  });

  test("switches that names-off takes away are sent as off", () => {
    expect(roomChanges(live, { outside: outside({ names: false, muted: true, camera: true, screen: true }) })).toEqual({ outside: outside({ names: false, screen: true }) });
  });

  test("a voice room's name, door and view go in one request", async () => {
    const { calls, writes } = recorder();
    await saveRoom("voice", { name: "Den", door: "knock", outside: outside({ muted: true }), categoryId: "c" }, writes);
    expect(calls).toEqual([
      ["settings", { name: "Den", door: "knock", outside: outside({ muted: true }) }],
      ["move", "c"],
    ]);
  });

  test("a text room is renamed and its pins set", async () => {
    const { calls, writes } = recorder();
    await saveRoom("text", { name: "notes", membersCanPin: true }, writes);
    expect(calls).toEqual([["rename", "notes"], ["pin", true]]);
  });

  test("a failed save stops there, and the edits still differ so they are kept", async () => {
    const { calls, writes } = recorder("settings");
    const edits = { name: "Den", categoryId: "c" };
    await expect(saveRoom("voice", roomChanges(live, edits), writes)).rejects.toThrow("no");
    expect(calls.map(([key]) => key)).toEqual(["settings"]);
    expect(roomChanges(live, edits)).toEqual(edits);
  });
});

describe("delete", () => {
  test("says what happens to people inside", () => {
    expect(deleteWords("nest", true)).toContain("Anyone inside is put out of the call");
    expect(deleteWords("nest", false)).not.toContain("call");
  });
});

describe("moving a room to a category", () => {
  const entries: ArrangeEntry[] = [
    { type: "item", kind: "voice", id: "a", name: "A" },
    { type: "category", id: "c", name: "C" },
    { type: "item", kind: "text", id: "b", name: "B" },
  ];
  const ids = (list: ArrangeEntry[]) => list.map((entry) => entry.id);

  test("goes to the end of it, and back out to the end of the uncategorised", () => {
    expect(ids(movedToCategory(entries, { kind: "voice", id: "a" }, "c"))).toEqual(["c", "b", "a"]);
    expect(ids(movedToCategory(entries, { kind: "text", id: "b" }, ""))).toEqual(["a", "b", "c"]);
  });

  test("a category or room that is gone changes nothing", () => {
    expect(movedToCategory(entries, { kind: "voice", id: "a" }, "gone")).toBe(entries);
    expect(movedToCategory(entries, { kind: "voice", id: "gone" }, "c")).toBe(entries);
  });
});
