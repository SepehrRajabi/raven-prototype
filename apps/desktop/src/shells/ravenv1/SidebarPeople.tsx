import { useMemo, useState } from "react";
import { UserPlus, Users } from "lucide-react";
import { NewGroupDialog } from "@/components/chat/ChatDialogs";
import { ConversationAvatar, GroupIndicator, MentionDot, MutedIndicator, SavedAvatar, SystemBadge, UnreadCount } from "@/components/chat/ConversationRow";
import { previewLine } from "@/lib/chat/text";
import type { ChatStore } from "@/lib/chat/store";
import type { ChatConversation, ChatState } from "@/lib/chat/types";
import { capabilitiesOf } from "@/lib/permissions";
import { statusCaption } from "@/lib/status";
import { cn } from "@/lib/utils";
import { PersonAvatar } from "./atoms";
import type { FriendsAndGroupsRow, NewRow, PersonRoom } from "./friendsAndGroups";
import { PendingList } from "./Inbox";
import { mentionNames } from "./mentionNames";
import { personStatus } from "./people";
import { focusGlobalSearch } from "./searchFocus";
import { RowName, SidebarRow, JoinButton } from "./SidebarRow";
import { SidebarLabel } from "./SidebarSpaces";
import type { RavenShellData, RavenView } from "./state";
import { useOpenPerson, useOpenSaved } from "./useChat";
import type { RoomJoin } from "./useRoomJoin";
import type { SidebarPeopleState } from "./useSidebarPeople";

type PersonRow = Extract<FriendsAndGroupsRow, { kind: "person" }>;

/**
 * The People tab, which goes by person: who wrote to you, who is in a room and which, who is
 * around and who is away. No list of rooms is here; that is the other tab.
 */
export function SidebarPeople({
  people,
  chat,
  state,
  data,
  view,
  join,
  onNavigate,
}: {
  people: SidebarPeopleState;
  /** Text chat, or null when the server has none: a friend's row then opens their profile. */
  chat: ChatStore | null;
  state: ChatState | null;
  data: RavenShellData;
  view: RavenView;
  join: RoomJoin;
  onNavigate: (view: RavenView) => void;
}) {
  const { sections, raven, activePersonId, activeConversationId, hold } = people;
  const { open: openPerson, openingId } = useOpenPerson(chat, onNavigate);
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const friends = useMemo(() => data.friends.map((friend) => ({ id: friend.userId, name: friend.displayName || friend.username })), [data.friends]);
  const mentions = useMemo(() => mentionNames(data, state), [data, state]);
  const me = data.user?.id ?? "";

  const openRow = (row: PersonRow) => (row.former && row.conversation ? onNavigate({ kind: "chat", id: row.conversation.id }) : openPerson(row.person.id));

  const personRow = (row: PersonRow, extra: { preview?: string; room?: PersonRoom; away?: boolean } = {}) => {
    const { person, conversation, former } = row;
    const { preview, room, away } = extra;
    const unread = conversation?.unreadCount ?? 0;
    // "Around" needs no words, and neither does anyone listed as away.
    const words = former || away ? "" : personStatus(person, data) || statusCaption(person.status);
    const nest = room ? data.getNest(room.id) : undefined;
    const offer = nest ? join.offer(nest) : null;
    return (
      <SidebarRow
        key={person.id}
        tall
        disabled={openingId === person.id}
        label={[person.name, unread ? `${unread} new` : null, room ? `in ${room.name}` : null].filter(Boolean).join(", ")}
        title={person.name}
        active={person.id === activePersonId}
        onOpen={() => {
          if (preview !== undefined && conversation) hold(conversation.id);
          openRow(row);
        }}
        leading={<PersonAvatar id={person.id} name={person.name} presence={former ? undefined : person.presence} surface="canvas" className={cn("h-7 w-7", away && "opacity-60")} />}
        end={
          <>
            <MutedIndicator conversation={conversation} />
            <MentionDot count={conversation?.mentionCount} />
            {room && !unread && preview === undefined ? <JoinButton name={room.name} offer={offer} onJoin={() => join.join(room.id)} /> : null}
            {unread ? <UnreadCount count={unread} /> : null}
          </>
        }
      >
        <RowName strong={unread > 0}>{person.name}</RowName>
        {preview !== undefined ? (
          <SubLine>{preview}</SubLine>
        ) : room ? (
          <SubLine className="text-live">{room.name}</SubLine>
        ) : words ? (
          <SubLine>{words}</SubLine>
        ) : null}
      </SidebarRow>
    );
  };

  const groupRow = (conversation: ChatConversation, preview?: string) => {
    const members = conversation.memberCount === 1 ? "1 person" : `${conversation.memberCount} people`;
    return (
      <SidebarRow
        key={conversation.id}
        tall
        label={[conversation.name, "group", conversation.unreadCount ? `${conversation.unreadCount} new` : null].filter(Boolean).join(", ")}
        title={conversation.name}
        active={conversation.id === activeConversationId}
        onOpen={() => {
          if (preview !== undefined) hold(conversation.id);
          onNavigate({ kind: "chat", id: conversation.id });
        }}
        leading={<ConversationAvatar conversation={conversation} className="h-7 w-7 rounded-chip text-[10px]" />}
        end={
          <>
            <MutedIndicator conversation={conversation} />
            <MentionDot count={conversation.mentionCount} />
            <UnreadCount count={conversation.unreadCount} />
          </>
        }
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <RowName strong={conversation.unreadCount > 0} className="min-w-0">{conversation.name}</RowName>
          <GroupIndicator />
        </span>
        <SubLine>{preview ?? members}</SubLine>
      </SidebarRow>
    );
  };

  const newRow = (row: NewRow) => {
    const preview = row.conversation ? previewLine(row.conversation, me, mentions) : "";
    if (row.kind === "person") return personRow(row, { preview });
    if (row.kind === "group") return groupRow(row.conversation, preview);
    return (
      <RavenRow key="raven" conversation={row.conversation} preview={preview} active={row.conversation.id === activeConversationId} onOpen={() => { hold(row.conversation.id); onNavigate({ kind: "chat", id: row.conversation.id }); }} />
    );
  };

  const ravenIsNew = sections.fresh.some((row) => row.kind === "raven");
  const nobody = !sections.fresh.length && !sections.inRoom.length && !sections.around.length && !sections.groups.length && !sections.away.length;

  return (
    <>
      {data.pending.length > 0 ? (
        <section aria-label="Reaching you">
          <SidebarLabel>Reaching you</SidebarLabel>
          <PendingList data={data} onNavigate={onNavigate} surface="canvas" compact />
        </section>
      ) : null}
      {sections.fresh.length ? (
        <section aria-label="New">
          <SidebarLabel>New</SidebarLabel>
          {sections.fresh.map(newRow)}
        </section>
      ) : null}
      {sections.inRoom.length ? (
        <section aria-label={`In a ${data.labels.nestSingular.toLowerCase()}`}>
          <SidebarLabel>{`In a ${data.labels.nestSingular.toLowerCase()}`}</SidebarLabel>
          {sections.inRoom.map(({ row, room }) => personRow(row, { room }))}
        </section>
      ) : null}
      {sections.around.length ? (
        <section aria-label="Around">
          <SidebarLabel>Around</SidebarLabel>
          {sections.around.map((row) => personRow(row))}
        </section>
      ) : null}
      {sections.groups.length ? (
        <section aria-label="Groups">
          <SidebarLabel>Groups</SidebarLabel>
          {sections.groups.map((row) => groupRow(row.conversation))}
        </section>
      ) : null}
      {/* Yours and Raven's, not somebody waiting, so they come after the people who are here. */}
      {(chat && data.user) || (raven && !ravenIsNew) ? (
        <div className="mt-3">
          {chat && data.user ? <SavedRow chat={chat} data={data} view={view} onNavigate={onNavigate} /> : null}
          {raven && !ravenIsNew ? <RavenRow conversation={raven} active={raven.id === activeConversationId} onOpen={() => onNavigate({ kind: "chat", id: raven.id })} /> : null}
        </div>
      ) : null}
      {sections.away.length ? (
        <section aria-label="Away">
          <SidebarLabel>Away</SidebarLabel>
          {sections.away.map((row) => personRow(row, { away: true }))}
        </section>
      ) : null}

      {nobody ? <p className="px-2.5 py-2 text-small text-muted-foreground">Add a friend and they are listed here.</p> : null}
      <div className="mt-1.5">
        <QuietRow icon={<UserPlus className="h-4 w-4" />} onClick={() => focusGlobalSearch()}>Add a friend…</QuietRow>
        {chat && capabilitiesOf(data.user).createGroups ? <QuietRow icon={<Users className="h-4 w-4" />} onClick={() => setNewGroupOpen(true)}>New group…</QuietRow> : null}
      </div>

      {chat ? (
        <NewGroupDialog
          open={newGroupOpen}
          onOpenChange={setNewGroupOpen}
          friends={friends}
          onCreate={async (name, memberIds) => {
            const conversation = await chat.createGroup(name, memberIds);
            setNewGroupOpen(false);
            onNavigate({ kind: "chat", id: conversation.id });
          }}
        />
      ) : null}
    </>
  );
}

