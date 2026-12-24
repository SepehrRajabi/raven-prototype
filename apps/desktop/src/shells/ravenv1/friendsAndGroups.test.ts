import { describe, expect, test } from "bun:test";
import type { ChatConversation } from "@/lib/chat/types";
import { filterPeople, friendsAndGroups, GROUP_RECENT_MS, GROUPS_SHOWN, nextHeld, peopleSections, type FriendsAndGroupsRow, type NewRow } from "./friendsAndGroups";
import { strangerNamed } from "./people";
import type { ShellPerson } from "./state";

const NOW = 1_800_000_000_000;

function person(id: string, presence: ShellPerson["presence"], activeNestIds: string[] = []): ShellPerson {
  return { id, name: id[0].toUpperCase() + id.slice(1), presence, treeIds: [], activeNestIds, relationship: "friend" };
}

function conversation(patch: Partial<ChatConversation>): ChatConversation {
  return {
    id: "c",
    kind: "dm",
    name: "",
    topic: "",
    role: "member",
    canSend: true,
    canManage: false,
    memberCount: 2,
    lastSeq: 1,
    lastActivityMs: NOW,
    unreadCount: 0,
    readSeq: 0,
    hideRev: 0,
    visibleFromSeq: 0,
    archived: false,
    createdAt: "2026-10-16T00:00:00Z",
    ...patch,
  };
}

const dm = (peer: string, patch: Partial<ChatConversation> = {}) =>
  conversation({ id: `dm-${peer}`, name: peer, peer: { id: peer, username: peer, displayName: peer }, ...patch });
const group = (id: string, patch: Partial<ChatConversation> = {}) => conversation({ id, kind: "group", name: id, memberCount: 3, ...patch });

const label = (row: FriendsAndGroupsRow) => (row.kind === "group" ? `group:${row.conversation.id}` : `${row.former ? "former" : "person"}:${row.person.id}`);
const run = (friends: ShellPerson[], conversations: ChatConversation[], activeConversationId = "") =>
  friendsAndGroups({ friends, conversations, personFor: strangerNamed, activeConversationId, now: NOW });

describe("friendsAndGroups", () => {
  test("reachable friends first by reachability then name, then groups, then offline friends", () => {
    const result = run(
      [person("zoe", "open"), person("ava", "around"), person("sam", "dnd", ["nest-1"]), person("omar", "offline"), person("ivy", "invisible")],
      [group("crew", { lastActivityMs: NOW - 1000 }), group("book-club", { lastActivityMs: NOW - 10 })],
    );
    expect(result.shown.map(label)).toEqual(["person:sam", "person:zoe", "person:ava", "group:book-club", "group:crew"]);
    expect(result.offline.map(label)).toEqual(["person:ivy", "person:omar"]);
  });

  test("a friend's row carries their direct message and its unread count, without moving", () => {
    const quiet = run([person("ava", "open"), person("ben", "open")], []);
    const loud = run([person("ava", "open"), person("ben", "open")], [dm("ben", { unreadCount: 5, lastActivityMs: NOW })]);
    expect(loud.shown.map(label)).toEqual(quiet.shown.map(label));
    const ben = loud.shown[1];
    expect(ben.kind === "person" && ben.conversation?.unreadCount).toBe(5);
  });

  test("an offline friend with unread messages is lifted out of the disclosure", () => {
    const result = run([person("ava", "open"), person("omar", "offline"), person("pia", "offline")], [dm("omar", { unreadCount: 2 })]);
    expect(result.shown.map(label)).toEqual(["person:ava", "person:omar"]);
    expect(result.offline.map(label)).toEqual(["person:pia"]);
  });

  test("the open conversation with an offline friend stays in view", () => {
    const result = run([person("omar", "offline")], [dm("omar")], "dm-omar");
    expect(result.shown.map(label)).toEqual(["person:omar"]);
    expect(result.offline).toEqual([]);
  });

  test("someone who is no longer a friend shows only while something is unread", () => {
    expect(run([], [dm("kai")]).shown).toEqual([]);
    const unread = run([], [dm("kai", { unreadCount: 1 })]);
    expect(unread.shown.map(label)).toEqual(["former:kai"]);
    const row = unread.shown[0];
    expect(row.kind === "person" && row.person.presenceUnknown).toBe(true);
  });

  test("groups: unread or recently active, newest first, at most a handful", () => {
    const stale = group("stale", { lastActivityMs: NOW - GROUP_RECENT_MS - 1 });
    const staleUnread = group("stale-unread", { lastActivityMs: NOW - GROUP_RECENT_MS - 2, unreadCount: 1 });
    const recent = Array.from({ length: GROUPS_SHOWN + 2 }, (_, index) => group(`g${index}`, { lastActivityMs: NOW - index }));
    const result = run([], [stale, staleUnread, ...recent]);
    const shown = result.shown.map(label);
    expect(shown).toHaveLength(GROUPS_SHOWN);
    expect(shown).toContain("group:stale-unread");
    expect(shown).not.toContain("group:stale");
    expect(shown[0]).toBe("group:g0");
    expect(shown[shown.length - 1]).toBe("group:stale-unread");
  });

  test("the open group is listed even when it is old", () => {
    const result = run([], [group("old", { lastActivityMs: 0 })], "old");
    expect(result.shown.map(label)).toEqual(["group:old"]);
  });
});

