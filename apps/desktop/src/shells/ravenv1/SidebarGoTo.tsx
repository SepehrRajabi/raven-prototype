import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { Check, Search, UserMinus, UserPlus, X } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { useFullscreenContainer } from "@/components/ui/portal";
import { ConversationAvatar, SavedAvatar, UnreadCount } from "@/components/chat/ConversationRow";
import { api, type PublicUser, type TreeSearchResult } from "@/lib/api";
import type { ChatStore } from "@/lib/chat/store";
import { statusCaption } from "@/lib/status";
import { cn } from "@/lib/utils";
import { NestGlyph, PersonAvatar } from "./atoms";
import { matchScore, rankTargets, type GoToTarget } from "./goTo";
import { friendStanding, personStatus, strangerNamed } from "./people";
import { FOCUS_SEARCH_EVENT } from "./searchFocus";
import { JoinButton } from "./SidebarRow";
import { roomCount, spaceRooms } from "./sidebarRooms";
import { peopleWaiting } from "./sidebarLens";
import { displayNameFor, type RavenShellData, type RavenView, type ShellPerson } from "./state";
import { useChatState, useOpenPerson, useOpenSaved } from "./useChat";
import type { RavenMediaAdapterState } from "./useRavenMediaAdapter";
import type { NestEntryController } from "./useNestEntry";
import { usePendingActions } from "./usePendingActions";
import { useRoomJoin, type RoomJoin } from "./useRoomJoin";
import { nestView } from "./views/shared";

const isMac = typeof navigator !== "undefined" && /Macintosh|Mac OS X/i.test(navigator.userAgent);

interface Nickname {
  name: string;
  space: string;
}

type Entry = GoToTarget & (
  | { kind: "person"; person: ShellPerson; nicknames: Nickname[] }
  | { kind: "voice"; id: string; sub: string }
  | { kind: "text"; id: string; sub: string; count: number }
  | { kind: "space"; id: string; updatedAt: string }
  | { kind: "chat"; id: string; sub: string; count: number }
  | { kind: "saved" }
  | { kind: "stranger"; user: PublicUser }
  | { kind: "public"; result: TreeSearchResult }
);

/**
 * Go to: one field for people, rooms, spaces and chats. Enter opens what is picked, which only
 * looks; Ctrl+Enter (⌘ on macOS) joins a voice room. It is opened by Ctrl+K, by "/" outside a
 * text field, and by the sidebar's Go to.
 */
