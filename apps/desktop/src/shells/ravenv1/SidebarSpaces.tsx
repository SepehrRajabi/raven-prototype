import { useCallback, useState } from "react";
import { Plus } from "lucide-react";
import type { ChatStore } from "@/lib/chat/store";
import type { ChatState } from "@/lib/chat/types";
import { capabilitiesOf } from "@/lib/permissions";
import { orderLiveNests } from "./liveCards";
import { roomCount } from "./sidebarRooms";
import { LiveRoomRow } from "./SidebarLive";
import { SpaceSection, VoiceRoomRow } from "./SidebarTreeNests";
import type { RavenShellData, RavenView } from "./state";
import type { RavenMediaAdapterState } from "./useRavenMediaAdapter";
import type { RoomJoin } from "./useRoomJoin";

/** Which spaces have their quiet rooms unfolded, on this device. Folded is the default. */
const OPEN_SPACES_KEY = "raven.sidebar.openSpaces";

/**
 * The Spaces tab, which goes by place: rooms with people in them, then each space with its
 * rooms. No people are listed here; they are the other tab.
 */
export function SidebarSpaces({
  data,
  media,
  chat,
  state,
  view,
  join,
  onNavigate,
  onNewSpace,
}: {
  data: RavenShellData;
  media: RavenMediaAdapterState;
  chat: ChatStore | null;
  state: ChatState | null;
  view: RavenView;
  join: RoomJoin;
  onNavigate: (view: RavenView) => void;
  onNewSpace: () => void;
}) {
  const [openSpaces, setOpenSpaces] = useState<Set<string>>(readOpenSpaces);
  const toggle = useCallback((treeId: string) => {
    setOpenSpaces((current) => {
      const next = new Set(current);
      if (next.has(treeId)) next.delete(treeId);
      else next.add(treeId);
      try {
        localStorage.setItem(OPEN_SPACES_KEY, JSON.stringify([...next]));
      } catch {
        // Not remembered this time; the rooms still unfold.
      }
      return next;
    });
  }, []);

  const rooms = orderLiveNests({
    active: data.activeNests,
    temporary: data.temporaryNests,
    hereId: media.activeNestId,
    friendIds: new Set(data.friends.map((friend) => friend.userId)),
  });
  const live = rooms.filter((nest) => roomCount(nest, data) > 0);
  // A temporary room belongs to no space, so an empty one is listed here or nowhere.
  const emptyTemporary = data.temporaryNests.filter((nest) => roomCount(nest, data) === 0);
  const treeSingular = data.labels.treeSingular.toLowerCase();

  return (
    <>
      {live.length ? (
        <section aria-label="Live">
          <SidebarLabel>Live</SidebarLabel>
          {live.map((nest) => (
            <LiveRoomRow key={nest.id} nest={nest} data={data} media={media} view={view} join={join} onNavigate={onNavigate} />
          ))}
        </section>
      ) : null}
      {data.trees.map((tree) => (
        <SpaceSection
          key={tree.id}
          tree={tree}
          data={data}
          chat={chat}
          state={state}
          view={view}
          hereId={media.activeNestId}
          open={openSpaces.has(tree.id)}
          onToggle={() => toggle(tree.id)}
          join={join}
          onNavigate={onNavigate}
        />
      ))}
      {emptyTemporary.length ? (
        <section aria-label={data.labels.temporaryNest}>
          <SidebarLabel>{data.labels.temporaryNest}</SidebarLabel>
          {emptyTemporary.map((nest) => (
            <VoiceRoomRow
              key={nest.id}
              nest={nest}
              data={data}
              nested={false}
              here={media.activeNestId === nest.id}
              active={(view.kind === "nest" || view.kind === "waiting") && view.id === nest.id}
              join={join}
              onNavigate={onNavigate}
            />
          ))}
        </section>
      ) : null}
      {data.trees.length === 0 ? (
        <p className="px-2.5 py-2 text-small text-muted-foreground">
          {capabilitiesOf(data.user).createSpaces ? `Create a ${treeSingular} for a group you trust, or find a public one with Go to.` : `Find a public ${treeSingular} with Go to.`}
        </p>
      ) : null}
      {capabilitiesOf(data.user).createSpaces ? (
        <button
          type="button"
          onClick={onNewSpace}
          className="mt-1.5 flex h-9 w-full items-center gap-2.5 rounded-control px-2.5 text-left text-body text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground"
        >
          <Plus className="h-4 w-4 shrink-0" />
          New {treeSingular}
        </button>
      ) : null}
    </>
  );
}

export function SidebarLabel({ children }: { children: string }) {
  return <h2 className="px-2.5 pb-1 pt-3 text-caption font-medium text-subtle">{children}</h2>;
}

function readOpenSpaces() {
  try {
    const parsed = JSON.parse(localStorage.getItem(OPEN_SPACES_KEY) ?? "[]");
    return new Set<string>(Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : []);
  } catch {
    return new Set<string>();
  }
}