describe("filterPeople", () => {
  const ctx = (id: string, treeIds: string[], presence: ShellPerson["presence"] = "offline"): ShellPerson => ({ ...person(id, presence), treeIds, relationship: "context" });
  const rows: FriendsAndGroupsRow[] = [
    { kind: "person", person: person("dana", "open") },
    { kind: "person", person: person("omar", "offline") },
    { kind: "group", conversation: group("Dance class") },
    { kind: "group", conversation: group("Book club") },
  ];
  const people = [person("dana", "open"), ctx("adam", ["t2", "t1"]), ctx("candace", ["t1"], "open"), ctx("bo", ["t1"])];
  const archived = [group("Old dance crew", { archived: true }), dm("kai", { archived: true, name: "Kai" })];
  const others = [group("Quiet dancers"), dm("lee", { name: "Lee" })];
  const run = (query: string) => filterPeople({ query, rows, people, others, archived, treeName: (id) => `Tree ${id}` });

  test("an empty query leaves everything alone", () => {
    const result = run("  ");
    expect(result.rows).toHaveLength(4);
    expect(result.inTrees).toEqual([]);
    expect(result.others).toEqual([]);
    expect(result.archived).toEqual([]);
  });

  test("matches names anywhere, ignoring case, in all three sections", () => {
    const result = run("DA");
    expect(result.rows.map(label)).toEqual(["person:dana", "group:Dance class"]);
    expect(result.inTrees.map((entry) => entry.person.id)).toEqual(["candace", "adam"]);
    expect(result.others.map((entry) => entry.id)).toEqual(["Quiet dancers"]);
    expect(result.archived.map((entry) => entry.id)).toEqual(["Old dance crew"]);
  });

  test("people from your trees carry the first tree you share, and friends are not repeated there", () => {
    const result = run("adam");
    expect(result.inTrees).toEqual([{ person: people[1], caption: "Tree t2" }]);
    expect(run("dana").inTrees).toEqual([]);
  });

  test("a leading @ is ignored and handles match", () => {
    expect(run("@omar").rows.map(label)).toEqual(["person:omar"]);
    expect(run("zzz")).toEqual({ rows: [], inTrees: [], others: [], archived: [] });
  });
});

