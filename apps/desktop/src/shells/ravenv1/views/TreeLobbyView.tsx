import { useEffect, useMemo, useState } from "react";
import { ArrowUpDown, CalendarPlus, ChevronDown, FolderPlus, Hand, LogIn, Megaphone, MoreHorizontal, Plus, Settings, UserPlus, UserRound } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { api, type TreeDetails, type TreeMember, type TreeSearchResult } from "@/lib/api";
import type { ChatStore } from "@/lib/chat/store";
import { pinnedEvents, upcomingEvents } from "@/lib/events";
import { activeNotes } from "@/lib/notes";
import { treeCan } from "@/lib/permissions";
import { hasStatus } from "@/lib/status";
import { cn } from "@/lib/utils";
import { EmptyState, GroupedList, NestGlyph, PersonAvatar, PresenceLine } from "../atoms";
import { displayNameFor, presenceFromApi, type RavenShellData, type RavenView } from "../state";
import { groupMembers, lobbyMenus, treeSubtitleParts } from "../treeLobby";
import { useTreeChatSummaries } from "../useChat";
import type { NestEntryController } from "../useNestEntry";
import { useNow } from "../useNow";
import { usePendingActions } from "../usePendingActions";
import type { RavenMediaAdapterState } from "../useRavenMediaAdapter";
import { useRoomJoin } from "../useRoomJoin";
import { useSpaceMentions } from "../useSpaceMentions";
import { useWidth } from "../useWidth";
import { SpaceBoard } from "./Board";
import { AddTreeMemberDialog, NameDialog, SpaceNameDialog, TREE_ROLE_LABEL } from "./dialogs";
import { ProfilePictureViewer } from "./ProfilePictureViewer";
import { RoomDialog } from "./RoomDoor";
import { DoorwayHeader, DoorwayPage, DoorwayRow } from "./shared";
import { TreeNestsSection } from "./TreeNestsSection";

/** People stand beside the rooms from this width of page; below it they follow them. */
const PEOPLE_BESIDE_FROM = 880;
const PEOPLE_WIDTH = 220;
const GAP = 12;

/**
 * A space's page: what it has to say, its rooms (each once, in its owners' order, live ones
 * lit where they stand) and the people in it.
 */
