import { useEffect, useMemo, useState, type ReactNode } from "react";
import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ArrowDown, ArrowRight, ArrowUp, GripVertical, MonitorUp, MoreHorizontal, Pencil, Settings, Trash2 } from "lucide-react";
import { RenameDialog } from "@/components/chat/ChatDialogs";
import { MentionDot, UnreadCount } from "@/components/chat/ConversationRow";
import { RoomMeta } from "@/components/RoomLabels";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { LauncherNest, Nest, TreeDetails } from "@/lib/api";
import { failureText } from "@/lib/chat/errors";
import { canMoveCategory, entryKey, existingNestRefs, layoutSections, moveCategory, moveEntry, toEntries, toLayoutRequest, type ArrangeEntry, type LayoutSection, type NestRef } from "@/lib/chat/layout";
import { textNestsOfTree } from "@/lib/chat/reducer";
import type { ChatStore } from "@/lib/chat/store";
import { previewLine } from "@/lib/chat/text";
import type { ChatConversation, TreeCategory } from "@/lib/chat/types";
import { roomEventCaptions } from "@/lib/events";
import { accessOfRoom, labelsOfRoom } from "@/lib/roomAccessView";
import { useShowRoomLabels } from "@/lib/roomLabelPreference";
import { cn } from "@/lib/utils";
import { GroupedList, NestGlyph, SectionLabel } from "../atoms";
import { mentionNames } from "../mentionNames";
import { openRoomSettings, peopleInside, roomParticipants, roomSharesScreen } from "../roomSettings";
import { JoinButton } from "../SidebarRow";
import { roomCount } from "../sidebarRooms";
import { lifecycleLabel, type RavenShellData, type RavenView } from "../state";
import { treeVoiceNests } from "../treeLobby";
import { useChatState } from "../useChat";
import { useNow } from "../useNow";
import type { RavenMediaAdapterState } from "../useRavenMediaAdapter";
import type { RoomJoin } from "../useRoomJoin";
import { RoomFace } from "./RoomFace";
import { RoomMenu } from "./RoomMenu";
import { nestPeople, nestView } from "./shared";

/** Two columns of categories once each can be this wide. */
const TWO_COLUMNS_FROM = 560;

/** Every row ends in a slot this wide for its "…", so counts and buttons share an edge. */
const MENU_SLOT = "flex w-7 shrink-0 justify-end";
/** A row's "…": there on the pointer or the keyboard, and where there is no pointer to hover with. */
const MENU_SHOWN = "opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100";

/** A live voice room's faces and names, laid out under its name. */
interface LiveRoom {
  nest: Nest | LauncherNest;
  count: number;
}

function liveRoom(nest: Nest | LauncherNest, data: RavenShellData): LiveRoom | null {
  const count = roomCount(nest, data);
  return nest.lifecycleState === "active" && count > 0 ? { nest, count } : null;
}

/**
 * Categories side by side in the owner's order: each goes to the shorter column, so both
 * are read left to right and neither runs far past the other. A live room is taller.
 */
export function splitColumns<T>(sections: T[], weight: (section: T) => number): [T[], T[]] {
  const columns: [T[], T[]] = [[], []];
  const heights = [0, 0];
  for (const section of sections) {
    const shorter = heights[0] <= heights[1] ? 0 : 1;
    columns[shorter].push(section);
    heights[shorter] += weight(section);
  }
  return columns;
}

/**
 * A space's rooms, each once, in the categories and the order its owners gave them. A live
 * voice room is lit where it stands and shows who is inside. Owners and moderators can
 * switch to arranging, where rows are dragged (or moved with the keyboard) and categories
 * are moved as a block.
 */