describe("peopleSections", () => {
  const rooms: Record<string, { id: string; name: string; rank: number }> = { lounge: { id: "lounge", name: "Lounge", rank: 1 }, studio: { id: "studio", name: "Studio", rank: 0 } };
  const message = (at: number) => ({ lastActivityMs: at, lastMessage: { id: "m", seq: 1, kind: "text" as const, senderId: "x", senderName: "X", excerpt: "hi", deleted: false, createdAt: "" } });
  const key = (row: NewRow) => (row.kind === "person" ? row.person.id : row.conversation.id);
  const sections = (friends: ShellPerson[], conversations: ChatConversation[], heldId = "", activeId = heldId, raven?: ChatConversation) => {
    const result = friendsAndGroups({ friends, conversations, personFor: strangerNamed, activeConversationId: activeId, now: NOW });
    const out = peopleSections({
      rows: [...result.shown, ...result.offline],
      raven,
      heldId,
      activeId,
      roomOf: (person) => rooms[person.activeNestIds[0] ?? ""] ?? null,
    });
    return {
      fresh: out.fresh.map(key),
      inRoom: out.inRoom.map((item) => `${item.row.person.id}@${item.room.name}`),
      around: out.around.map((row) => row.person.id),
      groups: out.groups.map((row) => row.conversation.id),
      away: out.away.map((row) => row.person.id),
    };
  };

  test("by who wrote, then who is in a room and which, who is around and who is away", () => {
    const out = sections(
      [person("ava", "open"), person("ben", "around", ["lounge"]), person("cy", "around", ["studio"]), person("dee", "dnd"), person("eli", "offline")],
      [group("crew")],
    );
    expect(out).toEqual({ fresh: [], inRoom: ["cy@Studio", "ben@Lounge"], around: ["ava", "dee"], groups: ["crew"], away: ["eli"] });
  });

  test("unread conversations are under New, newest first, wherever the person is", () => {
    const out = sections(
      [person("ava", "open"), person("ben", "around", ["lounge"]), person("eli", "offline")],
      [dm("ben", { unreadCount: 1, ...message(NOW - 20) }), dm("eli", { unreadCount: 2, ...message(NOW - 10) }), group("crew", { unreadCount: 1, ...message(NOW) }), dm("kai", { unreadCount: 1, ...message(NOW - 30) })],
    );
    expect(out.fresh).toEqual(["crew", "eli", "ben", "kai"]);
    expect(out).toMatchObject({ inRoom: [], around: ["ava"], groups: [], away: [] });
  });

  test("Raven's messages are under New only while unread", () => {
    const raven = conversation({ id: "raven", kind: "raven", unreadCount: 1, ...message(NOW) });
    expect(sections([], [], "", "", raven).fresh).toEqual(["raven"]);
    expect(sections([], [], "", "", { ...raven, unreadCount: 0 }).fresh).toEqual([]);
  });

  test("the one opened from New stays there after it is read", () => {
    const out = sections([person("ava", "open"), person("ben", "open")], [dm("ben", message(NOW))], "dm-ben");
    expect(out.fresh).toEqual(["ben"]);
    expect(out.around).toEqual(["ava"]);
  });

  test("a message arriving in the chat you are reading does not move its row", () => {
    const out = sections([person("ben", "open")], [dm("ben", { unreadCount: 1, ...message(NOW) })], "", "dm-ben");
    expect(out.fresh).toEqual([]);
    expect(out.around).toEqual(["ben"]);
  });

  test("people around are ordered by their last message, and an unwritten chat changes nothing", () => {
    const out = sections([person("ava", "open"), person("ben", "open"), person("cy", "open")], [dm("cy", message(NOW)), dm("ben", { lastActivityMs: NOW })]);
    expect(out.around).toEqual(["cy", "ava", "ben"]);
  });
});

describe("nextHeld", () => {
  const unread = (id: string) => id === "new";
  test("holds what was unread as it was opened, until you leave it", () => {
    const opened = nextHeld({ activeId: "", heldId: "" }, "new", unread);
    expect(opened).toEqual({ activeId: "new", heldId: "new" });
    expect(nextHeld(opened, "new", () => false)).toBe(opened);
    expect(nextHeld(opened, "other", unread)).toEqual({ activeId: "other", heldId: "" });
    expect(nextHeld(opened, "", unread)).toEqual({ activeId: "", heldId: "" });
  });

  test("does not take up a chat that turns unread while you read it", () => {
    const read = nextHeld({ activeId: "", heldId: "" }, "old", unread);
    expect(nextHeld(read, "old", () => true)).toBe(read);
  });
});