/** A row's second line: their words or the last message, in its own direction. */
function SubLine({ children, className }: { children: string; className?: string }) {
  return (
    <bdi dir="auto" className={cn("block truncate text-left text-caption text-subtle", className)}>
      {children}
    </bdi>
  );
}

function QuietRow({ icon, onClick, children }: { icon: React.ReactNode; onClick: () => void; children: string }) {
  return (
    <button type="button" onClick={onClick} className="flex h-9 w-full items-center gap-2.5 rounded-control px-2.5 text-left text-body text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground">
      {/* As wide as a face, so the words start where the names do. */}
      <span className="flex w-7 shrink-0 justify-center">{icon}</span>
      {children}
    </button>
  );
}

/** Saved messages: your own face and a bookmark. It never shows a count. */
function SavedRow({ chat, data, view, onNavigate }: { chat: ChatStore; data: RavenShellData; view: RavenView; onNavigate: (view: RavenView) => void }) {
  const { open, opening, savedId } = useOpenSaved(chat, onNavigate);
  return (
    <SidebarRow
      tall
      disabled={opening}
      label="Saved messages"
      active={view.kind === "chat" && view.id === savedId}
      onOpen={open}
      leading={<SavedAvatar userId={data.user!.id} name={data.preferences.displayName || data.user!.username} className="h-7 w-7 text-[10px]" />}
    >
      <RowName>Saved messages</RowName>
    </SidebarRow>
  );
}

function RavenRow({ conversation, preview, active, onOpen }: { conversation: ChatConversation; preview?: string; active: boolean; onOpen: () => void }) {
  return (
    <SidebarRow
      tall
      label={[conversation.name, conversation.unreadCount ? `${conversation.unreadCount} new` : null].filter(Boolean).join(", ")}
      active={active}
      onOpen={onOpen}
      leading={<ConversationAvatar conversation={conversation} className="h-7 w-7" />}
      end={<UnreadCount count={conversation.unreadCount} />}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <RowName strong={conversation.unreadCount > 0} className="min-w-0">{conversation.name}</RowName>
        <SystemBadge />
      </span>
      {preview ? <SubLine>{preview}</SubLine> : null}
    </SidebarRow>
  );
}
