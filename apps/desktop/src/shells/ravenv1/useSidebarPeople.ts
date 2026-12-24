import { useState } from "react";
import type { ChatStore } from "@/lib/chat/store";
import type { ChatState } from "@/lib/chat/types";
import { nextHeld, peopleSections, type PeopleSections, type PersonRoom } from "./friendsAndGroups";
import { spaceRooms } from "./sidebarRooms";
import type { RavenShellData, RavenView, ShellPerson } from "./state";
import { useFriendsAndGroups, useRavenConversation } from "./useChat";

/** Everything the People tab and the rail list, and which conversation is held under New. */
export function useSidebarPeople(chat: ChatStore | null, state: ChatState | null, data: RavenShellData, view: RavenView) {
  const { shown, offline, activePersonId, activeConversationId } = useFriendsAndGroups(chat, data, view);
  const raven = useRavenConversation(chat);
  const [held, setHeld] = useState({ activeId: "", heldId: "" });
  const next = nextHeld(held, activeConversationId, (id) => (state?.conversations[id]?.summary.unreadCount ?? 0) > 0);
  if (next !== held) setHeld(next);

  // A room's place in the owner's order, space by space; temporary rooms come after.
  const order = new Map<string, number>();
  for (const tree of data.trees) for (const room of spaceRooms(data, state, tree.id)) order.set(room.id, order.size);
  const roomOf = (person: ShellPerson): PersonRoom | null => {
    for (const id of person.activeNestIds) {
      const nest = data.getNest(id);
      // A room you are not told about leaves the person simply around.
      if (nest) return { id, name: nest.name, rank: order.get(id) ?? order.size };
    }
    return null;
  };
  const sections: PeopleSections = peopleSections({ rows: [...shown, ...offline], raven, heldId: next.heldId, activeId: activeConversationId, roomOf });
  return {
    sections,
    raven,
    activePersonId,
    activeConversationId,
    /** Said when a row under New is opened, before its unread count is cleared. */
    hold: (conversationId: string) => setHeld({ activeId: conversationId, heldId: conversationId }),
  };
}

export type SidebarPeopleState = ReturnType<typeof useSidebarPeople>;