export function TreeNestsSection({
  details,
  data,
  media,
  chat,
  canManage,
  rooms,
  width,
  arranging,
  onArrangingChange,
  onNavigate,
}: {
  details: TreeDetails;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  /** Null when the server has no text chat: there are only voice rooms, and no categories. */
  chat: ChatStore | null;
  canManage: boolean;
  rooms: RoomJoin;
  /** How wide the list is drawn, which decides its columns. */
  width: number;
  arranging: boolean;
  onArrangingChange: (arranging: boolean) => void;
  onNavigate: (view: RavenView) => void;
}) {
  const treeId = details.tree.id;
  const state = useChatState(chat);
  const layout = state?.layouts[treeId];
  const nestPlural = data.labels.nestPlural;
  const [renaming, setRenaming] = useState<TreeCategory | null>(null);
  const [deleting, setDeleting] = useState<TreeCategory | null>(null);
  const [working, setWorking] = useState(false);
  const captions = roomEventCaptions(details.events, useNow());
  const showLabels = useShowRoomLabels();

  useEffect(() => {
    void chat?.loadLayout(treeId).catch(() => undefined);
  }, [chat, treeId]);

  const voiceNests = useMemo(() => treeVoiceNests(details, data.activeNests), [details, data.activeNests]);
  const voiceById = useMemo(() => new Map(voiceNests.map((nest) => [nest.id, nest])), [voiceNests]);
  const textNests = useMemo(() => (state ? textNestsOfTree(state, treeId) : []), [state, treeId]);
  const textById = useMemo(() => new Map(textNests.map((nest) => [nest.summary.id, nest.summary])), [textNests]);
  const sections = useMemo(() => layoutSections(layout, existingNestRefs(textNests, voiceNests)), [layout, textNests, voiceNests]);
  const nameOf = (ref: NestRef) => (ref.kind === "text" ? textById.get(ref.id)?.name : voiceById.get(ref.id)?.name) ?? "";

  if (arranging && chat) {
    return (
      <ArrangeNests
        initial={toEntries(sections, nameOf)}
        nestPlural={nestPlural}
        onCancel={() => onArrangingChange(false)}
        onSave={async (entries) => {
          await chat.saveLayout(treeId, toLayoutRequest(entries));
          onArrangingChange(false);
        }}
      />
    );
  }

  const resolver = mentionNames(data, state);
  /** A few words beside the name: what limits the room, and its labels. */
  const metaOf = (ref: NestRef) => (
    <RoomMeta
      kind={ref.kind}
      access={accessOfRoom(layout, ref.kind, ref.id, ref.kind === "text" ? textById.get(ref.id)?.access : voiceById.get(ref.id)?.access)}
      labels={showLabels ? labelsOfRoom(layout, ref.kind, ref.id) : []}
      className="max-w-[45%] shrink-0"
    />
  );

  const hasCategories = sections.some((section) => section.category);
  const shown = sections.filter((section) => section.items.length > 0 || (section.category && canManage));
  if (!shown.length) return null;

  const row = (ref: NestRef) => {
    if (ref.kind === "text") {
      const room = textById.get(ref.id);
      if (!room) return null;
      return (
        <TextRow
          key={`text:${ref.id}`}
          room={room}
          line={captions.get(ref.id) || previewLine(room, data.user?.id ?? "", resolver) || "No messages yet"}
          meta={metaOf(ref)}
          settingsLabel={canManage ? `${data.labels.nestSingular} settings` : undefined}
          onOpen={() => onNavigate({ kind: "chat", id: ref.id })}
        />
      );
    }
    const nest = voiceById.get(ref.id);
    if (!nest) return null;
    const props = {
      nest,
      data,
      here: media.activeNestId === nest.id,
      offer: rooms.offer(nest),
      onJoin: () => rooms.join(nest.id),
      caption: captions.get(nest.id),
      meta: metaOf(ref),
      onNavigate,
    };
    const live = liveRoom(nest, data);
    return live ? <LiveRow key={`voice:${ref.id}`} {...props} count={live.count} media={media} /> : <VoiceRow key={`voice:${ref.id}`} {...props} />;
  };

  const card = (section: LayoutSection) => {
    const title = section.category?.name ?? (hasCategories ? null : nestPlural);
    return (
      <section key={section.category?.id ?? "top"} data-rv="category" aria-label={section.category?.name ?? nestPlural} className="rounded-panel bg-secondary/50 px-2 pb-2 pt-2">
        {title ? (
          <div className="flex h-8 items-center gap-2 px-2.5">
            <h2 className="min-w-0 flex-1 text-body font-semibold">
              <bdi dir="auto" className="block truncate text-left">{title}</bdi>
            </h2>
            {section.category && canManage ? (
              <span className={MENU_SLOT}>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" aria-label={`More for ${section.category.name}`} className="flex h-7 w-7 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-accent hover:text-foreground">
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => setRenaming(section.category)}>
                      <Pencil className="text-muted-foreground" />
                      Rename
                    </DropdownMenuItem>
                    <DropdownMenuItem destructive onSelect={() => setDeleting(section.category)}>
                      <Trash2 />
                      Delete category
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </span>
            ) : null}
          </div>
        ) : null}
        {section.items.length ? (
          <div className="space-y-px">{section.items.map(row)}</div>
        ) : !state?.listLoaded ? null : (
          <p className="px-2.5 py-2 text-small text-muted-foreground">Nothing here yet. Use Arrange to move something in.</p>
        )}
      </section>
    );
  };

  const two = width >= TWO_COLUMNS_FROM && shown.length > 1;
  const columns = two
    ? splitColumns(shown, (section) =>
        section.items.reduce((sum, ref) => {
          const nest = ref.kind === "voice" ? voiceById.get(ref.id) : undefined;
          const live = nest ? liveRoom(nest, data) : null;
          return sum + (live ? 1.5 + Math.ceil(live.count / 4) * 1.6 : 1);
        }, 0.8),
      )
    : [shown];

  return (
    <>
      <div className={cn("grid items-start gap-3", two ? "grid-cols-2" : "grid-cols-1")}>
        {columns.map((column, index) => (
          <div key={index} className="min-w-0 space-y-3">{column.map(card)}</div>
        ))}
      </div>

      <RenameDialog
        open={renaming !== null}
        onOpenChange={(open) => {
          if (!open) setRenaming(null);
        }}
        title="Rename category"
        current={renaming?.name ?? ""}
        onRename={async (name) => {
          if (renaming) await chat?.renameCategory(treeId, renaming.id, name);
        }}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={`Delete the category “${deleting?.name ?? ""}”?`}
        description={`The ${nestPlural.toLowerCase()} in it are kept, without a category.`}
        confirmLabel="Delete category"
        destructive
        busy={working}
        onConfirm={async () => {
          if (!deleting || !chat) return;
          setWorking(true);
          try {
            await chat.deleteCategory(treeId, deleting.id);
            setDeleting(null);
          } catch {
            // The category is still listed; the person can try again.
          } finally {
            setWorking(false);
          }
        }}
      />
    </>
  );
}

