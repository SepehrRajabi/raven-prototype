import type { LauncherNest, Nest, TreeDetails, TreeMember, TreeVisibility } from "@/lib/api";
import { displayNameFor, presenceFromApi } from "./state";

export type CreateChoice = "voice" | "text" | "category" | "announcement" | "event" | "person";

/**
 * What a space page's header offers. Rooms need `rooms.manage`, people `members.manage` and
 * the board `board.manage`: separate permissions, so none hides another's entry. Text
 * rooms, categories and arranging only exist when the server has chat.
 */
export function lobbyMenus({ canRooms, canMembers, canBoard, hasChat }: { canRooms: boolean; canMembers: boolean; canBoard: boolean; hasChat: boolean }): { create: CreateChoice[]; arrange: boolean } {
  const create: CreateChoice[] = canRooms ? (hasChat ? ["voice", "text", "category"] : ["voice"]) : [];
  if (canBoard) create.push("announcement", "event");
  if (canMembers) create.push("person");
  return { create, arrange: canRooms && hasChat };
}

/** The line under a space's name, in parts. */
export function treeSubtitleParts({ visibility, members, inside, nestSingular }: { visibility: TreeVisibility; members: number; inside: number; nestSingular: string }) {
  return {
    visibility: visibility === "public" ? "Public" : "Private",
    members: `${members} ${members === 1 ? "member" : "members"}`,
    inside: inside > 0 ? `${inside} in a ${nestSingular}` : null,
  };
}

/** The tree's live rooms, with the launcher's richer data (who is inside) where it has it. */
export function liveTreeNests(details: Pick<TreeDetails, "activeNests">, launcher: readonly LauncherNest[]): (Nest | LauncherNest)[] {
  return details.activeNests.map((nest) => launcher.find((candidate) => candidate.id === nest.id) ?? nest);
}

/** All the tree's voice nests: live ones first (with who is inside), then the quiet ones. */
export function treeVoiceNests(details: Pick<TreeDetails, "activeNests" | "inactiveNests">, launcher: readonly LauncherNest[]): (Nest | LauncherNest)[] {
  return [...liveTreeNests(details, launcher), ...details.inactiveNests];
}

export type MemberGroups = { here: TreeMember[]; around: TreeMember[] };

function rank(member: TreeMember) {
  const presence = presenceFromApi({ state: member.presenceState, reachability: member.reachability });
  if (presence === "open") return 0;
  if (presence === "around") return 1;
  if (presence === "focused") return 2;
  return 3;
}

/** People in a nest, then people who are around. Offline and invisible members are left out; Space settings › Members lists everyone. */
export function groupMembers(members: readonly TreeMember[]): MemberGroups {
  const sorted = [...members].sort((a, b) => rank(a) - rank(b) || displayNameFor(a).localeCompare(displayNameFor(b)));
  const groups: MemberGroups = { here: [], around: [] };
  for (const member of sorted) {
    const presence = presenceFromApi({ state: member.presenceState, reachability: member.reachability });
    if (presence === "offline" || presence === "invisible") continue;
    if (member.activeNestId) groups.here.push(member);
    else groups.around.push(member);
  }
  return groups;
}