export function TreeLobbyView({
  details,
  data,
  media,
  entry,
  chat = null,
  onNavigate,
}: {
  details: TreeDetails;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  /** Text chat, or null when the server has none. */
  chat?: ChatStore | null;
  onNavigate: (view: RavenView) => void;
}) {
  const [createTextNestOpen, setCreateTextNestOpen] = useState(false);
  const [createCategoryOpen, setCreateCategoryOpen] = useState(false);
  const [createNestOpen, setCreateNestOpen] = useState(false);
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [arranging, setArranging] = useState(false);
  const [renamingSelf, setRenamingSelf] = useState(false);
  // Whose picture is open: this view stays mounted when moving from one space to another.
  const [viewingPicture, setViewingPicture] = useState<string | null>(null);
  const [pageRef, width] = useWidth();
  const textNestCount = useTreeChatSummaries(chat).get(details.tree.id)?.count ?? 0;
  const mentions = useSpaceMentions(details, data, chat, onNavigate).context;
  const now = useNow();
  const tree = details.tree;
  const rooms = useRoomJoin({ data, media, entry, chat, view: { kind: "tree", id: tree.id }, onNavigate });
  const treeSingular = data.labels.treeSingular.toLowerCase();
  const nestSingular = data.labels.nestSingular.toLowerCase();
  const nestPlural = data.labels.nestPlural.toLowerCase();
  const selfMember = details.members.find((member) => member.userId === data.user?.id);
  const canManage = treeCan(details, "rooms.manage");
  const canManageMembers = treeCan(details, "members.manage");
  const memberIds = useMemo(() => new Set(details.members.filter((member) => member.state === "joined").map((member) => member.userId)), [details.members]);
  const members = details.members;
  const menus = lobbyMenus({ canRooms: canManage, canMembers: canManageMembers, canBoard: treeCan(details, "board.manage"), hasChat: Boolean(chat) });
  const inside = data.activeNests.filter((nest) => nest.treeId === tree.id).reduce((sum, nest) => sum + nest.activeParticipantCount, 0);
  const subtitle = treeSubtitleParts({ visibility: tree.visibility, members: members.length, inside, nestSingular });
  const hasNests = details.activeNests.length > 0 || details.inactiveNests.length > 0 || textNestCount > 0;
  const setup = [
    canManage ? "voice" : null,
    canManage && chat ? "text" : null,
    canManageMembers ? "invite" : null,
  ].filter((row): row is "voice" | "text" | "invite" => row !== null);
  const beside = width >= PEOPLE_BESIDE_FROM;
  const openBoard = () => onNavigate({ kind: "tree-settings", id: tree.id, section: "board" });
  const create = {
    voice: { label: `Voice ${nestSingular}`, icon: <NestGlyph kind="voice" className="text-muted-foreground" />, run: () => setCreateNestOpen(true) },
    text: { label: `Text ${nestSingular}`, icon: <NestGlyph kind="text" className="text-muted-foreground" />, run: () => setCreateTextNestOpen(true) },
    category: { label: "Category", icon: <FolderPlus className="text-muted-foreground" />, run: () => setCreateCategoryOpen(true) },
    announcement: { label: "Announcement", icon: <Megaphone className="text-muted-foreground" />, run: openBoard },
    event: { label: "Event", icon: <CalendarPlus className="text-muted-foreground" />, run: openBoard },
    person: { label: "Person", icon: <UserPlus className="text-muted-foreground" />, run: () => setAddMemberOpen(true) },
  };

  return (
    <>
      {viewingPicture === tree.id ? <ProfilePictureViewer src={api.treeAvatarUrl(tree.id, tree.updatedAt)} alt={`${tree.name}’s picture`} onClose={() => setViewingPicture(null)} /> : null}
      {/* The same column as the page below, so the buttons end where its content does. */}
      <header className="flex h-14 shrink-0 items-center px-7">
        <div className="mx-auto flex w-full max-w-[1080px] items-center justify-end gap-2">
          {menus.create.length ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="secondary" className="gap-1.5">
                  <Plus className="h-4 w-4" />
                  New
                  <ChevronDown className="h-4 w-4 opacity-70" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {menus.create.map((choice) => (
                  <DropdownMenuItem key={choice} onSelect={create[choice].run}>
                    {create[choice].icon}
                    {create[choice].label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          {menus.arrange && !arranging ? (
            <Button size="sm" variant="secondary" className="gap-1.5" onClick={() => setArranging(true)}>
              <ArrowUpDown className="h-4 w-4" />
              Arrange
            </Button>
          ) : null}
          {selfMember ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={`More for ${tree.name}`}>
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => setRenamingSelf(true)}>
                  <UserRound className="text-muted-foreground" />
                  Your name in {tree.name}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => onNavigate({ kind: "tree-settings", id: tree.id })}>
                  <Settings className="text-muted-foreground" />
                  {data.labels.treeSingular} settings
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button size="icon-sm" variant="ghost" aria-label={`${data.labels.treeSingular} settings`} onClick={() => onNavigate({ kind: "tree-settings", id: tree.id })}>
              <Settings className="h-4 w-4" />
            </Button>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-10">
        <div ref={pageRef} className="mx-auto w-full max-w-[1080px] space-y-6">
          <div data-rv="space-identity" className="flex items-center gap-4">
            <Avatar name={tree.name} src={api.treeAvatarUrl(tree.id, tree.updatedAt)} className="h-16 w-16 shrink-0 rounded-card text-title" onOpen={() => setViewingPicture(tree.id)} />
            <div className="min-w-0 flex-1">
              <h1 className="text-display font-semibold">
                <bdi dir="auto" className="block truncate text-left">{tree.name}</bdi>
              </h1>
              {tree.description ? <p dir="auto" className="max-w-[70ch] text-left text-body text-muted-foreground">{tree.description}</p> : null}
              <p className="text-small text-muted-foreground">
                {subtitle.visibility}. {subtitle.members}
                {subtitle.inside ? `, ${subtitle.inside}` : ""}.
              </p>
            </div>
          </div>

          <SpaceBoard
            key={tree.id}
            spaceId={tree.id}
            notes={activeNotes(details.notes, now)}
            events={[...pinnedEvents(details.events, now), ...upcomingEvents(details.events, now)]}
            rules={details.rules ?? []}
            mentions={mentions}
            width={width}
            onOpenEvent={(event) => {
              if (event.nestId) onNavigate({ kind: "nest", id: event.nestId });
              else if (event.conversationId) onNavigate({ kind: "chat", id: event.conversationId });
            }}
          />

          <div className={cn("grid items-start", beside ? "grid-cols-[minmax(0,1fr)_220px]" : "grid-cols-1")} style={{ gap: GAP }}>
            <div className="min-w-0 space-y-3">
              <TreeNestsSection
                key={tree.id}
                details={details}
                data={data}
                media={media}
                chat={chat}
                canManage={canManage}
                rooms={rooms}
                width={beside ? width - PEOPLE_WIDTH - GAP : width}
                arranging={arranging}
                onArrangingChange={setArranging}
                onNavigate={onNavigate}
              />

              {!hasNests && setup.length ? (
                <section className="pt-2">
                  <h2 className="flex h-8 items-center px-2.5 text-body font-semibold">
                    <span className="truncate">Get {tree.name} going</span>
                  </h2>
                  <GroupedList>
                    {setup.includes("invite") ? (
                      <DoorwayRow
                        icon={<UserPlus />}
                        label="Invite people"
                        value={members.length > 1 ? `${members.length} people are here.` : `You are the only one here.`}
                        control={<Button size="xs" variant="secondary" onClick={() => setAddMemberOpen(true)}>Add a person</Button>}
                      />
                    ) : null}
                    {setup.includes("voice") ? (
                      <DoorwayRow
                        icon={<NestGlyph kind="voice" />}
                        label={`Add a voice ${nestSingular}`}
                        value={`A room people in this ${treeSingular} can drop into.`}
                        control={<Button size="xs" variant="secondary" onClick={() => setCreateNestOpen(true)}>Add</Button>}
                      />
                    ) : null}
                    {setup.includes("text") ? (
                      <DoorwayRow
                        icon={<NestGlyph kind="text" />}
                        label={`Add a text ${nestSingular}`}
                        value="A place to write, for everyone here."
                        control={<Button size="xs" variant="secondary" onClick={() => setCreateTextNestOpen(true)}>Add</Button>}
                      />
                    ) : null}
                  </GroupedList>
                </section>
              ) : null}

              {!hasNests && !setup.length ? <EmptyState title={`No ${nestPlural} yet`} text={`An owner or moderator can add the first ${nestSingular}.`} /> : null}
            </div>

            <People
              details={details}
              data={data}
              beside={beside}
              requests={canManageMembers}
              onNavigate={onNavigate}
              onRenameSelf={() => setRenamingSelf(true)}
            />
          </div>
        </div>
      </div>

      <RoomDialog
        open={createNestOpen}
        onOpenChange={setCreateNestOpen}
        title={`New ${nestSingular}`}
        description={`Everyone in ${tree.name} can see it and join, unless the owner’s access rules say otherwise.`}
        placeholder="Lounge"
        submitLabel={`Create ${nestSingular}`}
        onSubmit={async (name, door) => {
          const nest = await data.createTreeNest(tree.id, name, door);
          setCreateNestOpen(false);
          onNavigate({ kind: "nest", id: nest.id });
        }}
      />
      {chat ? (
        <>
          <NameDialog
            open={createTextNestOpen}
            onOpenChange={setCreateTextNestOpen}
            title={`New text ${nestSingular}`}
            description={`A place to write. Everyone in ${tree.name} can read it and write in it, unless the owner’s access rules say otherwise.`}
            label="Name"
            placeholder="general"
            submitLabel={`Create text ${nestSingular}`}
            onSubmit={async (name) => {
              const conversation = await chat.createTextNest(tree.id, name);
              setCreateTextNestOpen(false);
              onNavigate({ kind: "chat", id: conversation.id });
            }}
          />
          <NameDialog
            open={createCategoryOpen}
            onOpenChange={setCreateCategoryOpen}
            title="New category"
            description={`A heading to group ${nestPlural} under. Use Arrange to move them into it.`}
            label="Name"
            placeholder="Projects"
            submitLabel="Create category"
            onSubmit={async (name) => {
              await chat.createCategory(tree.id, name);
              setCreateCategoryOpen(false);
            }}
          />
        </>
      ) : null}
      <SpaceNameDialog
        member={renamingSelf ? selfMember ?? null : null}
        isSelf
        treeName={tree.name}
        onClose={() => setRenamingSelf(false)}
        onSave={async (name) => {
          if (!data.user) return;
          await data.updateTreeMemberName(tree.id, data.user.id, name);
          setRenamingSelf(false);
        }}
      />
      <AddTreeMemberDialog
        open={addMemberOpen}
        onOpenChange={setAddMemberOpen}
        title={`Add a person to ${tree.name}`}
        canAssignRoles={treeCan(details, "roles.assign")}
        friends={data.friends}
        memberIds={memberIds}
        onAdd={async (username, role) => {
          await data.addTreeMember(tree.id, username, role);
          setAddMemberOpen(false);
        }}
      />
    </>
  );
}

/** How many away names are written out before the rest are counted. */
const AWAY_NAMED = 8;

/**
 * Who is here: people in a room first, then people who are around, then one line naming who
 * is away. Those who may let people in answer the requests at the top.
 */
function People({
  details,
  data,
  beside,
  requests,
  onNavigate,
  onRenameSelf,
}: {
  details: TreeDetails;
  data: RavenShellData;
  /** Standing beside the rooms, as one column; below them it is a grid. */
  beside: boolean;
  requests: boolean;
  onNavigate: (view: RavenView) => void;
  onRenameSelf: () => void;
}) {
  const selfId = data.user?.id;
  // One answer per join request at a time, so a double click cannot accept and decline.
  const actions = usePendingActions();
  // The member list can say you are offline while you are looking at it; your own status is what the dock shows.
  const members = useMemo(
    () => details.members.map((member) => (member.userId === selfId && data.presence ? { ...member, presenceState: data.presence.state, reachability: data.presence.reachability } : member)),
    [details.members, selfId, data.presence],
  );
  const groups = groupMembers(members);
  const present = [...groups.here, ...groups.around];
  const shown = new Set(present.map((member) => member.userId));
  const away = members.filter((member) => member.state === "joined" && !shown.has(member.userId)).map(displayNameFor);
  const more = away.length - AWAY_NAMED;
  // Their cards start level with the category cards; the heading alone, level with a category's name.
  const asking = requests && details.joinRequests.length > 0;

  return (
    <aside data-rv="people" aria-label="People" className={cn("min-w-0", !asking && "pt-2", !beside && "px-2")}>
      {asking ? (
        <ul className="mb-3 space-y-2">
          {details.joinRequests.map((request) => {
            const name = request.displayName || request.username;
            const busy = actions.isPending(request.id);
            return (
              <li key={request.id} className="rounded-card bg-secondary p-3">
                <p className="text-body">
                  <button type="button" onClick={() => onNavigate({ kind: "user", id: request.userId })} className="rounded-chip font-semibold underline-offset-4 hover:underline">
                    <bdi>{name}</bdi>
                  </button>{" "}
                  asks to join
                </p>
                <div className="mt-2 flex gap-2">
                  <Button size="sm" disabled={busy} aria-label={`Let ${name} in`} onClick={() => actions.run(request.id, () => data.acceptTreeJoinRequest(details.tree.id, request.id))}>Let in</Button>
                  <Button size="sm" variant="ghost" disabled={busy} aria-label={`Not now, ${name}`} onClick={() => actions.run(request.id, () => data.rejectTreeJoinRequest(details.tree.id, request.id))}>Not now</Button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      <h2 className="flex h-8 items-center px-2.5 text-body font-semibold">People</h2>
      <ul className={cn(beside ? "space-y-px" : "grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-px")}>
        {present.map((member) => (
          <li key={member.userId} className="min-w-0">
            <MemberRow
              member={member}
              isSelf={member.userId === selfId}
              nestName={roomOf(member, data)}
              onOpen={member.userId === selfId ? onRenameSelf : () => onNavigate({ kind: "user", id: member.userId })}
            />
          </li>
        ))}
      </ul>
      {away.length ? (
        <p className="px-2.5 pt-2 text-small text-muted-foreground">
          {away.length} away:{" "}
          {away.slice(0, AWAY_NAMED).map((name, index) => (
            <span key={`${name}-${index}`}>
              {index ? ", " : ""}
              <bdi>{name}</bdi>
            </span>
          ))}
          {more > 0 ? ` and ${more} more` : ""}
        </p>
      ) : null}
    </aside>
  );
}

/** The room they are in: as their app says, or as the room itself lists them, like the sidebar. */
function roomOf(member: TreeMember, data: RavenShellData) {
  const id = member.activeNestId ?? data.getPerson(member.userId)?.activeNestIds[0];
  return id ? data.getNest(id)?.name : undefined;
}

function MemberRow({ member, isSelf, nestName, onOpen }: { member: TreeMember; isSelf: boolean; nestName?: string; onOpen: () => void }) {
  const presence = presenceFromApi({ state: member.presenceState, reachability: member.reachability });
  const away = presence === "offline" || presence === "invisible";
  const status = away ? null : nestName ? `In ${nestName}` : presence === "around" ? "Around" : presence === "open" ? "Open to talk" : presence === "focused" ? "Focused" : "Do not disturb";
  // Sent only when they share it with you, and never while they are away.
  const shared = away ? null : member.status;
  // Beside the name, not after the status: that is their own text, and could pass for a
  // role or push one out of view.
  const tag = isSelf ? "You" : member.role !== "member" ? TREE_ROLE_LABEL[member.role] : "";
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={[displayNameFor(member), isSelf ? "you" : "", member.role !== "member" ? TREE_ROLE_LABEL[member.role] : "", status ?? ""].filter(Boolean).join(", ")}
      className="flex h-[46px] w-full items-center gap-2.5 rounded-control px-2.5 text-left transition-colors hover:bg-secondary"
    >
      <PersonAvatar id={member.userId} name={displayNameFor(member)} presence={presence} className={cn("h-8 w-8", away && "opacity-60")} />
      <span className="min-w-0 flex-1">
        <bdi dir="auto" className={cn("block truncate text-left text-body", away ? "text-muted-foreground" : "text-foreground")}>{displayNameFor(member)}</bdi>
        {status || hasStatus(shared) ? (
          <span className="block truncate text-caption text-muted-foreground">
            <PresenceLine words={status} status={shared} />
          </span>
        ) : null}
      </span>
      {tag ? <span className="shrink-0 text-caption text-muted-foreground">{tag}</span> : null}
    </button>
  );
}

/** A public tree you have found but not joined yet. */
export function PublicTreePreviewView({
  initialResult,
  data,
  onNavigate,
}: {
  initialResult: TreeSearchResult;
  data: RavenShellData;
  onNavigate: (view: RavenView) => void;
}) {
  const [result, setResult] = useState(initialResult);
  const [working, setWorking] = useState(false);
  const treeLabel = data.labels.treeSingular.toLowerCase();
  const joined = result.accessState === "joined";
  const pending = result.accessState === "pending";
  const free = result.tree.joinPolicy === "free";

  useEffect(() => {
    setResult(initialResult);
  }, [initialResult]);

  const act = async () => {
    setWorking(true);
    try {
      if (joined) {
        await data.refresh();
        onNavigate({ kind: "tree", id: result.tree.id });
        return;
      }
      const status = await data.joinTree(result.tree.id);
      if (status === "joined") onNavigate({ kind: "tree", id: result.tree.id });
      else setResult((current) => ({ ...current, accessState: "pending" }));
    } catch {
      // Reported by the shell.
    } finally {
      setWorking(false);
    }
  };

  return (
    <DoorwayPage>
      <DoorwayHeader
        leading={<Avatar name={result.tree.name} src={api.treeAvatarUrl(result.tree.id, result.tree.updatedAt)} className="h-16 w-16 shrink-0 rounded-card text-title" />}
        context={`Public ${treeLabel}`}
        title={result.tree.name}
      />
      {result.tree.description ? <p className="mt-4 text-body text-muted-foreground">{result.tree.description}</p> : null}
      {pending ? null : (
        <div className="mt-6 flex">
          <Button size="lg" className="flex-1" disabled={working} onClick={() => void act()}>
            {joined || free ? <LogIn className="h-4 w-4" /> : <Hand className="h-4 w-4" />}
            {joined ? `Open ${treeLabel}` : free ? `Join ${treeLabel}` : "Ask to join"}
          </Button>
        </div>
      )}
      <p role="status" className={cn(pending ? "mt-6 text-small text-muted-foreground" : "mt-3 text-caption text-subtle")}>
        {pending
          ? "Your request was sent. An owner or moderator will let you in."
          : free
            ? "Anyone on this server can join. Members will see that you joined."
            : "Joining needs approval from an owner or moderator."}
      </p>
    </DoorwayPage>
  );
}
