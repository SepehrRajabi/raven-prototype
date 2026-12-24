import type { LauncherNest, Nest } from "@/lib/api";
import { existingNestRefs, orderedNestRefs } from "@/lib/chat/layout";
import { textNestsOfTree } from "@/lib/chat/reducer";
import type { ChatConversation, ChatState } from "@/lib/chat/types";
import type { RavenShellData } from "./state";
import { treeVoiceNests } from "./treeLobby";
import { nestPeople } from "./views/shared";

/** A space's room, voice or text, as the sidebar and Go to list it. */
export type SpaceRoom =
  | { kind: "voice"; id: string; name: string; nest: Nest | LauncherNest }
  | { kind: "text"; id: string; name: string; conversation: ChatConversation };

/** A space's rooms in the order its owner gave them. Categories are flattened. */
export function spaceRooms(data: Pick<RavenShellData, "treeDetails" | "activeNests">, state: ChatState | null, treeId: string): SpaceRoom[] {
  const details = data.treeDetails[treeId];
  const voice = details ? treeVoiceNests(details, data.activeNests) : [];
  const text = state ? textNestsOfTree(state, treeId) : [];
  const voiceById = new Map(voice.map((nest) => [nest.id, nest]));
  const textById = new Map(text.map((room) => [room.summary.id, room.summary]));
  return orderedNestRefs(state?.layouts[treeId], existingNestRefs(text, voice)).flatMap((ref): SpaceRoom[] => {
    if (ref.kind === "voice") {
      const nest = voiceById.get(ref.id);
      return nest ? [{ kind: "voice", id: nest.id, name: nest.name, nest }] : [];
    }
    const conversation = textById.get(ref.id);
    return conversation ? [{ kind: "text", id: conversation.id, name: conversation.name, conversation }] : [];
  });
}

/**
 * How many people are in a voice room. A room may send a count and no names, so the count is
 * never worked out from the names alone.
 */
export function roomCount(nest: Nest | LauncherNest, data: RavenShellData): number {
  const named = nestPeople(nest, data).length;
  // A room looked up on its own comes without a number; the list of live rooms has it.
  const counted = ("activeParticipantCount" in nest ? nest.activeParticipantCount : undefined) ?? data.activeNests.find((live) => live.id === nest.id)?.activeParticipantCount ?? 0;
  return Math.max(named, counted);
}