/** The one shape of a room that is not live: the whole row opens it. */
function QuietRow({
  label,
  kind,
  name,
  line,
  meta,
  strong,
  end,
  menu,
  onOpen,
  onContextMenu,
}: {
  label: string;
  kind: "voice" | "text";
  name: string;
  line: string;
  meta: ReactNode;
  strong?: boolean;
  end?: ReactNode;
  menu?: ReactNode;
  onOpen: () => void;
  onContextMenu?: (event: React.MouseEvent) => void;
}) {
  return (
    <div data-rv="room-row" onContextMenu={onContextMenu} className="group/row relative flex h-[50px] items-center gap-3 rounded-control px-2.5 transition-colors hover:bg-accent/60">
      <button type="button" aria-label={label} onClick={onOpen} className="absolute inset-0 rounded-control focus-visible:-outline-offset-2" />
      <NestGlyph kind={kind} className="pointer-events-none relative text-muted-foreground" />
      <span className="pointer-events-none relative min-w-0 flex-1">
        <span className="flex min-w-0 items-baseline gap-2">
          <bdi dir="auto" className={cn("block min-w-0 truncate text-left text-body", strong ? "font-semibold" : "font-medium")}>{name}</bdi>
          {meta}
        </span>
        <bdi dir="auto" className={cn("block truncate text-left text-caption", strong ? "text-foreground" : "text-muted-foreground")}>{line}</bdi>
      </span>
      <span className="pointer-events-none relative flex shrink-0 items-center gap-1.5 [&_button]:pointer-events-auto">
        {end}
        <span className={MENU_SLOT}>{menu}</span>
      </span>
    </div>
  );
}

