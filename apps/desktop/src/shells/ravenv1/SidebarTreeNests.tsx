import { useEffect, useState } from "react";
import { ArrowRight, ChevronRight, LogIn } from "lucide-react";
import { MentionDot, MutedIndicator, UnreadCount } from "@/components/chat/ConversationRow";
import type { LauncherNest, Nest, Tree } from "@/lib/api";
import type { ChatStore } from "@/lib/chat/store";
import type { ChatState } from "@/lib/chat/types";
import { roomEventCaptions } from "@/lib/events";
import { treeCan } from "@/lib/permissions";
import { cn } from "@/lib/utils";
import { NestGlyph } from "./atoms";
import { roomCount, spaceRooms, type SpaceRoom } from "./sidebarRooms";
import { settingsItem, voiceRowMenu } from "./roomRowMenu";
import type { RowMenuItem } from "./rowChrome";
import { JoinButton, RowMenu, RowName, SidebarRow } from "./SidebarRow";
import type { RavenShellData, RavenView } from "./state";
import { useNow } from "./useNow";
import type { RoomJoin } from "./useRoomJoin";
import { nestView } from "./views/shared";

/**
 * One space: its own row, then its rooms in the order the owner gave them. A room with
 * nothing going on is quiet, and the quiet ones fold into a count on the space's row.
 */
export function SpaceSection({
  tree,
  data,
  chat,
  state,
  view,
  hereId,
  open,
  onToggle,
  join,
  onNavigate,
}: {
  tree: Tree;
  data: RavenShellData;
  /** Text chat, or null when the server has none: only voice rooms are listed then. */
  chat: ChatStore | null;
  state: ChatState | null;
  view: RavenView;
  /** The room you are in now. */
  hereId: string | null;
  /** Whether the quiet rooms are shown. */
  open: boolean;
  onToggle: () => void;
  join: RoomJoin;
  onNavigate: (view: RavenView) => void;
}) {
  // The clock ticks here, so only the spaces re-render with it, not the whole sidebar.
  const captions = roomEventCaptions(data.treeDetails[tree.id]?.events, useNow());
  const hasLayout = Boolean(state?.layouts[tree.id]);
  // The order lives with the space's layout, fetched the first time it is needed.
  useEffect(() => {
    if (chat && !hasLayout) void chat.loadLayout(tree.id).catch(() => undefined);
  }, [chat, tree.id, hasLayout]);
  // Rooms unfolded just now come in softly; those already there on arrival do not move.
  const [unfolded, setUnfolded] = useState(false);

  const openId = view.kind === "chat" || view.kind === "nest" || view.kind === "waiting" ? view.id : "";
  const hasSignal = (room: SpaceRoom) =>
    room.id === openId ||
    Boolean(captions?.get(room.id)) ||
    (room.kind === "voice" ? room.id === hereId || roomCount(room.nest, data) > 0 : room.conversation.unreadCount > 0 || (room.conversation.mentionCount ?? 0) > 0);
  const rooms = spaceRooms(data, state, tree.id);
  const quiet = rooms.filter((room) => !hasSignal(room)).length;
  const shown = open ? rooms : rooms.filter(hasSignal);
  const mayChange = treeCan(data.treeDetails[tree.id], "rooms.manage");
  const onSpace = (view.kind === "tree" || view.kind === "tree-settings") && view.id === tree.id;

  return (
    <div>
      <SidebarRow
        label={tree.name}
        title={tree.name}
        active={onSpace}
        onOpen={() => onNavigate({ kind: "tree", id: tree.id })}
        className="mt-1.5 h-[38px]"
        end={
          quiet || open ? (
            <button
              type="button"
              aria-expanded={open}
              aria-label={`${quiet} quiet ${(quiet === 1 ? data.labels.nestSingular : data.labels.nestPlural).toLowerCase()} in ${tree.name}`}
              title={`${open ? "Hide" : "Show"} the quiet ${data.labels.nestPlural.toLowerCase()}`}
              onClick={() => {
                setUnfolded(!open);
                onToggle();
              }}
              className="-mr-[5px] flex h-[26px] items-center gap-[3px] rounded-full pl-2 pr-[5px] text-caption text-subtle transition-colors hover:bg-accent hover:text-foreground"
            >
              {quiet ? <span className="tabular-nums">{quiet} quiet</span> : null}
              <ChevronRight className={cn("h-3.5 w-3.5 transition-transform duration-200", open && "rotate-90")} aria-hidden />
            </button>
          ) : null
        }
      >
        <RowName strong>{tree.name}</RowName>
      </SidebarRow>
      {shown.map((room) => {
        const enter = unfolded && open && !hasSignal(room) ? "animate-fade-in" : undefined;
        const caption = captions?.get(room.id);
        return room.kind === "voice" ? (
          <VoiceRoomRow
            key={`voice:${room.id}`}
            nest={room.nest}
            data={data}
            here={hereId === room.id}
            active={room.id === openId}
            caption={caption}
            join={join}
            className={enter}
            onNavigate={onNavigate}
          />
        ) : (
          <TextRoomRow
            key={`text:${room.id}`}
            room={room}
            data={data}
            mayChange={mayChange}
            active={room.id === openId}
            caption={caption}
            className={enter}
            onOpen={() => onNavigate({ kind: "chat", id: room.id })}
          />
        );
      })}
    </div>
  );
}

