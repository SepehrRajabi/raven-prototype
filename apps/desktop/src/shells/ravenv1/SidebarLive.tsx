import { useState } from "react";
import { ArrowRight, LogIn } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { api, type LauncherNest, type Nest } from "@/lib/api";
import { speakingGlowStyle } from "@/lib/speakingActivity";
import { cn } from "@/lib/utils";
import { NestGlyph } from "./atoms";
import { seatsFor } from "./liveCards";
import { roomCount } from "./sidebarRooms";
import { voiceRowMenu } from "./roomRowMenu";
import { OFF_ROW, type RowMenuItem } from "./rowChrome";
import { JoinButton, RowMenu, RowName, SidebarRow } from "./SidebarRow";
import type { RavenShellData, RavenView } from "./state";
import type { RavenMediaAdapterState } from "./useRavenMediaAdapter";
import type { RoomJoin } from "./useRoomJoin";
import { nestView, treeNameFor } from "./views/shared";

/** How many faces a row shows before the last one becomes "+N". */
const FACES = 3;

/**
 * A room with people in it, at the top of Spaces: its name, its space, and who is inside.
 * Where the room sends no names there is a count. The row only looks; Join is its button.
 */
export function LiveRoomRow({
  nest,
  data,
  media,
  view,
  join,
  onNavigate,
}: {
  nest: Nest | LauncherNest;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  view: RavenView;
  join: RoomJoin;
  onNavigate: (view: RavenView) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const here = media.activeNestId === nest.id;
  const offer = join.offer(nest);
  const space = nest.treeId ? treeNameFor(data, nest.treeId) : data.labels.temporaryNest;
  const participants = "currentParticipants" in nest ? nest.currentParticipants : data.getActiveSession(nest.id)?.participants ?? [];
  const count = roomCount(nest, data);
  const extra = voiceRowMenu(nest, data);
  const items: RowMenuItem[] = [
    ...(offer === "join" ? [{ label: "Join", icon: <LogIn className="text-muted-foreground" />, onSelect: () => join.join(nest.id) }] : []),
    { label: "Open", icon: <ArrowRight className="text-muted-foreground" />, onSelect: () => onNavigate(nestView(nest)) },
    ...(nest.treeId ? [{ label: `Open ${space}`, icon: <ArrowRight className="text-muted-foreground" />, onSelect: () => onNavigate({ kind: "tree", id: nest.treeId! }) }] : []),
    ...extra.items,
  ];

  return (
    <SidebarRow
      tall
      label={`${nest.name}, ${here ? "you’re here, " : ""}${count} inside`}
      title={nest.name}
      active={(view.kind === "nest" || view.kind === "waiting") && view.id === nest.id}
      onOpen={() => onNavigate(nestView(nest))}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
      leading={<NestGlyph kind="voice" className="text-live" />}
      end={
        <>
          <RowMenu name={nest.name} items={items} note={extra.note} open={menuOpen} onOpenChange={setMenuOpen} />
          <JoinButton name={nest.name} offer={offer} shown={menuOpen} onJoin={() => join.join(nest.id)} />
          {here ? <span className="text-caption text-live">Here</span> : null}
          <RoomFaces
            participants={participants}
            count={count}
            data={data}
            activity={here ? media.speakingActivity : undefined}
            // Join takes this place on the row, and keeps it while the row's menu is open;
            // a room you are in has no Join to take it.
            className={offer === "join" ? (menuOpen ? "hidden" : OFF_ROW) : undefined}
          />
        </>
      }
    >
      <RowName strong>{nest.name}</RowName>
      <bdi dir="auto" className="block truncate text-left text-caption text-subtle">
        {space}
      </bdi>
    </SidebarRow>
  );
}

/** Who is inside, as overlapping faces; a bare count where the room does not send names. */
function RoomFaces({
  participants,
  count,
  data,
  activity,
  className,
}: {
  participants: readonly { userId: string; username: string; displayName: string; joinedAt: string }[];
  count: number;
  data: RavenShellData;
  /** Who is speaking. Only your own room has it. */
  activity?: RavenMediaAdapterState["speakingActivity"];
  className?: string;
}) {
  if (!participants.length) {
    return count ? <span className={cn("text-caption tabular-nums text-subtle", className)}>{count}</span> : null;
  }
  const seats = seatsFor({
    people: participants.map((participant) => ({ id: participant.userId, name: participant.displayName || participant.username, joinedAt: participant.joinedAt })),
    friendIds: new Set(data.friends.map((friend) => friend.userId)),
    contextIds: new Set(data.people.filter((person) => person.relationship === "context").map((person) => person.id)),
    max: FACES,
    activity,
  });
  const face = "relative flex h-[22px] w-[22px] items-center justify-center rounded-full outline outline-2 outline-background";
  return (
    <span aria-hidden title={participants.map((participant) => participant.displayName || participant.username).join("\n")} className={cn("flex items-center", className)}>
      {seats.map((seat, index) => (
        <span
          key={seat.kind === "person" ? seat.id : "more"}
          className={cn(index > 0 && (seat.kind === "person" ? "-ml-1" : "ml-0.5"), "flex rounded-full")}
          style={{ zIndex: FACES - index, ...(seat.speaking ? speakingGlowStyle(seat.intensity, "avatar") : undefined) }}
        >
          {seat.kind === "person" ? (
            <Avatar name={seat.name} person={seat.id} src={api.userAvatarUrl(seat.id)} className={cn(face, "text-[10px]", seat.speaking && "raven-speaking-ring")} />
          ) : (
            <span className={cn(face, "bg-accent text-caption font-semibold tabular-nums text-muted-foreground", seat.speaking && "raven-speaking-ring")}>+{seat.count}</span>
          )}
        </span>
      ))}
    </span>
  );
}
