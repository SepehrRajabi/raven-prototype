import { describe, expect, test } from "bun:test";
import type { LauncherNest, Nest } from "@/lib/api";
import { roomCount } from "./sidebarRooms";
import type { RavenShellData } from "./state";

const data = (live: Partial<LauncherNest>[]) => ({
  activeNests: live,
  getActiveSession: () => ({ participants: [] }),
}) as unknown as RavenShellData;

describe("roomCount", () => {
  test("a room that keeps names to itself still says how many are inside", () => {
    const lounge = { id: "lounge", name: "Lounge" } as Nest;
    expect(roomCount(lounge, data([{ id: "lounge", activeParticipantCount: 3 }]))).toBe(3);
  });

  test("nobody, when the room is not among the live ones", () => {
    expect(roomCount({ id: "lounge" } as Nest, data([{ id: "games", activeParticipantCount: 2 }]))).toBe(0);
  });

  test("never fewer than the names it does send", () => {
    const live = { id: "lounge", activeParticipantCount: 1, currentParticipants: [{ userId: "a" }, { userId: "b" }] } as LauncherNest;
    expect(roomCount(live, data([live]))).toBe(2);
  });
});
