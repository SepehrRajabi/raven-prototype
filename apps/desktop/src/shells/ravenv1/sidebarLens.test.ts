import { describe, expect, test } from "bun:test";
import type { ChatConversation } from "@/lib/chat/types";
import { peopleTabWords, peopleWaiting, roomsWithNew, spacesTabWords, waitingFaces } from "./sidebarLens";
import type { PendingItem } from "./state";

const conversation = (id: string, patch: Partial<ChatConversation> = {}): ChatConversation => ({
  id,
  kind: "dm",
  name: id,
  topic: "",
  role: "member",
  canSend: true,
  canManage: false,
  memberCount: 2,
  lastSeq: 1,
  lastActivityMs: 0,
  unreadCount: 1,
  readSeq: 0,
  hideRev: 0,
  visibleFromSeq: 0,
  archived: false,
  createdAt: "2026-10-16T00:00:00Z",
  ...patch,
});
const dm = (peer: string, patch: Partial<ChatConversation> = {}) => conversation(`dm-${peer}`, { name: peer, peer: { id: peer, username: peer, displayName: peer }, ...patch });
const knock = (from: string): PendingItem => ({ id: `k-${from}`, kind: "knock", from, fromId: from, context: "", knock: {} as never });
const labels = { treePlural: "Spaces", nestSingular: "Room", nestPlural: "Rooms" };

describe("peopleWaiting", () => {
  test("people reaching you first, then whoever wrote, newest first, each once", () => {
    const waiting = peopleWaiting(
      [knock("sam")],
      [dm("ava", { lastActivityMs: 10 }), conversation("crew", { kind: "group", lastActivityMs: 30 }), dm("sam", { lastActivityMs: 20 })],
    );
    expect(waiting.map((waiter) => waiter.name)).toEqual(["sam", "crew", "ava"]);
  });

  test("text rooms, Saved messages, archived and read chats do not wait", () => {
    const quiet = [conversation("standup", { kind: "nest" }), conversation("saved", { kind: "saved" }), dm("ava", { archived: true }), dm("ben", { unreadCount: 0 })];
    expect(peopleWaiting([], quiet)).toEqual([]);
  });

  test("an invite, which names nobody's id, still counts", () => {
    const invite: PendingItem = { id: "i", kind: "invite", from: "Lee", nestId: "n", context: "" };
    expect(peopleWaiting([invite], []).map((waiter) => [waiter.name, waiter.personId])).toEqual([["Lee", undefined]]);
  });
});

test("waitingFaces: two faces, or one and the count of the rest", () => {
  expect(waitingFaces([1])).toEqual({ faces: [1], more: 0 });
  expect(waitingFaces([1, 2])).toEqual({ faces: [1, 2], more: 0 });
  expect(waitingFaces([1, 2, 3])).toEqual({ faces: [1], more: 2 });
});

test("roomsWithNew counts the text rooms of your spaces that have something new", () => {
  const rooms = [
    conversation("a", { kind: "nest", treeId: "t", unreadCount: 12 }),
    conversation("b", { kind: "nest", treeId: "t" }),
    conversation("c", { kind: "nest", treeId: "t", unreadCount: 0 }),
    conversation("d", { kind: "nest", treeId: "gone" }),
    dm("ava"),
  ];
  expect(roomsWithNew(rooms, new Set(["t"]))).toBe(2);
});

describe("what the closed tab says", () => {
  test("names the faces and counts the rest", () => {
    expect(peopleTabWords([])).toBe("People");
    expect(peopleTabWords(peopleWaiting([], [dm("ava", { lastActivityMs: 2 }), dm("ben", { lastActivityMs: 1 })]))).toBe("People, new messages from ava and ben");
    expect(peopleTabWords(peopleWaiting([], [dm("a", { lastActivityMs: 3 }), dm("b"), dm("c")]))).toBe("People, new messages from a and 2 others");
    expect(peopleTabWords(peopleWaiting([knock("sam")], []))).toBe("People, waiting for you: sam");
  });

  test("counts rooms in the user's words", () => {
    expect(spacesTabWords(0, labels)).toBe("Spaces");
    expect(spacesTabWords(1, labels)).toBe("Spaces, new messages in 1 room");
    expect(spacesTabWords(3, labels)).toBe("Spaces, new messages in 3 rooms");
  });
});
