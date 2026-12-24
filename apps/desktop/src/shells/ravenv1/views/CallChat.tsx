import { useCallback, useEffect, useMemo } from "react";
import { ChevronDown, Maximize2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { existingNestRefs, orderedNestRefs } from "@/lib/chat/layout";
import { textNestsOfTree } from "@/lib/chat/reducer";
import type { ChatStore } from "@/lib/chat/store";
import type { ChatState } from "@/lib/chat/types";
import { cn } from "@/lib/utils";
import type { RavenShellData, RavenView } from "../state";
import { useChatState } from "../useChat";
import type { NestEntryController } from "../useNestEntry";
import type { RavenMediaAdapterState } from "../useRavenMediaAdapter";
import { ChatView } from "./ChatView";

interface RoomGroup {
  id: string;
  name: string;
  rooms: { id: string; name: string; unread: boolean }[];
}

/** Every text room you can read, this call's own space first, in the order the sidebar has them. */
function textRooms(state: ChatState | null, data: RavenShellData, treeId: string): RoomGroup[] {
  if (!state) return [];
  return [...data.trees]
    .sort((a, b) => Number(b.id === treeId) - Number(a.id === treeId))
    .flatMap((tree) => {
      const nests = textNestsOfTree(state, tree.id);
      const byId = new Map(nests.map((nest) => [nest.summary.id, nest.summary]));
      const rooms = orderedNestRefs(state.layouts[tree.id], existingNestRefs(nests, [])).flatMap((ref) => {
        const summary = ref.kind === "text" ? byId.get(ref.id) : undefined;
        return summary ? [{ id: summary.id, name: summary.name, unread: summary.unreadCount > 0 }] : [];
      });
      return rooms.length ? [{ id: tree.id, name: tree.name, rooms }] : [];
    });
}

/** The room last read beside each call, so Chat opens where you left it. Forgotten when Raven closes. */
const lastRoom = new Map<string, string>();

/** The room to open first: the last one read beside this call, or its space's first. Null when there is none to read. */
export function useCallChatRoom(chat: ChatStore | null, data: RavenShellData, nestId: string, treeId: string) {
  const state = useChatState(chat);
  const groups = useMemo(() => textRooms(state, data, treeId), [data, state, treeId]);
  const ids = groups.flatMap((group) => group.rooms.map((room) => room.id));
  const last = lastRoom.get(nestId);
  return { groups, first: last && ids.includes(last) ? last : ids[0] ?? null };
}

/** A text room read beside the call. Any room can be read here; the call goes on either way. */
export function CallChat({ roomId, at, groups, nestId, chat, data, media, entry, onRoom, onNavigate, onClose }: {
  roomId: string;
  at?: number;
  groups: readonly RoomGroup[];
  nestId: string;
  chat: ChatStore | null;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  onRoom: (id: string, at?: number) => void;
  onNavigate: (view: RavenView) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    lastRoom.set(nestId, roomId);
  }, [nestId, roomId]);
  // A message elsewhere opens here too: following a link does not take you away from the call.
  const navigate = useCallback((view: RavenView) => (view.kind === "chat" ? onRoom(view.id, view.at) : onNavigate(view)), [onNavigate, onRoom]);
  const name = groups.flatMap((group) => group.rooms).find((room) => room.id === roomId)?.name ?? "Chat";
  return (
    <aside aria-label="Chat beside the call" className="flex min-h-0 w-[350px] max-w-[50%] shrink-0 animate-fade-in flex-col bg-secondary/40">
      <div className="flex h-12 shrink-0 items-center gap-1 pl-2 pr-3">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="min-w-0 px-2.5 text-title-sm font-semibold text-foreground" aria-label={`${name}. Read another text room`}>
              <bdi className="min-w-0 truncate">{name}</bdi>
              <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto">
            {groups.map((group) => (
              <div key={group.id} role="group" aria-label={group.name}>
                <DropdownMenuLabel><bdi>{group.name}</bdi></DropdownMenuLabel>
                {group.rooms.map((room) => (
                  <DropdownMenuItem key={room.id} onSelect={() => onRoom(room.id)} className={cn(room.id === roomId && "bg-secondary")} aria-current={room.id === roomId || undefined}>
                    <bdi className="min-w-0 flex-1 truncate text-left">{room.name}</bdi>
                    {room.unread ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-foreground" role="img" aria-label="Unread" /> : null}
                  </DropdownMenuItem>
                ))}
              </div>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="flex-1" />
        <Button variant="ghost" size="icon-sm" aria-label="Open the room in full" onClick={() => onNavigate({ kind: "chat", id: roomId })}><Maximize2 className="h-4 w-4" /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Close the chat" onClick={onClose}><X className="h-4 w-4" /></Button>
      </div>
      {/* The room's own header would name it twice. */}
      <div className="raven-call-chat flex min-h-0 flex-1 flex-col">
        <ChatView
          key={roomId}
          conversationId={roomId}
          at={at}
          chat={chat}
          data={data}
          media={media}
          entry={entry}
          onNavigate={navigate}
          onBack={onClose}
        />
      </div>
    </aside>
  );
}
