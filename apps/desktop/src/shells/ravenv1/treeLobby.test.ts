import { describe, expect, test } from "bun:test";
import type { TreeMember } from "@/lib/api";
import type { LauncherNest, Nest } from "@/lib/api";
import { groupMembers, liveTreeNests, lobbyMenus, treeSubtitleParts } from "./treeLobby";

describe("lobbyMenus", () => {
  const none = { canRooms: false, canMembers: false, canBoard: false, hasChat: true };

  test("an owner can make everything and arrange", () => {
    expect(lobbyMenus({ canRooms: true, canMembers: true, canBoard: true, hasChat: true })).toEqual({ create: ["voice", "text", "category", "announcement", "event", "person"], arrange: true });
  });

  test("without chat only a voice nest can be made and there is nothing to arrange", () => {
    expect(lobbyMenus({ ...none, canRooms: true, hasChat: false })).toEqual({ create: ["voice"], arrange: false });
  });

  test("each permission offers its own entries and no others", () => {
    expect(lobbyMenus({ ...none, canMembers: true })).toEqual({ create: ["person"], arrange: false });
    expect(lobbyMenus({ ...none, canBoard: true })).toEqual({ create: ["announcement", "event"], arrange: false });
  });

  test("a member gets nothing", () => {
    expect(lobbyMenus(none)).toEqual({ create: [], arrange: false });
  });
});

describe("treeSubtitleParts", () => {
  test("says visibility and the member count, and who is inside only when someone is", () => {
    expect(treeSubtitleParts({ visibility: "private", members: 5, inside: 2, nestSingular: "nest" })).toEqual({ visibility: "Private", members: "5 members", inside: "2 in a nest" });
    expect(treeSubtitleParts({ visibility: "public", members: 1, inside: 0, nestSingular: "nest" })).toEqual({ visibility: "Public", members: "1 member", inside: null });
  });
});

const member = (userId: string, patch: Partial<TreeMember> = {}): TreeMember =>
  ({ treeId: "t", userId, username: userId, displayName: userId, role: "member", state: "joined", presenceState: "available", reachability: "around", ...patch }) as TreeMember;

describe("groupMembers", () => {
  test("splits into here and around, open people first, and leaves the away out", () => {
    const groups = groupMembers([
      member("zed", { presenceState: "offline" }),
      member("bea", { activeNestId: "n1" }),
      member("cal", { reachability: "focused" }),
      member("dan", { reachability: "open" }),
      member("eve", { presenceState: "invisible" }),
    ]);
    expect(groups.here.map((item) => item.userId)).toEqual(["bea"]);
    expect(groups.around.map((item) => item.userId)).toEqual(["dan", "cal"]);
  });

  test("someone who is away is never listed as here", () => {
    const groups = groupMembers([member("ava", { presenceState: "offline", activeNestId: "n1" })]);
    expect(groups.here).toEqual([]);
    expect(groups.around).toEqual([]);
  });
});

describe("liveTreeNests", () => {
  test("prefers the launcher's data for a nest and falls back to the tree's own", () => {
    const own = { id: "a", name: "A" } as Nest;
    const other = { id: "b", name: "B" } as Nest;
    const launcher = { id: "a", name: "A", currentParticipants: [{ userId: "u" }] } as unknown as LauncherNest;
    const merged = liveTreeNests({ activeNests: [own, other] }, [launcher]);
    expect(merged[0]).toBe(launcher);
    expect(merged[1]).toBe(other);
  });
});
