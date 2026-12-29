import type { ReactNode } from "react";
import { Hash, PanelLeftOpen, Search, Users } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { ConversationAvatar, SavedAvatar, UnreadDot } from "@/components/chat/ConversationRow";
import { api } from "@/lib/api";
import { unreadLabel } from "@/lib/chat/reducer";
import type { ChatStore } from "@/lib/chat/store";
import { cn } from "@/lib/utils";
import { LiveDot, NestGlyph, PersonAvatar } from "./atoms";
import type { FriendsAndGroupsRow, NewRow } from "./friendsAndGroups";
import { orderLiveNests } from "./liveCards";
import { focusGlobalSearch } from "./searchFocus";
import { roomCount } from "./sidebarRooms";
import { peopleTabWords, spacesTabWords, waitingFaces, type SidebarLens, type Waiter } from "./sidebarLens";
import { WaiterAvatar } from "./SidebarTabs";
import { PRESENCE, type RavenShellData, type RavenView } from "./state";
import { useOpenPerson, useOpenSaved } from "./useChat";
import type { RavenMediaAdapterState } from "./useRavenMediaAdapter";
import type { SidebarPeopleState } from "./useSidebarPeople";
import { nestView } from "./views/shared";

/** The sidebar collapsed to a column of marks, with the same two tabs and the same waiting marks. */
export function SidebarRail({
  data,
  media,
  chat,
  view,
  people,
  lens,
  waiting,
  newRooms,
  unreadSpaces,
  home,
  onLens,
  onExpand,
  onNavigate,
}: {
  data: RavenShellData;
  media: RavenMediaAdapterState;
  chat: ChatStore | null;
  view: RavenView;
  people: SidebarPeopleState;
  lens: SidebarLens;
  waiting: readonly Waiter[];
  newRooms: number;
  /** Spaces with a room that has new messages. */
  unreadSpaces: ReadonlySet<string>;
  /** The server's picture, which is also the way Home. */
  home: ReactNode;
  onLens: (lens: SidebarLens) => void;
  onExpand: () => void;
  onNavigate: (view: RavenView) => void;
}) {
  const saved = useOpenSaved(chat, onNavigate);
  const { open: openPerson, openingId } = useOpenPerson(chat, onNavigate);
  const { sections, raven, activePersonId, activeConversationId, hold } = people;
  const live = orderLiveNests({
    active: data.activeNests,
    temporary: data.temporaryNests,
    hereId: media.activeNestId,
    friendIds: new Set(data.friends.map((friend) => friend.userId)),
  }).filter((nest) => roomCount(nest, data) > 0);

  const rows: (NewRow | FriendsAndGroupsRow)[] = [...sections.fresh, ...sections.inRoom.map((item) => item.row), ...sections.around];
  const personOrGroup = (row: NewRow | FriendsAndGroupsRow) => {
    const unread = (row.conversation?.unreadCount ?? 0) > 0;
    const fresh = sections.fresh.includes(row as NewRow);
    if (row.kind !== "person") {
      const conversation = row.conversation;
      return (
        <RailButton
          key={conversation.id}
          label={[conversation.name, row.kind === "group" ? "group" : null, unread ? "unread" : null].filter(Boolean).join(" · ")}
          active={conversation.id === activeConversationId}
          onClick={() => {
            if (fresh) hold(conversation.id);
            onNavigate({ kind: "chat", id: conversation.id });
          }}
        >
          <Marked unread={unread}>
            <ConversationAvatar conversation={conversation} className="h-7 w-7 rounded-chip text-caption" />
          </Marked>
        </RailButton>
      );
    }
    const { person, former, conversation } = row;
    const room = sections.inRoom.find((item) => item.row.person.id === person.id)?.room;
    return (
      <RailButton
        key={person.id}
        label={[person.name, room ? `in ${room.name}` : former ? null : PRESENCE[person.presence].label, unread ? "unread" : null].filter(Boolean).join(" · ")}
        active={person.id === activePersonId}
        disabled={openingId === person.id}
        onClick={() => {
          if (fresh && conversation) hold(conversation.id);
          if (former && conversation) onNavigate({ kind: "chat", id: conversation.id });
          else openPerson(person.id);
        }}
      >
        <Marked unread={unread}>
          <PersonAvatar id={person.id} name={person.name} presence={former ? undefined : person.presence} surface="canvas" className="h-7 w-7" />
        </Marked>
      </RailButton>
    );
  };

  const { faces, more } = waitingFaces(waiting);

  return (
    <nav aria-label="Raven" className="flex min-h-0 flex-1 flex-col items-center gap-1 pb-2 pt-1">
      <RailButton label="Expand sidebar" onClick={onExpand}>
        <PanelLeftOpen className="h-4 w-4" />
      </RailButton>
      {home}
      <RailButton label="Go to" onClick={() => focusGlobalSearch()}>
        <Search className="h-4 w-4" />
      </RailButton>
      <div role="tablist" aria-label="Sidebar" aria-orientation="vertical" className="flex shrink-0 flex-col gap-0.5 rounded-card bg-card p-[3px]">
        {(["places", "people"] as const).map((tab) => {
          const selected = lens === tab;
          const words = tab === "places" ? spacesTabWords(selected ? 0 : newRooms, data.labels) : selected ? "People" : peopleTabWords(waiting);
          return (
            <Tooltip key={tab} label={words} side="right">
              <button
                type="button"
                role="tab"
                aria-selected={selected}
                aria-label={words}
                onClick={() => onLens(tab)}
                className={cn("relative flex h-8 w-[34px] items-center justify-center rounded-[9px] transition-colors", selected ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {tab === "places" ? <Hash className="h-4 w-4" /> : <Users className="h-4 w-4" />}
                {selected ? null : tab === "places" ? (
                  newRooms ? <RailCount className="-right-1.5 -top-1">{unreadLabel(newRooms)}</RailCount> : null
                ) : faces.length ? (
                  <>
                    <span aria-hidden className="absolute -right-2 -top-0.5 flex rounded-full outline outline-2 outline-foreground">
                      <WaiterAvatar waiter={faces[0]} className="h-4 w-4 text-[8px]" />
                    </span>
                    {waiting.length > 1 ? <RailCount className="-bottom-0.5 -right-2">{`+${waiting.length - 1}`}</RailCount> : null}
                  </>
                ) : null}
              </button>
            </Tooltip>
          );
        })}
      </div>
      <div className="my-1 h-px w-6 shrink-0 bg-border" />
      {/* No scrollbar: it would push this column of marks off the centre of the ones above. */}
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-y-auto py-1 [&::-webkit-scrollbar]:hidden">
        {lens === "places" ? (
          <>
            {live.map((nest) => {
              const tree = nest.treeId ? data.getTree(nest.treeId) : undefined;
              const here = media.activeNestId === nest.id;
              return (
                <RailButton
                  key={nest.id}
                  label={[nest.name, tree?.name ?? data.labels.temporaryNest, here ? "you’re here" : "live"].join(" · ")}
                  active={(view.kind === "nest" || view.kind === "waiting") && view.id === nest.id}
                  onClick={() => onNavigate(nestView(nest))}
                >
                  <span className="flex rounded-control ring-2 ring-live ring-offset-1 ring-offset-background">
                    {tree ? (
                      <Avatar name={tree.name} src={api.treeAvatarUrl(tree.id, tree.updatedAt)} className="h-7 w-7 rounded-control" />
                    ) : (
                      <span className="flex h-7 w-7 items-center justify-center rounded-control bg-secondary">
                        <NestGlyph kind="voice" className="text-live" />
                      </span>
                    )}
                  </span>
                </RailButton>
              );
            })}
            {data.trees.map((tree) => {
              const busy = live.some((nest) => nest.treeId === tree.id);
              const unread = unreadSpaces.has(tree.id);
              return (
                <RailButton
                  key={tree.id}
                  label={[tree.name, busy ? "live" : null, unread ? "unread" : null].filter(Boolean).join(" · ")}
                  active={(view.kind === "tree" || view.kind === "tree-settings") && view.id === tree.id}
                  onClick={() => onNavigate({ kind: "tree", id: tree.id })}
                >
                  <span className="relative">
                    <Avatar name={tree.name} src={api.treeAvatarUrl(tree.id, tree.updatedAt)} className="h-7 w-7 rounded-control" />
                    {busy ? <LiveDot className="absolute -right-0.5 -top-0.5 h-2 w-2 outline outline-2 outline-background" /> : null}
                    {unread ? <UnreadDot className="absolute -bottom-0.5 -right-0.5 h-2 w-2 outline outline-2 outline-background" /> : null}
                  </span>
                </RailButton>
              );
            })}
          </>
        ) : (
          <>
            {chat && data.user ? (
              <RailButton label="Saved messages" active={view.kind === "chat" && view.id === saved.savedId} disabled={saved.opening} onClick={saved.open}>
                <SavedAvatar userId={data.user.id} name={data.preferences.displayName || data.user.username} className="h-7 w-7" />
              </RailButton>
            ) : null}
            {raven && !sections.fresh.some((row) => row.kind === "raven") ? (
              <RailButton label={raven.name} active={raven.id === activeConversationId} onClick={() => onNavigate({ kind: "chat", id: raven.id })}>
                <ConversationAvatar conversation={raven} className="h-7 w-7" />
              </RailButton>
            ) : null}
            {rows.map(personOrGroup)}
          </>
        )}
      </div>
    </nav>
  );
}

function Marked({ unread, children }: { unread: boolean; children: ReactNode }) {
  return (
    <span className="relative">
      {children}
      {unread ? <UnreadDot className="absolute -right-0.5 -top-0.5 h-2 w-2 outline outline-2 outline-background" /> : null}
    </span>
  );
}

function RailCount({ children, className }: { children: ReactNode; className: string }) {
  return <span aria-hidden className={cn("absolute grid h-4 min-w-4 place-items-center rounded-full bg-foreground px-1 text-caption font-semibold tabular-nums text-background", className)}>{children}</span>;
}

function RailButton({ label, active, disabled, onClick, children }: { label: string; active?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip label={label} side="right">
      <button
        type="button"
        aria-label={label}
        aria-current={active ? "page" : undefined}
        disabled={disabled}
        onClick={onClick}
        className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-control text-muted-foreground transition-colors", active ? "bg-secondary text-foreground" : "hover:bg-secondary/60 hover:text-foreground")}
      >
        {children}
      </button>
    </Tooltip>
  );
}
