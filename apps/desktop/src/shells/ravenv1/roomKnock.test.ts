import { describe, expect, test } from "bun:test";
import type { Knock } from "@/lib/api";
import { createRoomKnocks } from "./roomKnock";

/** A server whose replies to `createKnock` arrive only when the test says so. */
function rig() {
  const replies: Array<(id: string) => void> = [];
  const dismissed: string[] = [];
  const knocks = createRoomKnocks({
    createKnock: () => new Promise((resolve) => replies.push((id) => resolve({ knock: { id } }))),
    dismissKnock: async (id) => {
      dismissed.push(id);
    },
  });
  return { knocks, replies, dismissed };
}

const room = "me:kitchen";
const listed = (status: Knock["status"], id = "k1") => [{ id, nestId: "kitchen", fromUserId: "me", status } as Knock];
const find = (knocks: ReturnType<typeof rig>["knocks"], list: Knock[], tracked: string | null = null) =>
  knocks.find(room, list, tracked, "kitchen", "me");

describe("room knocks", () => {
  test("a knock cancelled before the server answers never comes back", async () => {
    const { knocks, replies, dismissed } = rig();
    const sending = knocks.send(room, "kitchen");
    knocks.cancel(room, null);
    // The server already has it and someone inside may answer: it must not be picked up.
    expect(find(knocks, listed("pending"))).toBeNull();
    replies[0]("k1");
    expect(await sending).toBeNull();
    expect(dismissed).toEqual(["k1"]);
    expect(find(knocks, listed("pending"))).toBeNull();
    expect(find(knocks, listed("accepted"), "k1")).toBeNull();
  });

  test("a knock cancelled while waiting ignores a late acceptance", async () => {
    const { knocks, replies, dismissed } = rig();
    const sending = knocks.send(room, "kitchen");
    replies[0]("k1");
    expect(await sending).toBe("k1");
    knocks.cancel(room, "k1");
    expect(dismissed).toEqual(["k1"]);
    expect(find(knocks, listed("accepted"), "k1")).toBeNull();
  });

  test("knocking again after a cancel keeps the new knock", async () => {
    const { knocks, replies, dismissed } = rig();
    const first = knocks.send(room, "kitchen");
    knocks.cancel(room, null);
    const second = knocks.send(room, "kitchen");
    // The server gives both sends the same pending knock.
    replies[0]("k1");
    replies[1]("k1");
    expect(await first).toBeNull();
    expect(await second).toBe("k1");
    expect(dismissed).toEqual([]);
    expect(find(knocks, listed("accepted"), "k1")?.own).toBe(true);
  });

  test("a knock this window did not send never enters by itself", () => {
    const { knocks } = rig();
    expect(find(knocks, listed("pending"))?.own).toBe(false);
    expect(find(knocks, listed("accepted"), "k1")?.own).toBe(false);
  });
});
