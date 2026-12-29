import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PanelLeftClose, Search } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Tooltip } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import type { ChatStore } from "@/lib/chat/store";
import { cn } from "@/lib/utils";
import { focusGlobalSearch } from "./searchFocus";
import { peopleWaiting, readLens, roomsWithNew, storeLens, type SidebarLens } from "./sidebarLens";
import { SidebarPeople } from "./SidebarPeople";
import { SidebarRail } from "./SidebarRail";
import { SidebarSpaces } from "./SidebarSpaces";
import { SidebarTabs } from "./SidebarTabs";
import { SIDEBAR_RAIL_WIDTH } from "./sidebarWidth";
import type { RavenShellData, RavenView } from "./state";
import { useChatState } from "./useChat";
import type { RavenMediaAdapterState } from "./useRavenMediaAdapter";
import type { NestEntryController } from "./useNestEntry";
import { useRoomJoin } from "./useRoomJoin";
import { useSidebarPeople } from "./useSidebarPeople";
import { NameDialog } from "./views/dialogs";

/** ⌘ on macOS, Ctrl elsewhere. */
const SHORTCUT = typeof navigator !== "undefined" && /Macintosh|Mac OS X/i.test(navigator.userAgent) ? "⌘ K" : "Ctrl K";

/**
 * The live social map. At the top, the way to anywhere (Go to) and two tabs that never move:
 * Spaces goes by place and People by person, and everything below belongs to the open one.
 */