/** A text room under its space. Those who may change it have its settings on the row. */
function TextRoomRow({
  room,
  data,
  mayChange,
  active,
  caption,
  className,
  onOpen,
}: {
  room: Extract<SpaceRoom, { kind: "text" }>;
  data: RavenShellData;
  mayChange: boolean;
  active: boolean;
  caption?: string;
  className?: string;
  onOpen: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const items: RowMenuItem[] = mayChange ? [{ label: "Open", icon: <ArrowRight className="text-muted-foreground" />, onSelect: onOpen }, settingsItem(data, "text", room.id)] : [];
  return (
    <SidebarRow
      nested
      tall={Boolean(caption)}
      label={[room.name, room.conversation.unreadCount > 0 ? `${room.conversation.unreadCount} new` : null, caption].filter(Boolean).join(", ")}
      title={room.name}
      active={active}
      onOpen={onOpen}
      onContextMenu={
        mayChange
          ? (event) => {
              event.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
      className={className}
      leading={<NestGlyph kind="text" />}
      end={
        <>
          {mayChange ? <RowMenu name={room.name} items={items} open={menuOpen} onOpenChange={setMenuOpen} /> : null}
          <MutedIndicator conversation={room.conversation} />
          <MentionDot count={room.conversation.mentionCount} />
          <UnreadCount count={room.conversation.unreadCount} />
        </>
      }
    >
      <RowName strong={room.conversation.unreadCount > 0}>{room.name}</RowName>
      {caption ? <bdi dir="auto" className="block truncate text-left text-caption text-subtle">{caption}</bdi> : null}
    </SidebarRow>
  );
}

/** A voice room under its space. The row opens its page; Join is its button. */
export function VoiceRoomRow({
  nest,
  data,
  here,
  active,
  caption,
  nested = true,
  join,
  className,
  onNavigate,
}: {
  nest: Nest | LauncherNest;
  data: RavenShellData;
  here: boolean;
  active: boolean;
  caption?: string;
  nested?: boolean;
  join: RoomJoin;
  className?: string;
  onNavigate: (view: RavenView) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const count = roomCount(nest, data);
  const offer = join.offer(nest);
  const extra = voiceRowMenu(nest, data);
  const items: RowMenuItem[] = [
    ...(offer === "join" ? [{ label: "Join", icon: <LogIn className="text-muted-foreground" />, onSelect: () => join.join(nest.id) }] : []),
    { label: "Open", icon: <ArrowRight className="text-muted-foreground" />, onSelect: () => onNavigate(nestView(nest)) },
    ...extra.items,
  ];
  return (
    <SidebarRow
      nested={nested}
      tall={Boolean(caption)}
      label={[nest.name, here ? "you’re here" : count ? `${count} inside` : null, caption].filter(Boolean).join(", ")}
      title={nest.name}
      active={active}
      onOpen={() => onNavigate(nestView(nest))}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
      className={className}
      leading={<NestGlyph kind="voice" className={count ? "text-live" : undefined} />}
      end={
        <>
          <RowMenu name={nest.name} items={items} note={extra.note} open={menuOpen} onOpenChange={setMenuOpen} />
          <JoinButton name={nest.name} offer={offer} shown={menuOpen} onJoin={() => join.join(nest.id)} />
          {here ? <span className="text-caption text-live">Here</span> : null}
        </>
      }
    >
      <RowName strong={count > 0}>{nest.name}</RowName>
      {caption ? <bdi dir="auto" className="block truncate text-left text-caption text-subtle">{caption}</bdi> : null}
    </SidebarRow>
  );
}