export function SidebarGoTo({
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
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Where focus was, to give it back when nothing was picked.
  const cameFrom = useRef<HTMLElement | null>(null);
  const picked = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const recent = useRecentViews(view);
  // Held here, which stays mounted: the entry ends a countdown after the dialog has gone,
  // and what happens then depends on where you are by that time.
  const join = useRoomJoin({ data, media, entry, chat, view, onNavigate });

  useEffect(() => {
    const show = (text?: string) => {
      if (!openRef.current) {
        cameFrom.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        picked.current = false;
      }
      setQuery(text ?? "");
      setOpen(true);
    };
    const onFocusSearch = (event: Event) => {
      const text = event instanceof CustomEvent ? (event.detail as { text?: unknown } | null)?.text : undefined;
      show(typeof text === "string" ? text : undefined);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      // Command K on macOS, where Control K is the text fields' "delete to end of line".
      const modifier = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      const commandK = event.key.toLowerCase() === "k" && modifier && !event.altKey;
      const slash = event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (!commandK && !slash) return;
      if (commandK && openRef.current) {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (openRef.current || document.querySelector('[role="dialog"]')) return;
      if (slash && isTypingTarget(event.target)) return;
      event.preventDefault();
      show();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener(FOCUS_SEARCH_EVENT, onFocusSearch);
    };
  }, []);

  const container = useFullscreenContainer();
  return (
    <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
      <DialogPrimitive.Portal container={container}>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 animate-fade-in bg-black/55" />
        <div className="ravenv1-scope pointer-events-none fixed inset-0 z-50 flex items-start justify-center px-4 pt-[9vh]">
          <DialogPrimitive.Content
            aria-describedby={undefined}
            onEscapeKeyDown={(event) => {
              // The first Escape empties the field; the next closes.
              if (!query) return;
              event.preventDefault();
              setQuery("");
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!picked.current) cameFrom.current?.focus();
            }}
            className="pointer-events-auto w-full max-w-[600px] animate-pop-in overflow-hidden rounded-panel bg-popover text-popover-foreground shadow-raised outline-none"
          >
            <DialogPrimitive.Title className="sr-only">Go to</DialogPrimitive.Title>
            <Palette
              data={data}
              chat={chat}
              join={join}
              recent={recent}
              query={query}
              onQuery={setQuery}
              onNavigate={onNavigate}
              onPicked={() => {
                picked.current = true;
                setOpen(false);
              }}
            />
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The last places you were, newest first, without the one you are on. Kept only while Raven runs. */
function useRecentViews(view: RavenView): string[] {
  const seen = useRef<string[]>([]);
  const current = viewKey(view);
  if (current && seen.current[0] !== current) seen.current = [current, ...seen.current.filter((key) => key !== current)].slice(0, 6);
  return seen.current.filter((key) => key !== current);
}

function viewKey(view: RavenView): string {
  if (view.kind === "nest" || view.kind === "waiting") return `room:${view.id}`;
  if (view.kind === "tree") return `space:${view.id}`;
  if (view.kind === "chat") return `chat:${view.id}`;
  if (view.kind === "user") return `person:${view.id}`;
  return "";
}

/** The open palette: its results are worked out only while it is on screen. */
function Palette({
  data,
  chat,
  join,
  recent,
  query,
  onQuery,
  onNavigate,
  onPicked,
}: {
  data: RavenShellData;
  chat: ChatStore | null;
  join: RoomJoin;
  recent: string[];
  query: string;
  onQuery: (query: string) => void;
  onNavigate: (view: RavenView) => void;
  onPicked: () => void;
}) {
  const state = useChatState(chat);
  const { open: openPerson } = useOpenPerson(chat, onNavigate);
  const saved = useOpenSaved(chat, onNavigate);
  const found = useServerSearch(data, query);
  const listId = useId();
  const [cursor, setCursor] = useState(0);
  const typed = query.trim();
  const { nestSingular, treeSingular, treePlural } = data.labels;

  const local = useMemo<Entry[]>(() => {
    const summaries = state ? Object.values(state.conversations).map((conversation) => conversation.summary) : [];
    const waiting = peopleWaiting(data.pending, summaries);
    const waitingPeople = new Set(waiting.flatMap((item) => (item.personId ? [item.personId] : [])));
    const dms = new Map(summaries.filter((item) => item.kind === "dm" && item.peer).map((item) => [item.peer!.id, item]));
    const nicknames = new Map<string, Nickname[]>();
    const usernames = new Map<string, string>();
    for (const details of Object.values(data.treeDetails)) {
      for (const member of details.members) {
        usernames.set(member.userId, member.username);
        if (member.nickname) nicknames.set(member.userId, [...(nicknames.get(member.userId) ?? []), { name: member.nickname, space: details.tree.name }]);
      }
    }

    const people = new Map<string, ShellPerson>(data.people.map((person) => [person.id, person]));
    // Someone you have a conversation with but no longer share anything with is still found.
    for (const [id, dm] of dms) {
      if (!people.has(id)) people.set(id, { ...strangerNamed(id, data.getPerson(id)?.name ?? dm.name), username: dm.peer!.username });
    }
    people.delete(data.user?.id ?? "");

    const entries: Entry[] = [...people.values()].map((person) => {
      const dm = dms.get(person.id);
      const known = nicknames.get(person.id) ?? [];
      const username = person.username ?? usernames.get(person.id);
      return {
        kind: "person",
        key: `person:${person.id}`,
        aliases: dm ? [`chat:${dm.id}`] : undefined,
        names: [person.name, ...known.map((item) => item.name), ...(username ? [username] : [])],
        waiting: waitingPeople.has(person.id),
        unread: (dm?.unreadCount ?? 0) > 0,
        lastAt: dm?.lastMessage ? dm.lastActivityMs : 0,
        person: { ...person, username },
        nicknames: known,
      };
    });

    for (const tree of data.trees) {
      entries.push({ kind: "space", key: `space:${tree.id}`, names: [tree.name], id: tree.id, updatedAt: tree.updatedAt });
      for (const room of spaceRooms(data, state, tree.id)) {
        if (room.kind === "voice") {
          entries.push({ kind: "voice", key: `room:${room.id}`, names: [room.name], also: [tree.name], live: roomCount(room.nest, data) > 0, id: room.id, sub: tree.name });
        } else {
          entries.push({ kind: "text", key: `chat:${room.id}`, names: [room.name], also: [tree.name], unread: room.conversation.unreadCount > 0, lastAt: room.conversation.lastActivityMs, id: room.id, sub: tree.name, count: room.conversation.unreadCount });
        }
      }
    }
    for (const nest of data.temporaryNests) {
      entries.push({ kind: "voice", key: `room:${nest.id}`, names: [nest.name], live: roomCount(nest, data) > 0, id: nest.id, sub: data.labels.temporaryNest });
    }
    for (const conversation of summaries) {
      const own = conversation.kind === "group" || conversation.kind === "raven";
      if (!own) continue;
      entries.push({
        kind: "chat",
        key: `chat:${conversation.id}`,
        names: [conversation.name],
        waiting: waiting.some((item) => item.conversation?.id === conversation.id),
        unread: conversation.unreadCount > 0,
        lastAt: conversation.lastActivityMs,
        id: conversation.id,
        sub: conversation.kind === "raven" ? "From Raven" : conversation.archived ? "Archived group" : "Group",
        count: conversation.unreadCount,
      });
    }
    if (chat && data.user) entries.push({ kind: "saved", key: "saved", aliases: saved.savedId ? [`chat:${saved.savedId}`] : undefined, names: ["Saved messages"] });
    return entries;
  }, [data, state, chat, saved.savedId]);

  const ranked = rankTargets(local, query, recent, typed ? 9 : 8);
  const listed = new Set(local.map((item) => item.key));
  const strangers: Entry[] = found.users
    .filter((user) => !listed.has(`person:${user.id}`) && user.id !== data.user?.id)
    .map((user) => ({ kind: "stranger", key: `person:${user.id}`, names: [displayNameFor(user)], user }));
  const publicSpaces: Entry[] = found.trees
    .filter((result) => !listed.has(`space:${result.tree.id}`))
    .map((result) => ({ kind: "public", key: `space:${result.tree.id}`, names: [result.tree.name], result }));
  const results = [...ranked, ...strangers, ...publicSpaces];
  const current = Math.min(cursor, Math.max(results.length - 1, 0));

  useEffect(() => setCursor(0), [query]);
  useEffect(() => {
    document.getElementById(`${listId}-${current}`)?.scrollIntoView({ block: "nearest" });
  }, [current, listId]);

  const pick = (item: Entry, joining = false) => {
    onPicked();
    if (item.kind === "voice") {
      const nest = data.getNest(item.id);
      if (!nest) return;
      if (joining && join.offer(nest) === "join") join.join(item.id);
      else onNavigate(nestView(nest));
    } else if (item.kind === "person") {
      // A friend or someone you have written with opens their conversation; anyone else, their profile.
      if (item.aliases || friendStanding(item.person.id, data).relationship === "friends") openPerson(item.person.id);
      else onNavigate({ kind: "user", id: item.person.id });
    } else if (item.kind === "stranger") {
      // Search says who someone is, not where they are.
      onNavigate({ kind: "user", id: item.user.id, person: strangerNamed(item.user.id, displayNameFor(item.user), item.user.username) });
    } else if (item.kind === "public") {
      onNavigate(item.result.accessState === "joined" && data.getTreeDetails(item.result.tree.id) ? { kind: "tree", id: item.result.tree.id } : { kind: "tree-preview", result: item.result });
    } else if (item.kind === "space") {
      onNavigate({ kind: "tree", id: item.id });
    } else if (item.kind === "saved") {
      saved.open();
    } else {
      onNavigate({ kind: "chat", id: item.id });
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    // Enter that only accepts a Persian or other input method's word is not a choice.
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((current + (event.key === "ArrowDown" ? 1 : results.length - 1)) % results.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(results[current], isMac ? event.metaKey : event.ctrlKey);
    }
  };

  const describe = (item: Entry): { leading: ReactNode; name: string; sub: string; strong?: boolean; end?: ReactNode } => {
    const here = item.key === results[current]?.key;
    switch (item.kind) {
      case "person": {
        const { person } = item;
        const nickname = typed && matchScore(person.name, typed) === null ? item.nicknames.find((entry) => matchScore(entry.name, typed) !== null) : undefined;
        const relationship = friendStanding(person.id, data).relationship;
        const words = person.presenceUnknown ? "" : personStatus(person, data) || statusCaption(person.status);
        const sub = nickname
          ? `Goes by ${nickname.name} in ${nickname.space}`
          : item.waiting ? "Wrote to you" : words || (person.username ? `@${person.username}` : "");
        return {
          leading: <PersonAvatar id={person.id} name={person.name} presence={person.presenceUnknown ? undefined : person.presence} surface="popover" className="h-7 w-7" />,
          name: person.name,
          sub,
          strong: item.waiting,
          end: typed && relationship !== "friends" && (here || relationship === "incoming_pending") ? <FriendAction userId={person.id} data={data} /> : null,
        };
      }
      case "voice": {
        const nest = data.getNest(item.id);
        const offer = nest ? join.offer(nest) : null;
        return {
          leading: <NestGlyph kind="voice" live={item.live} className={cn(item.live && "text-live")} />,
          name: item.names[0],
          sub: item.sub,
          strong: item.live,
          end: here || offer === "entering" ? <JoinButton name={item.names[0]} offer={offer} shown onJoin={() => { onPicked(); join.join(item.id); }} /> : null,
        };
      }
      case "text":
        return { leading: <NestGlyph kind="text" />, name: item.names[0], sub: item.sub, strong: item.unread, end: <UnreadCount count={item.count} /> };
      case "space":
        return { leading: <Avatar name={item.names[0]} src={api.treeAvatarUrl(item.id, item.updatedAt)} className="h-7 w-7 rounded-control" />, name: item.names[0], sub: treeSingular };
      case "chat": {
        const conversation = state?.conversations[item.id]?.summary;
        return {
          leading: conversation ? <ConversationAvatar conversation={conversation} className={cn("h-7 w-7", conversation.kind === "group" && "rounded-chip text-[10px]")} /> : null,
          name: item.names[0],
          sub: item.sub,
          strong: item.unread,
          end: <UnreadCount count={item.count} />,
        };
      }
      case "saved":
        return { leading: <SavedAvatar userId={data.user!.id} name={data.preferences.displayName || data.user!.username} className="h-7 w-7 text-[10px]" />, name: "Saved messages", sub: "Only you see these" };
      case "stranger":
        return {
          leading: <Avatar name={item.names[0]} person={item.user.id} src={api.userAvatarUrl(item.user.id)} className="h-7 w-7" />,
          name: item.names[0],
          sub: `@${item.user.username}`,
          end: <FriendAction userId={item.user.id} data={data} />,
        };
      case "public": {
        const { result } = item;
        const standing = result.accessState === "pending" ? "Request sent" : result.tree.joinPolicy === "free" ? "Open to join" : "Ask to join";
        return {
          leading: <Avatar name={item.names[0]} src={api.treeAvatarUrl(result.tree.id, result.tree.updatedAt)} className="h-7 w-7 rounded-control" />,
          name: item.names[0],
          sub: result.tree.description ? `${standing} · ${result.tree.description}` : standing,
        };
      }
    }
  };

  const heading = (index: number) => {
    if (strangers.length && index === ranked.length) return "Other people";
    if (publicSpaces.length && index === ranked.length + strangers.length) return `Public ${treePlural.toLowerCase()}`;
    return null;
  };

  return (
    <>
      <div className="flex h-14 items-center gap-3 px-4">
        <Search aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          dir="auto"
          value={query}
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={results.length ? `${listId}-${current}` : undefined}
          aria-label="Go to"
          placeholder={`${nestSingular}, person or ${treeSingular.toLowerCase()}`}
          onChange={(event) => onQuery(event.currentTarget.value)}
          onKeyDown={onKeyDown}
          // The field is the dialog's only stop, so its ring would only draw a box in a box.
          // Persian reads right to left but starts where the results do.
          className="h-full min-w-0 flex-1 bg-transparent text-left text-title-sm text-foreground outline-none placeholder:text-subtle focus-visible:outline-none"
        />
      </div>
      <div id={listId} role="listbox" aria-label="Results" className="max-h-[min(430px,56vh)] overflow-y-auto border-t border-border p-1.5">
        {results.map((item, index) => {
          const { leading, name, sub, strong, end } = describe(item);
          const label = heading(index);
          return (
            <div key={`${item.kind}:${item.key}`} role="presentation">
              {label ? <div role="presentation" className="px-2.5 pb-1 pt-2.5 text-caption font-medium text-subtle">{label}</div> : null}
              <div
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === current}
                onMouseMove={() => setCursor(index)}
                // Keep the caret in the field while pointing.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(item)}
                className={cn("flex h-[50px] items-center gap-2.5 rounded-control px-2.5", index === current && "bg-accent")}
              >
                <span className="flex h-7 w-7 shrink-0 items-center justify-center text-muted-foreground">{leading}</span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <bdi dir="auto" className={cn("truncate text-left text-body", strong && "font-semibold")}>{name}</bdi>
                  {sub ? <bdi dir="auto" className="truncate text-left text-caption text-subtle">{sub}</bdi> : null}
                </span>
                {end ? <span className="flex shrink-0 items-center gap-1" onClick={(event) => event.stopPropagation()}>{end}</span> : null}
              </div>
            </div>
          );
        })}
        {!results.length ? (
          <p className="px-2.5 py-3 text-small text-muted-foreground">
            {found.searching ? "Searching…" : typed ? <>Nothing here is called “<bdi>{typed}</bdi>”.</> : "Nothing to go to yet."}
          </p>
        ) : null}
      </div>
      <p className="border-t border-border px-4 py-2 text-caption text-subtle">
        Enter opens it. {isMac ? "⌘" : "Ctrl"} Enter joins a voice {nestSingular.toLowerCase()}.
      </p>
    </>
  );
}

/** People and public spaces the server knows, for what is typed. */
function useServerSearch(data: RavenShellData, query: string) {
  const [result, setResult] = useState<{ query: string; users: PublicUser[]; trees: TreeSearchResult[] }>({ query: "", users: [], trees: [] });
  const [searching, setSearching] = useState(false);
  const typed = query.trim();
  const ready = typed.length >= 2;
  const { searchUsers, searchTrees } = data;

  useEffect(() => {
    if (!ready) {
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      Promise.all([searchUsers(typed), searchTrees(typed)])
        .then(([users, trees]) => {
          if (!cancelled) setResult({ query: typed, users, trees });
        })
        .catch(() => {
          if (!cancelled) setResult({ query: typed, users: [], trees: [] });
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [typed, ready, searchTrees, searchUsers]);

  // Answers to what was typed a moment ago are not shown under what is typed now.
  const current = ready && result.query === typed;
  return { users: current ? result.users : [], trees: current ? result.trees : [], searching };
}

/** Where a friendship stands, and the one thing to do about it. */
function FriendAction({ userId, data }: { userId: string; data: RavenShellData }) {
  const actions = usePendingActions();
  // The row was fetched when the search ran; what can be done now comes from live data.
  const { relationship, requestId } = friendStanding(userId, data);
  const busy = actions.isPending(userId);
  if (relationship === "self" || relationship === "friends") return <span className="px-1 text-caption text-subtle">{relationship === "self" ? "You" : "Friend"}</span>;
  if (relationship === "incoming_pending" && requestId) {
    return (
      <>
        <IconAction label="Accept friend request" disabled={busy} onClick={() => actions.run(userId, () => data.acceptFriendRequest(requestId))}>
          <Check className="h-4 w-4" />
        </IconAction>
        <IconAction label="Decline friend request" disabled={busy} onClick={() => actions.run(userId, () => data.declineFriendRequest(requestId))}>
          <X className="h-4 w-4" />
        </IconAction>
      </>
    );
  }
  if (relationship === "outgoing_pending" && requestId) {
    return (
      <IconAction label="Cancel friend request" disabled={busy} onClick={() => actions.run(userId, () => data.cancelFriendRequest(requestId))}>
        <UserMinus className="h-4 w-4" />
      </IconAction>
    );
  }
  return (
    <IconAction label="Send friend request" disabled={busy} onClick={() => actions.run(userId, () => data.sendFriendRequest(userId))}>
      <UserPlus className="h-4 w-4" />
    </IconAction>
  );
}

function IconAction({ children, label, disabled, onClick }: { children: ReactNode; label: string; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      tabIndex={-1}
      disabled={disabled}
      onClick={onClick}
      className="flex h-7 w-7 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground disabled:pointer-events-none disabled:opacity-45"
    >
      {children}
    </button>
  );
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true'], [role='textbox']"));
}