function TextRow({ room, line, meta, settingsLabel, onOpen }: { room: ChatConversation; line: string; meta: ReactNode; /** Present for those who may change the room. */ settingsLabel?: string; onOpen: () => void }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const name = room.name ?? "";
  return (
    <QuietRow
      label={room.unreadCount ? `${name}, ${room.unreadCount} unread` : name}
      kind="text"
      name={name}
      line={line}
      meta={meta}
      strong={room.unreadCount > 0}
      onOpen={onOpen}
      onContextMenu={
        settingsLabel
          ? (event) => {
              event.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
      end={
        <>
          <MentionDot count={room.mentionCount} />
          <UnreadCount count={room.unreadCount} />
        </>
      }
      menu={
        settingsLabel ? (
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button type="button" aria-label={`More for ${name}`} className={cn("flex h-7 w-7 items-center justify-center rounded-control text-muted-foreground transition-[color,background-color,opacity] hover:bg-accent hover:text-foreground", MENU_SHOWN)}>
                <MoreHorizontal className="h-4 w-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={onOpen}>
                <ArrowRight className="text-muted-foreground" />
                Open
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openRoomSettings({ kind: "text", id: room.id })}>
                <Settings className="text-muted-foreground" />
                {settingsLabel}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : undefined
      }
    />
  );
}

interface VoiceRowProps {
  nest: Nest | LauncherNest;
  data: RavenShellData;
  here: boolean;
  offer: ReturnType<RoomJoin["offer"]>;
  onJoin: () => void;
  caption?: string;
  meta: ReactNode;
  onNavigate: (view: RavenView) => void;
}

/** What a voice room's door asks of you, where that is more than walking in. */
const DOOR_WORDS = { open: "", knock: "Knock first", quiet: "You join muted" } as const;

function VoiceRow({ nest, data, here, offer, onJoin, caption, meta, onNavigate }: VoiceRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const state = lifecycleLabel(nest);
  const door = DOOR_WORDS[nest.door ?? "open"];
  return (
    <QuietRow
      label={nest.name}
      kind="voice"
      name={nest.name}
      line={caption || (state !== "Empty" && state !== "Created" && state !== "Live" ? state : door || "Nobody here yet")}
      meta={meta}
      onOpen={() => onNavigate(nestView(nest))}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
      end={here ? <span className="text-caption text-muted-foreground">You are in</span> : <JoinButton name={nest.name} offer={offer} onJoin={onJoin} shown={menuOpen || offer === "entering"} />}
      menu={<RoomMenu nest={nest} data={data} here={here} onJoin={offer === "join" ? onJoin : undefined} onNavigate={onNavigate} open={menuOpen} onOpenChange={setMenuOpen} className={MENU_SHOWN} />}
    />
  );
}

/** A live room, lit: who is inside and, where the room shows it, what they are doing. */
function LiveRow({ nest, data, here, offer, onJoin, caption, meta, onNavigate, count, media }: VoiceRowProps & { count: number; media: RavenMediaAdapterState }) {
  const [menuOpen, setMenuOpen] = useState(false);
  const names = new Map(nestPeople(nest, data).map((person) => [person.id, person.name]));
  const session = data.getActiveSession(nest.id);
  const people = roomParticipants(nest, session);
  const door = DOOR_WORDS[nest.door ?? "open"];
  const note = [caption, door].filter(Boolean).join(" · ");
  // A line for marks is kept only where the room shows any.
  const marks = people.some((person) => person.muted || person.camera || person.screen) || Boolean(nest.outside && (nest.outside.muted || nest.outside.camera || nest.outside.screen));
  return (
    <div
      data-rv="live-room"
      onContextMenu={(event) => {
        event.preventDefault();
        setMenuOpen(true);
      }}
      className="group/row relative my-1 rounded-card bg-live/[0.13] px-2.5 pb-3 pt-2 transition-colors hover:bg-live/[0.18]"
    >
      <button
        type="button"
        aria-label={`${here ? "Go back to" : "Look into"} ${nest.name}, ${peopleInside(count)}`}
        onClick={() => onNavigate(nestView(nest))}
        className="absolute inset-0 rounded-card focus-visible:-outline-offset-2"
      />
      <div className="pointer-events-none relative flex h-8 items-center gap-3">
        <NestGlyph kind="voice" live className="text-live" />
        <span className="flex min-w-0 flex-1 items-baseline gap-2">
          <bdi dir="auto" className="block min-w-0 truncate text-left text-body font-semibold">{nest.name}</bdi>
          {meta}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 [&_button]:pointer-events-auto">
          {here ? <span className="text-caption text-muted-foreground">You are in</span> : <JoinButton name={nest.name} offer={offer} onJoin={onJoin} shown />}
          <span className={MENU_SLOT}>
            <RoomMenu nest={nest} data={data} here={here} onJoin={offer === "join" ? onJoin : undefined} onNavigate={onNavigate} open={menuOpen} onOpenChange={setMenuOpen} />
          </span>
        </span>
      </div>
      {note ? <p dir="auto" className="pointer-events-none relative truncate pl-7 text-left text-caption text-muted-foreground">{note}</p> : null}
      {people.length ? (
        <div className="pointer-events-none relative mt-2.5 grid grid-cols-[repeat(auto-fill,minmax(64px,1fr))] justify-items-center gap-y-1">
          {people.map((person) => (
            <RoomFace
              key={person.userId}
              id={person.userId}
              name={names.get(person.userId) ?? person.displayName}
              size="sm"
              marks={marks}
              speaking={here ? Boolean(media.speakingActivity[person.userId]?.speaking) : person.speaking}
              muted={person.muted}
              camera={person.camera}
              screen={person.screen}
            />
          ))}
        </div>
      ) : (
        // A room that keeps names to itself says only how many, never an empty row of faces.
        <p className="pointer-events-none relative mt-1 flex items-center gap-2 pl-7 text-small text-muted-foreground">
          {peopleInside(count)}
          {roomSharesScreen(nest, session) ? (
            <>
              <MonitorUp className="h-4 w-4" aria-hidden />
              <span className="sr-only">A screen is being shared</span>
            </>
          ) : null}
        </p>
      )}
    </div>
  );
}

// ---- arranging -------------------------------------------------------------------------

function ArrangeNests({
  initial,
  nestPlural,
  onCancel,
  onSave,
}: {
  initial: ArrangeEntry[];
  nestPlural: string;
  onCancel: () => void;
  onSave: (entries: ArrangeEntry[]) => Promise<void>;
}) {
  const [entries, setEntries] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const sensors = useSensors(
    // A few pixels of movement before a drag starts, so a click is still a click.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const keys = useMemo(() => entries.map(entryKey), [entries]);

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    setEntries((current) => {
      const order = current.map(entryKey);
      return moveEntry(current, order.indexOf(String(active.id)), order.indexOf(String(over.id)));
    });
  };

  return (
    <section>
      <SectionLabel
        className="mb-1"
        action={
          <span className="flex items-center gap-1.5">
            <Button size="xs" variant="ghost" disabled={saving} onClick={onCancel}>Cancel</Button>
            <Button
              size="xs"
              disabled={saving}
              onClick={() => {
                setSaving(true);
                setError("");
                void onSave(entries)
                  .catch((failure) => setError(failureText(failure, "Couldn’t save the arrangement.")))
                  .finally(() => setSaving(false));
              }}
            >
              {saving ? "Saving…" : "Done"}
            </Button>
          </span>
        }
      >
        Arrange {nestPlural.toLowerCase()}
      </SectionLabel>
      <p className="mb-2 text-small text-muted-foreground">
        Drag a row by its handle, or focus the handle and press Space, then the arrow keys. A row belongs to the category above it.
      </p>
      {error ? <p className="mb-2 rounded-card bg-destructive/10 px-3.5 py-3 text-small" role="alert">{error}</p> : null}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={keys} strategy={verticalListSortingStrategy}>
          <GroupedList>
            {entries.map((entry) =>
              entry.type === "category" ? (
                <ArrangeCategoryRow
                  key={entryKey(entry)}
                  entry={entry}
                  canMoveUp={canMoveCategory(entries, entry.id, -1)}
                  canMoveDown={canMoveCategory(entries, entry.id, 1)}
                  onMove={(direction) => setEntries((current) => moveCategory(current, entry.id, direction))}
                />
              ) : (
                <ArrangeItemRow key={entryKey(entry)} entry={entry} />
              ),
            )}
          </GroupedList>
        </SortableContext>
      </DndContext>
    </section>
  );
}

function ArrangeItemRow({ entry }: { entry: Extract<ArrangeEntry, { type: "item" }> }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: entryKey(entry) });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cn("flex h-11 items-center gap-2 bg-secondary/50 pl-1.5 pr-3.5", isDragging && "relative z-10 rounded-control bg-accent shadow-raised")}
    >
      <button
        ref={setActivatorNodeRef}
        type="button"
        aria-label={`Move ${entry.name}`}
        className="flex h-8 w-7 shrink-0 cursor-grab items-center justify-center rounded-control text-subtle transition-colors hover:bg-accent hover:text-foreground"
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-4 w-4" />
      </button>
      <NestGlyph kind={entry.kind === "text" ? "text" : "voice"} className="text-subtle" />
      <span className="min-w-0 flex-1 truncate text-body"><bdi>{entry.name}</bdi></span>
    </div>
  );
}

function ArrangeCategoryRow({
  entry,
  canMoveUp,
  canMoveDown,
  onMove,
}: {
  entry: Extract<ArrangeEntry, { type: "category" }>;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMove: (direction: -1 | 1) => void;
}) {
  // Part of the sortable list so that rows can be dropped around it, but not draggable
  // itself: a category moves, with its rows, through the buttons.
  const { setNodeRef, transform, transition } = useSortable({ id: entryKey(entry), disabled: { draggable: true } });
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className="flex h-10 items-center gap-1 bg-secondary px-3.5">
      <span className="min-w-0 flex-1 truncate text-caption font-medium text-muted-foreground"><bdi>{entry.name}</bdi></span>
      <Button size="icon-xs" variant="ghost" disabled={!canMoveUp} aria-label={`Move ${entry.name} up`} onClick={() => onMove(-1)}>
        <ArrowUp className="h-4 w-4" />
      </Button>
      <Button size="icon-xs" variant="ghost" disabled={!canMoveDown} aria-label={`Move ${entry.name} down`} onClick={() => onMove(1)}>
        <ArrowDown className="h-4 w-4" />
      </Button>
    </div>
  );
}