export function Sidebar({
  view,
  data,
  media,
  entry,
  chat,
  collapsed,
  folding,
  width,
  onToggle,
  onNavigate,
}: {
  view: RavenView;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  /** Text chat, or null when the server has none. */
  chat: ChatStore | null;
  collapsed: boolean;
  /** On its way to or from the rail: both are drawn, each at its own width, and one fades into the other. */
  folding: boolean;
  /** How wide it is when it isn't a rail. */
  width: number;
  onToggle: () => void;
  onNavigate: (view: RavenView) => void;
}) {
  const state = useChatState(chat);
  const join = useRoomJoin({ data, media, entry, chat, view, onNavigate });
  const people = useSidebarPeople(chat, state, data, view);
  const [createTreeOpen, setCreateTreeOpen] = useState(false);
  const panelId = useId();

  // The tab is remembered per device and changes only when the person changes it.
  const [lens, setLensState] = useState<SidebarLens>(readLens);
  const setLens = (next: SidebarLens) => {
    storeLens(next);
    setLensState(next);
  };

  const conversations = useMemo(() => (state ? Object.values(state.conversations).map((conversation) => conversation.summary) : []), [state]);
  const waiting = useMemo(() => peopleWaiting(data.pending, conversations), [data.pending, conversations]);
  const newRooms = roomsWithNew(conversations, new Set(data.trees.map((tree) => tree.id)));
  const unreadSpaces = new Set(conversations.filter((conversation) => conversation.kind === "nest" && conversation.unreadCount > 0).map((conversation) => conversation.treeId ?? ""));

  // Switching tabs, the new list comes in from its own side and starts at the top.
  const list = useRef<HTMLDivElement>(null);
  const shownLens = useRef(lens);
  useLayoutEffect(() => {
    if (shownLens.current === lens) return;
    shownLens.current = lens;
    const scroller = list.current;
    if (!scroller) return;
    scroller.scrollTop = 0;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    scroller.firstElementChild?.animate(
      [{ opacity: 0, transform: `translateX(${lens === "people" ? 8 : -8}px)` }, { opacity: 1, transform: "none" }],
      { duration: 200, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  }, [lens]);
  // The rail draws its own list; coming back from it is not a tab switch.
  useEffect(() => {
    shownLens.current = lens;
  }, [collapsed, lens]);

  const serverName = data.serverProperties.name || "Raven";
  const home = (inRail: boolean) => (
    <Tooltip label={`Home, ${serverName}`} side={inRail ? "right" : "bottom"}>
      <button
        type="button"
        onClick={() => onNavigate({ kind: "home" })}
        aria-current={view.kind === "home" ? "page" : undefined}
        aria-label={`Home, ${serverName}`}
        className={cn("flex shrink-0 items-center justify-center rounded-control transition-colors", inRail ? "h-10 w-10" : "h-9 w-9", view.kind === "home" ? "bg-secondary" : "hover:bg-secondary/60")}
      >
        <Avatar name={serverName} src={data.serverProperties.avatar ? api.assetUrl(data.serverProperties.avatar) : undefined} className="h-6 w-6 rounded-chip bg-foreground text-background" />
      </button>
    </Tooltip>
  );

  return (
    <div className={cn("grid min-h-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]", folding && "overflow-hidden")}>
      {collapsed || folding ? (
        <div inert={!collapsed} className="raven-sidebar-face flex flex-col [grid-area:1/1]" style={folding ? { width: SIDEBAR_RAIL_WIDTH } : undefined}>
          <SidebarRail
            data={data}
            media={media}
            chat={chat}
            view={view}
            people={people}
            lens={lens}
            waiting={waiting}
            newRooms={newRooms}
            unreadSpaces={unreadSpaces}
            home={home(true)}
            onLens={setLens}
            onExpand={onToggle}
            onNavigate={onNavigate}
          />
        </div>
      ) : null}
      {!collapsed || folding ? (
        <div inert={collapsed} className="raven-sidebar-face flex flex-col [grid-area:1/1]" style={folding ? { width } : undefined}>
          <nav aria-label="Raven" className="flex min-h-0 flex-1 flex-col">
            <div className="flex shrink-0 items-center gap-1 px-2 pb-2 pt-1">
              {home(false)}
              <button
                type="button"
                onClick={() => focusGlobalSearch()}
                aria-label="Go to"
                aria-keyshortcuts="Control+K Meta+K"
                className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-card bg-card px-2.5 text-body text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
              >
                <Search aria-hidden className="h-4 w-4 shrink-0" />
                <span className="truncate">Go to</span>
                <kbd aria-hidden className="ml-auto shrink-0 font-sans text-caption text-subtle">{SHORTCUT}</kbd>
              </button>
              <Tooltip label="Collapse sidebar" side="bottom">
                <button type="button" onClick={onToggle} aria-label="Collapse sidebar" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-control text-subtle transition-colors hover:bg-secondary hover:text-foreground">
                  <PanelLeftClose className="h-4 w-4" />
                </button>
              </Tooltip>
            </div>

            <div className="shrink-0 px-2 pb-1">
              <SidebarTabs labels={data.labels} lens={lens} waiting={waiting} newRooms={newRooms} panelId={panelId} onChange={setLens} />
            </div>

            {/* The scrollbar's own 8px is the right gutter, always kept, so rows end where the tabs do. */}
            <div ref={list} id={panelId} role="tabpanel" aria-label={lens === "places" ? data.labels.treePlural : "People"} className="raven-side-scroll min-h-0 flex-1 overflow-y-scroll overflow-x-hidden pb-3 pl-2">
              <div>
                {lens === "places" ? (
                  <SidebarSpaces data={data} media={media} chat={chat} state={state} view={view} join={join} onNavigate={onNavigate} onNewSpace={() => setCreateTreeOpen(true)} />
                ) : (
                  <SidebarPeople people={people} chat={chat} state={state} data={data} view={view} join={join} onNavigate={onNavigate} />
                )}
              </div>
            </div>
          </nav>
        </div>
      ) : null}
      <NameDialog
        open={createTreeOpen}
        onOpenChange={setCreateTreeOpen}
        title={`New ${data.labels.treeSingular.toLowerCase()}`}
        description={`A ${data.labels.treeSingular.toLowerCase()} is a private home for a group. You choose who joins.`}
        label="Name"
        placeholder="Weekend crew"
        submitLabel={`Create ${data.labels.treeSingular.toLowerCase()}`}
        onSubmit={async (name) => {
          const tree = await data.createTree(name);
          setCreateTreeOpen(false);
          onNavigate({ kind: "tree", id: tree.id });
        }}
      />
    </div>
  );
}
