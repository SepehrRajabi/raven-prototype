import { useRef } from "react";
import { toast } from "@/components/ui/toast";
import { ApiError, type LauncherNest, type Nest } from "@/lib/api";
import type { ChatStore } from "@/lib/chat/store";
import { treeCan } from "@/lib/permissions";
import { accessOfRoom } from "@/lib/roomAccessView";
import { listenOnlyIn, ownVoiceAccess } from "./ownAccess";
import { roomCount } from "./sidebarRooms";
import type { RavenShellData, RavenView } from "./state";
import { joinOpensPage, mustKnock } from "./threshold";
import type { RavenMediaAdapterState } from "./useRavenMediaAdapter";
import type { NestEntryController } from "./useNestEntry";
import { nestPeople, nestView } from "./views/shared";

export interface RoomJoin {
  /** What a room's row can offer: a Join button, that it is being entered, or nothing. */
  offer: (nest: Nest | LauncherNest) => "join" | "entering" | null;
  /** One click into a room, or to its page first where something needs seeing (`joinOpensPage`). */
  join: (nestId: string) => void;
}

/** Join from anywhere outside the room's page. Joining always goes through `entry.enter`. */
export function useRoomJoin({
  data,
  media,
  entry,
  chat,
  view,
  onNavigate,
}: {
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  chat: ChatStore | null;
  view: RavenView;
  onNavigate: (view: RavenView) => void;
}): RoomJoin {
  // Read when the entry finishes, which is a countdown later than the click.
  const viewRef = useRef(view);
  viewRef.current = view;

  const offer: RoomJoin["offer"] = (nest) => {
    if (nest.status === "ended" || nest.lifecycleState === "closed" || nest.lifecycleState === "expired") return null;
    if (media.activeNestId === nest.id) return null;
    if (entry.enteringNestId === nest.id) return "entering";
    return entry.enteringNestId || media.phase === "joining" || media.phase === "leaving" ? null : "join";
  };

  const join = (nestId: string) => {
    const nest = data.getNest(nestId);
    if (!nest || offer(nest) !== "join") return;
    const layout = nest.treeId ? chat?.getState().layouts[nest.treeId] : undefined;
    const selfInside = nestPeople(nest, data).some((person) => person.id === data.user?.id);
    const door = {
      door: nest.door,
      peopleInside: roomCount(nest, data) - (selfInside ? 1 : 0),
      canManage: treeCan(nest.treeId ? data.getTreeDetails(nest.treeId) : undefined, "rooms.manage"),
      selfInside,
    };
    const opensPage = joinOpensPage({
      ...door,
      listenOnly: listenOnlyIn(data, nestId) ?? accessOfRoom(layout, "voice", nestId, ownVoiceAccess(data, nestId))?.level === "view",
      cameraSupported: media.cameraSupported,
      cameraChosen: media.localCameraEnabled,
      joinWithCameraOff: data.preferences.joinWithCameraOff,
      screenChosen: media.screenSharing,
      joinWithoutScreenSharing: data.preferences.joinWithoutScreenSharing,
      sounds: media.sharedAudio,
      moving: Boolean(media.activeNestId && media.activeNestId !== nestId),
    });
    const current = viewRef.current;
    // On the room's own page you have seen what you would reveal; only a knock keeps you there.
    const onItsPage = (current.kind === "nest" || current.kind === "waiting") && current.id === nestId;
    if (opensPage && (!onItsPage || mustKnock(door))) {
      onNavigate(nestView(nest));
      return;
    }
    void entry
      .enter(nestId, { muted: nest.door === "quiet" })
      .then((result) => {
        const now = viewRef.current;
        // A space's page gives way to the room; anything else you are reading stays.
        if (result === "waiting") onNavigate(nestView(nest));
        else if (result === "joined" && now.kind === "tree" && now.id === nest.treeId) onNavigate({ kind: "nest", id: nestId });
      })
      .catch((failure: unknown) => {
        if (failure instanceof ApiError && failure.reasonCode === "knock_required") {
          onNavigate(nestView(nest));
          return;
        }
        // The server's own words match the shell's toast for the same failure, so it is said once.
        if (failure instanceof ApiError) toast({ title: failure.message, tone: "error" });
        else toast({ title: `Couldn’t join ${nest.name}.`, description: failure instanceof Error ? failure.message : undefined, tone: "error" });
      });
  };

  return { offer, join };
}
