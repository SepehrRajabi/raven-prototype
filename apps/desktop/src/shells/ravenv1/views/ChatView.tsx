import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { Archive, ArchiveRestore, Bell, BellOff, Eraser, Hand, LogIn, LogOut, MoreHorizontal, Paperclip, Pencil, Trash2, Users } from "lucide-react";
import { GroupPeopleDialog, RenameDialog } from "@/components/chat/ChatDialogs";
import { ForwardDialog } from "@/components/chat/ForwardDialog";
import { PollDialog } from "@/components/chat/PollDialog";
import { SelectionBar } from "@/components/chat/SelectionBar";
import { ImageViewer } from "@/components/chat/ImageViewer";
import { ChatFoot, ChatPane } from "@/components/chat/ChatPane";
import { Composer } from "@/components/chat/Composer";
import { ConversationAvatar, SystemBadge } from "@/components/chat/ConversationRow";
import { MessageList, type MessageListHandle } from "@/components/chat/MessageList";
import { PinnedMessagesButton } from "@/components/chat/PinnedMessages";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { failureText } from "@/lib/chat/errors";
import { notifies } from "@/lib/chat/notify";
import { pinLimits } from "@/lib/chat/pins";
import { canSelect, clickSelection, selectionAfterKey, startSelection, type MessageSelection } from "@/lib/chat/selection";
import { canShow, isLibraryMessage, pollLimits, reactionLimits, summaryOf } from "@/lib/chat/attachments";
import { dropIntoTray } from "@/lib/chat/composerTray";
import { useSendLimits } from "@/lib/files/useFiles";
import { copyWarning, deleteForEveryoneText, DOWNLOADS_STAY } from "@/lib/files/warnings";
import { dropsClaimed } from "@/lib/library/dropTarget";
import { libraryCapabilities, type LibraryItem } from "@/lib/library/types";
import { RoomMeta } from "@/components/RoomLabels";
import { useShowRoomLabels } from "@/lib/roomLabelPreference";
import { RoomAccessNote } from "@/components/RoomAccessNote";
import { accessOfRoom, accessUntil, boundaryLine, labelsOfRoom } from "@/lib/roomAccessView";
import { useNow } from "../useNow";
import { excerptOf, textNestsOfTree } from "@/lib/chat/reducer";
import type { MentionCandidate, MentionResolver, MentionTarget } from "@/lib/chat/mentions";
import type { ChatStore } from "@/lib/chat/store";
import type { ChatAttachment, ChatMember, ChatMessage, ChatPollDraft, ChatState, ConversationState, PreparedAttachment } from "@/lib/chat/types";
import { cn } from "@/lib/utils";
import { EmptyState, PersonAvatar, PresenceLine } from "../atoms";
import { personNestAction, personStatus } from "../people";
import { displayNameFor, PRESENCE, type RavenShellData, type RavenView, type ShellPerson } from "../state";
import type { NestEntryController } from "../useNestEntry";
import { useProfileKnock } from "../useProfileKnock";
import { useRoomJoin } from "../useRoomJoin";
import type { RavenMediaAdapterState } from "../useRavenMediaAdapter";
import { useChatSelector, useConversation, useWindowActive } from "../useChat";
import { ViewHeader } from "./shared";
import { PortsControl } from "@/components/workshop/PortsPanel";

type Confirmation =
  | { kind: "remove-message"; message: ChatMessage }
  | { kind: "delete-message"; message: ChatMessage }
  | { kind: "clear" }
  | { kind: "leave" }
  | { kind: "delete" }
  | { kind: "remove-member"; member: ChatMember };

/** This many conversations stay drawn, so going back to one shows it at once, where it was left. */
const KEPT_CHATS = 8;

interface ChatViewProps {
  conversationId: string;
  /** The seq of a message to open at. */
  at?: number;
  chat: ChatStore | null;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  onNavigate: (view: RavenView) => void;
  onBack: () => void;
  /** Read beside a call, in a narrow panel. */
  beside?: boolean;
}

/** One conversation: a direct message, a group, or a text nest. */
export function ChatView(props: ChatViewProps) {
  const { conversationId, chat, onNavigate } = props;
  const conversation = useConversation(chat, conversationId);
  const listLoaded = useChatSelector(chat, (state) => state.listLoaded, false);

  useEffect(() => {
    if (!chat) return;
    void chat.openConversation(conversationId);
    return () => chat.closeConversation(conversationId);
  }, [chat, conversationId]);

  const known = Boolean(conversation);
  const [kept, setKept] = useState<{ chat: ChatStore | null; ids: string[] }>({ chat, ids: [] });
  const ids = kept.chat === chat ? kept.ids : [];
  if (known && ids[ids.length - 1] !== conversationId) {
    // The last one is the one on screen; the first is the one left longest ago.
    setKept({ chat, ids: [...ids.filter((id) => id !== conversationId), conversationId].slice(-KEPT_CHATS) });
  }

  if (!chat) {
    return (
      <Unavailable title="Messages aren’t available here" text="The server you are connected to does not have text chat." onNavigate={onNavigate} />
    );
  }
  if (!known && !listLoaded) {
    return <div className="flex min-h-0 flex-1 items-center justify-center text-small text-muted-foreground" role="status">Loading…</div>;
  }
  if (!known) {
    return (
      <Unavailable title="This conversation isn’t available" text="It may have been deleted, or you may no longer be part of it." onNavigate={onNavigate} />
    );
  }
  return (
    <div className="relative min-h-0 flex-1 overflow-hidden">
      {/* In a fixed order, so changing which one shows never moves a list in the page. */}
      {[...ids].sort().map((id) => <KeptChat key={id} {...props} conversationId={id} chat={chat} active={id === conversationId} />)}
    </div>
  );
}

/**
 * The state while the conversation is on screen; the last state seen while it is not. A
 * conversation kept in the background is not drawn again for what happens elsewhere.
 */
function useHeldState<T>(chat: ChatStore, active: boolean, select: (state: ChatState) => T): T {
  const held = useRef<{ value: T } | null>(null);
  const subscribe = useCallback((listener: () => void) => (active ? chat.subscribe(listener) : () => undefined), [chat, active]);
  return useSyncExternalStore(subscribe, () => {
    if (active || !held.current) held.current = { value: select(chat.getState()) };
    return held.current.value;
  });
}

type KeptChatProps = Omit<ChatViewProps, "chat"> & { chat: ChatStore; active: boolean };

/** A conversation that stays as it was left while another one is on screen. */
const KeptChat = memo(function KeptChat(props: KeptChatProps) {
  const { conversationId, chat, active } = props;
  const live = useHeldState(chat, active, (state) => state.conversations[conversationId]);
  // The store lets go of messages nobody has open. What was drawn stays until they are back.
  const drawn = useRef<ConversationState | undefined>(undefined);
  const reading = useRef<number | null>(null);
  const wasActive = useRef(false);
  const waiting = Boolean(live && !live.loaded && drawn.current);
  // Someone reading further back than the newest page is brought back to that part.
  const elsewhere = Boolean(live?.loaded && drawn.current && reading.current !== null && !live.messages.some((message) => message.seq === reading.current));
  if (live && !waiting && !elsewhere) drawn.current = live;
  useEffect(() => {
    if (!active || !elsewhere || reading.current === null) return;
    const seq = reading.current;
    let current = true;
    void chat.jumpTo(conversationId, seq).finally(() => {
      // It may be gone. Then the newest messages are what there is to show.
      if (current && !chat.getState().conversations[conversationId]?.messages.some((message) => message.seq === seq)) reading.current = null;
    });
    return () => {
      current = false;
    };
  }, [active, chat, conversationId, elsewhere]);
  useEffect(() => {
    // The place matters only for the way back; from then on the person moves freely.
    if (active && !waiting && !elsewhere) reading.current = null;
    wasActive.current = active;
  }, [active, waiting, elsewhere]);
  const onLeave = useCallback((seq: number | null) => {
    reading.current = seq;
  }, []);

  if (!drawn.current) return null;
  return (
    <div
      // Out of sight rather than taken out of layout: the list keeps its scroll position,
      // and what is outside the clip plays no GIFs and loads no pictures.
      className={cn("absolute inset-0 flex flex-col", !active && "invisible -translate-x-[200vw]")}
      inert={!active}
      aria-hidden={!active || undefined}
    >
      <OpenConversation {...props} conversation={drawn.current} onLeave={onLeave} />
    </div>
  );
}, (before, after) => !before.active && !after.active);

function Unavailable({ title, text, onNavigate }: { title: string; text: string; onNavigate: (view: RavenView) => void }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center">
      <EmptyState title={title} text={text}>
        <Button variant="secondary" onClick={() => onNavigate({ kind: "home" })}>Go home</Button>
      </EmptyState>
    </div>
  );
}

function OpenConversation({
  conversation,
  active,
  at,
  chat,
  data,
  media,
  entry,
  onNavigate,
  onBack,
  beside,
  onLeave,
}: KeptChatProps & {
  conversation: ConversationState;
  /** Another conversation takes the screen: the seq being read, or null at the end. */
  onLeave: (seq: number | null) => void;
}) {
  const { summary } = conversation;
  const id = summary.id;
  const me = data.user?.id ?? "";
  const windowActive = useWindowActive() && active;
  const connection = useChatSelector(chat, (state) => state.connection, "connecting");
  const sharesReadStatus = useChatSelector(chat, (state) => state.settings.readDm, true);
  const list = useRef<MessageListHandle>(null);

  // Opened at a message: go there once the list has something to show.
  const loaded = conversation.loaded;
  useEffect(() => {
    if (at === undefined || !loaded || !active) return;
    const frame = requestAnimationFrame(() => list.current?.goTo(at));
    return () => cancelAnimationFrame(frame);
  }, [at, loaded, active]);

  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [confirming, setConfirming] = useState<Confirmation | null>(null);
  const [working, setWorking] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [viewing, setViewing] = useState<{ messageId: string; attachmentId: string } | null>(null);
  // Lives here and not in the list because its bar takes the composer's place. The view is
  // keyed by conversation, so opening another one clears it.
  const [selection, setSelection] = useState<MessageSelection | null>(null);
  const [forwarding, setForwarding] = useState<string[] | null>(null);
  const [writingPoll, setWritingPoll] = useState(false);
  const [dropping, setDropping] = useState(false);
  const limits = useSendLimits(data);
  // What was open over this conversation does not wait for it to come back.
  useEffect(() => {
    if (active) return;
    setSelection(null);
    setForwarding(null);
    setViewing(null);
    setConfirming(null);
    setPeopleOpen(false);
    setRenameOpen(false);
    setWritingPoll(false);
  }, [active]);
  // Things can be dropped only where something can be sent, and not while editing a message.
  const takesDrops = active && summary.canSend && limits && !editing ? limits : null;
  const libraryCaps = useMemo(() => libraryCapabilities(data.serverProperties.properties), [data.serverProperties.properties]);
  const library = useMemo(() => (libraryCaps && summary.canSend && me ? { userId: me, inSpace: Boolean(summary.treeId), capabilities: libraryCaps } : null), [libraryCaps, summary.canSend, me, summary.treeId]);

  // Files dragged over the window. Only the conversation on screen listens, so a drop
  // lands nowhere else.
  useEffect(() => {
    if (!takesDrops) return;
    let stop: (() => void) | null = null;
    let live = true;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const { payload } = event;
        if (payload.type === "enter") setDropping(payload.paths.length > 0);
        else if (payload.type === "leave") setDropping(false);
        else if (payload.type === "drop") {
          setDropping(false);
          // The open GIF and sticker picker takes the files instead.
          if (dropsClaimed()) return;
          void dropIntoTray(id, payload.paths, takesDrops);
        }
      })
      .then((unlisten) => {
        if (live) stop = unlisten;
        else unlisten();
      }, () => undefined);
    return () => {
      live = false;
      stop?.();
      setDropping(false);
    };
  }, [id, takesDrops]);
  // The list does not carry who is in a group; fetch that when the group is opened.
  const needsMembers = summary.kind === "group" && conversation.members.length === 0;
  useEffect(() => {
    if (needsMembers) chat.refreshConversation(id);
  }, [chat, id, needsMembers]);

  const peer = summary.kind === "dm" && summary.peer ? data.getPerson(summary.peer.id) : undefined;
  // A direct message is titled with who they are now; the name saved with the
  // conversation can be older than a display-name change.
  const name = peer?.name ?? summary.name;
  const tree = summary.treeId ? data.getTree(summary.treeId) : undefined;
  // Who and what a message here can mention, and how a mention is drawn. Nests come from
  // this conversation's own tree only; anything else reads as unknown.
  const chatState = useHeldState(chat, active, (state) => state);
  const treeDetails = summary.treeId ? data.getTreeDetails(summary.treeId) : undefined;
  // The labels and your access come with the tree's layout, fetched the first time it is needed.
  const treeId = summary.treeId ?? "";
  const layout = treeId ? chatState?.layouts[treeId] : undefined;
  const hasLayout = Boolean(layout);
  useEffect(() => {
    if (treeId && !hasLayout) void chat.loadLayout(treeId).catch(() => undefined);
  }, [chat, hasLayout, treeId]);
  const now = useNow();
  const access = summary.kind === "nest" ? accessOfRoom(layout, "text", id, summary.access) : undefined;
  const showLabels = useShowRoomLabels();
  const labels = summary.kind === "nest" && showLabels ? labelsOfRoom(layout, "text", id) : [];
  const people = useMemo(() => {
    if (summary.kind === "nest") {
      return (treeDetails?.members ?? []).filter((member) => member.state === "joined").map((member) => ({ id: member.userId, username: member.username, name: displayNameFor(member) }));
    }
    if (summary.kind === "dm") {
      const both = [summary.peer, data.user ? { id: data.user.id, username: data.user.username, displayName: data.preferences.displayName } : undefined];
      return both.filter((person): person is NonNullable<typeof person> => Boolean(person)).map((person) => ({ id: person.id, username: person.username, name: displayNameFor(person) }));
    }
    return conversation.members.map((member) => ({ id: member.id, username: member.username, name: displayNameFor(member) }));
  }, [summary.kind, summary.peer, treeDetails, conversation.members, data.user, data.preferences.displayName]);
  const voiceNests = useMemo(() => (summary.kind === "nest" && treeDetails ? [...treeDetails.activeNests, ...treeDetails.inactiveNests] : []), [summary.kind, treeDetails]);
  const textNests = useMemo(() => (summary.kind === "nest" && summary.treeId && chatState ? textNestsOfTree(chatState, summary.treeId).map((nest) => nest.summary) : []), [summary.kind, summary.treeId, chatState]);
  const mentionResolver = useMemo<MentionResolver>(() => {
    const byId = new Map(people.map((person) => [person.id, person]));
    return {
      nestSingular: data.labels.nestSingular,
      person: (personId) => {
        const known = byId.get(personId);
        if (!known) return null;
        const shell = data.getPerson(personId);
        return { name: shell?.name ?? known.name, username: known.username, presence: shell && !shell.presenceUnknown ? shell.presence : undefined };
      },
      nest: (target, nestId) => {
        if (target === "text") {
          const text = textNests.find((nest) => nest.id === nestId);
          return text ? { name: text.name, kind: "text", people: [] } : null;
        }
        const voice = voiceNests.find((nest) => nest.id === nestId);
        if (!voice) return null;
        const live = data.activeNests.find((nest) => nest.id === nestId);
        return { name: voice.name, kind: "voice", people: (live?.currentParticipants ?? []).map((participant) => ({ id: participant.userId, name: displayNameFor(participant) })) };
      },
    };
  }, [people, textNests, voiceNests, data]);
  // Saved messages has nobody to mention.
  const mentionCandidates = useMemo<MentionCandidate[]>(() => summary.kind === "saved" ? [] : [
    ...people.filter((person) => person.id !== me).map((person) => ({ target: "user" as const, id: person.id, name: person.name, username: person.username })),
    ...voiceNests.map((nest) => ({ target: "nest" as const, id: nest.id, name: nest.name })),
    ...textNests.filter((nest) => nest.id !== id).map((nest) => ({ target: "text" as const, id: nest.id, name: nest.name })),
  ], [summary.kind, people, voiceNests, textNests, me, id]);
  const mentions = useMemo(() => ({
    resolve: mentionResolver,
    me,
    onOpen: (target: MentionTarget, targetId: string) => onNavigate(target === "user" ? { kind: "user", id: targetId } : target === "nest" ? { kind: "nest", id: targetId } : { kind: "chat", id: targetId }),
  }), [mentionResolver, me, onNavigate]);
  const friends = useMemo(() => data.friends.map((friend) => ({ id: friend.userId, name: friend.displayName || friend.username })), [data.friends]);

  // A failure is said once, off to the side. The conversation stays as it was.
  const report = useCallback((fallback: string) => (failure: unknown) => {
    toast({ title: failureText(failure, fallback), tone: "error" });
  }, []);

  const startReply = useCallback((message: ChatMessage) => {
    setEditing(null);
    setReplyingTo(message);
  }, []);
  const startEdit = useCallback((message: ChatMessage) => {
    setReplyingTo(null);
    setEditing(message);
  }, []);
  const askRemove = useCallback((message: ChatMessage) => setConfirming({ kind: "remove-message", message }), []);
  const askDelete = useCallback((message: ChatMessage) => setConfirming({ kind: "delete-message", message }), []);

  const saveMessage = useCallback((message: ChatMessage) => {
    void chat.saveMessage(message.id).then(({ conversationId, copy, already }) => {
      toast({
        title: already ? "Already in Saved messages" : "Added to Saved messages",
        description: copyWarning([message], me) ?? undefined,
        action: { label: "Open", onClick: () => onNavigate({ kind: "chat", id: conversationId, at: copy?.seq }) },
      });
    }, report("Couldn’t add that to Saved messages."));
  }, [chat, me, onNavigate, report]);
  const openFileSettings = useCallback(() => onNavigate({ kind: "settings", section: "files" }), [onNavigate]);
  const openSource = useCallback((conversationId: string, seq: number) => onNavigate({ kind: "chat", id: conversationId, at: seq }), [onNavigate]);

  const selecting = selection !== null;
  useEffect(() => {
    if (!selecting || forwarding || !active) return;
    const onKey = (event: KeyboardEvent) => setSelection((current) => selectionAfterKey(current, event.key));
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selecting, forwarding, active]);
  const forwardOne = useCallback((message: ChatMessage) => setForwarding([message.id]), []);
  // Stable, so the list's rows are not all drawn again on every change in the shell.
  const openPerson = useCallback((userId: string) => onNavigate({ kind: "user", id: userId }), [onNavigate]);
  const openSpace = useCallback((treeId: string) => onNavigate({ kind: "tree", id: treeId }), [onNavigate]);
  const limitsForReactions = useMemo(() => reactionLimits(data.serverProperties.properties), [data.serverProperties.properties]);
  // Pins live only in a space's text rooms, and only on a server that has them.
  const pinsHere = summary.kind === "nest" && pinLimits(data.serverProperties.properties) !== null;
  const loadPins = useCallback(() => void chat.loadPins(id), [chat, id]);
  const goToPinned = useCallback((message: ChatMessage) => list.current?.goTo(message.seq), []);
  const unpin = useCallback((message: ChatMessage) => chat.setPinned(id, message.id, false), [chat, id]);
  const membersCanPin = useCallback((on: boolean) => chat.setMembersCanPin(id, on), [chat, id]);
  const startSelecting = useCallback((message: ChatMessage) => {
    setReplyingTo(null);
    setEditing(null);
    setSelection(startSelection(message.id));
  }, []);
  const toggleSelected = useCallback((message: ChatMessage, shift: boolean, order: string[]) => {
    setSelection((current) => (current ? clickSelection(current, message.id, shift, order) : current));
  }, []);
  // Something chosen may have been deleted since. It can no longer be sent anywhere.
  const chosenIds = () => [...(selection?.ids ?? [])].filter((chosen) => {
    const message = conversation.messages.find((each) => each.id === chosen);
    return !message || canSelect(message);
  });
  const saveChosen = () => {
    const chosen = chosenIds();
    const warning = copyWarning(chosen.map((each) => conversation.messages.find((message) => message.id === each)), me);
    void chat.saveMessages(chosen).then(({ conversationId, copy, already }) => {
      setSelection(null);
      toast({
        title: already ? "Already in Saved messages" : "Added to Saved messages",
        description: warning ?? undefined,
        action: { label: "Open", onClick: () => onNavigate({ kind: "chat", id: conversationId, at: copy?.seq }) },
      });
    }, report("Couldn’t add those to Saved messages."));
  };

  const openImage = useCallback((message: ChatMessage, attachment: ChatAttachment) => setViewing({ messageId: message.id, attachmentId: attachment.id }), []);

  // The viewer follows the message as it is now: deleting it closes the viewer.
  const viewedMessage = viewing ? conversation.messages.find((message) => message.id === viewing.messageId) : undefined;
  const viewedImages = viewedMessage && !viewedMessage.deletedAt ? (viewedMessage.attachments ?? []).filter((attachment) => attachment.kind === "image" && canShow(attachment)) : [];
  const viewedIndex = viewing ? viewedImages.findIndex((attachment) => attachment.id === viewing.attachmentId) : -1;

  const send = (body: string, attachments: PreparedAttachment[]) => {
    const reply = replyingTo;
    chat.send(id, body, reply ? { id: reply.id, seq: reply.seq, senderId: reply.senderId, senderName: reply.senderName, excerpt: excerptOf(reply.body), attachments: summaryOf(reply) } : undefined, attachments);
    setReplyingTo(null);
    list.current?.scrollToLatest();
  };

  const sendLibrary = (item: LibraryItem) => {
    const reply = replyingTo;
    chat.sendLibrary(
      id,
      { itemId: item.id, kind: item.kind, format: item.format, assetId: item.assetId, variants: item.variants, width: item.width, height: item.height, title: item.title || undefined },
      reply ? { id: reply.id, seq: reply.seq, senderId: reply.senderId, senderName: reply.senderName, excerpt: excerptOf(reply.body), attachments: summaryOf(reply) } : undefined,
    );
    setReplyingTo(null);
    list.current?.scrollToLatest();
  };

  // Polls, when the server has them; not in Saved messages, where nobody else would answer.
  const polls = useMemo(() => (summary.kind === "saved" ? null : pollLimits(data.serverProperties.properties)), [summary.kind, data.serverProperties.properties]);
  const sendPoll = async (poll: ChatPollDraft) => {
    const reply = replyingTo;
    await chat.sendPoll(id, poll, reply ? { id: reply.id, seq: reply.seq, senderId: reply.senderId, senderName: reply.senderName, excerpt: excerptOf(reply.body), attachments: summaryOf(reply) } : undefined);
    setReplyingTo(null);
    list.current?.scrollToLatest();
  };

  const editLast = () => {
    const mine = [...conversation.messages].reverse().find((message) => message.senderId === me && message.kind === "text" && !message.deletedAt && !message.origin && !isLibraryMessage(message));
    if (mine && summary.canSend) startEdit(mine);
  };

  const confirm = async () => {
    if (!confirming) return;
    setWorking(true);
    try {
      switch (confirming.kind) {
        case "remove-message":
          await chat.deleteForMe(id, confirming.message.id);
          break;
        case "delete-message":
          await chat.deleteForEveryone(id, confirming.message.id);
          break;
        case "remove-member":
          await chat.removeMember(id, confirming.member.id);
          break;
        case "clear":
          await chat.clear(id);
          if (summary.kind === "dm") onBack();
          break;
        case "leave":
          await chat.leave(id);
          onBack();
          break;
        case "delete":
          await chat.deleteConversation(id);
          onBack();
          break;
      }
      setConfirming(null);
    } catch (failure) {
      report("That didn’t work. Nothing was changed.")(failure);
    } finally {
      setWorking(false);
    }
  };

  // Their presence and status, as in the sidebar. "Around" needs no words there, but here
  // the line would otherwise be empty, so it is said.
  const status = peer && !peer.presenceUnknown
    ? <PresenceLine words={personStatus(peer, data) ?? PRESENCE[peer.presence].label} status={peer.status} />
    : null;
  const subtitle: ReactNode = connection === "offline"
    ? <span className="text-warning">Reconnecting… Messages you send will go when Raven is back online.</span>
    : summary.kind === "dm"
      ? status
      : summary.kind === "saved" || summary.kind === "raven"
        ? undefined
        : summary.kind === "group"
        ? `${summary.memberCount} ${summary.memberCount === 1 ? "person" : "people"}`
        : [tree?.name, boundaryLine(access), access?.level === "full" ? accessUntil(access, now) : "", summary.topic].filter(Boolean).join(" · ") || undefined;

  const intro = summary.kind === "dm"
    ? `Messages here are between you and ${name}.${summary.peerReadSeq !== undefined && sharesReadStatus && !summary.peerDeleted ?" You can each see when the other has read them; Settings › Messages turns that off." : ""}`
    : summary.kind === "raven"
      ? "Messages from Raven and your server’s admin arrive here."
    : summary.kind === "saved"
      ? "Only you can see this. Keep notes here, or add messages from any conversation."
      : summary.kind === "group"
      ? "Only people in this group can read it. Anyone added later sees messages from then on."
      : access?.limited
      ? `The owner of ${tree?.name ?? "this place"} chooses who can read and write here.`
      : access?.level === "view"
      ? `Members of ${tree?.name ?? "this place"} can write here. You can read.`
      : `Everyone in ${tree?.name ?? "this place"} can read and write here.`;

  const confirmation = confirming ? describeConfirmation(confirming, name, summary.kind) : null;

  return (
    <>
      <ViewHeader
        leading={
          peer && summary.peer ? (
            <PersonAvatar id={summary.peer.id} name={name} presence={peer.presence} className="h-9 w-9" />
          ) : (
            <ConversationAvatar conversation={summary} me={me} className="h-9 w-9" />
          )
        }
        title={name}
        badge={
          summary.kind === "raven" ? (
            <SystemBadge />
          ) : access?.level === "view" || labels.length ? (
            <RoomMeta access={access} kind="text" labels={labels} focusable className="max-w-[50%] shrink-0" />
          ) : undefined
        }
        subtitle={subtitle}
        titleLink={summary.kind === "dm" && summary.peer ? { label: `Open ${name}’s profile`, onOpen: () => onNavigate({ kind: "user", id: summary.peer!.id }) } : undefined}
        actions={
          <>
            {summary.kind === "nest" ? (
              <PortsControl
                placeKind="room"
                placeId={id}
                userId={data.user?.id}
                people={(summary.treeId ? data.getTreeDetails(summary.treeId)?.members ?? [] : [])
                  .filter((member) => member.userId !== data.user?.id && member.state === "joined")
                  .map((member) => ({ id: member.userId, name: displayNameFor(member) }))}
              />
            ) : null}
            {pinsHere ? (
              <PinnedMessagesButton
                pins={conversation.pins}
                me={me}
                canPin={Boolean(summary.canPin)}
                canManage={summary.canManage}
                canWrite={summary.canSend}
                membersCanPin={Boolean(summary.membersCanPin)}
                onMembersCanPin={summary.canManage ? membersCanPin : undefined}
                nest={data.labels.nestSingular.toLowerCase()}
                resolve={mentionResolver}
                onLoad={loadPins}
                onGo={goToPinned}
                onUnpin={unpin}
              />
            ) : null}
            {peer ? <PersonActions person={peer} conversationId={conversation.summary.id} chat={chat} data={data} media={media} entry={entry} onNavigate={onNavigate} /> : null}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon-sm" variant="ghost" aria-label={`More for ${name}`}>
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {summary.kind === "group" ? (
                  <DropdownMenuItem onSelect={() => setPeopleOpen(true)}>
                    <Users className="text-muted-foreground" />
                    People
                  </DropdownMenuItem>
                ) : null}
                {summary.kind !== "dm" && summary.canManage ? (
                  <DropdownMenuItem onSelect={() => setRenameOpen(true)}>
                    <Pencil className="text-muted-foreground" />
                    Rename
                  </DropdownMenuItem>
                ) : null}
                {summary.kind !== "nest" && summary.kind !== "saved" ? (
                  <DropdownMenuItem onSelect={() => void chat.setArchived(id, !summary.archived).catch(report("Couldn’t change that."))}>
                    {summary.archived ? <ArchiveRestore className="text-muted-foreground" /> : <Archive className="text-muted-foreground" />}
                    {summary.archived ? "Move out of archive" : "Archive"}
                  </DropdownMenuItem>
                ) : null}
                {summary.kind !== "saved" && (data.serverProperties.properties?.chat as { notifications?: boolean } | undefined)?.notifications === true ? (
                  <DropdownMenuItem onSelect={() => void chat.setNotify(id, !notifies(summary.kind, summary.notify)).catch(report("Couldn’t change that."))}>
                    {notifies(summary.kind, summary.notify) ? <BellOff className="text-muted-foreground" /> : <Bell className="text-muted-foreground" />}
                    {notifies(summary.kind, summary.notify) ? "Mute notifications" : "Turn on notifications"}
                  </DropdownMenuItem>
                ) : null}
                {summary.kind !== "saved" ? <DropdownMenuSeparator /> : null}
                <DropdownMenuItem onSelect={() => setConfirming({ kind: "clear" })}>
                  <Eraser className="text-muted-foreground" />
                  Clear for me
                </DropdownMenuItem>
                {summary.kind === "group" ? (
                  <DropdownMenuItem onSelect={() => setConfirming({ kind: "leave" })}>
                    <LogOut className="text-muted-foreground" />
                    Leave group
                  </DropdownMenuItem>
                ) : null}
                {summary.kind !== "dm" && summary.canManage ? (
                  <DropdownMenuItem destructive onSelect={() => setConfirming({ kind: "delete" })}>
                    <Trash2 />
                    Delete for everyone
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      <ChatPane active={active}>
        <MessageList
          ref={list}
          active={active}
          onLeave={onLeave}
          store={chat}
          reactionLimits={limitsForReactions}
          conversation={conversation}
          me={me}
          windowActive={windowActive}
          intro={intro}
          onReply={startReply}
          onEdit={startEdit}
          onRemoveForMe={askRemove}
          onDeleteForEveryone={askDelete}
          onOpenImage={openImage}
          onOpenPerson={openPerson}
          onOpenSpace={openSpace}
          onSave={summary.kind === "saved" ? undefined : saveMessage}
          onOpenSource={openSource}
          onForward={forwardOne}
          onStartSelecting={startSelecting}
          selection={selection}
          onToggleSelected={toggleSelected}
          mentions={mentions}
          pins={pinsHere}
        />

        <ChatFoot>
          {selection ? (
            <SelectionBar
              count={selection.ids.size}
              onForward={() => setForwarding(chosenIds())}
              onSave={summary.kind === "saved" ? undefined : saveChosen}
              onCancel={() => setSelection(null)}
            />
          ) : summary.kind === "raven" ? (
            <p className="mx-auto w-full max-w-3xl shrink-0 px-[var(--chat-gutter,24px)] pb-5 text-center text-small text-muted-foreground">
              {"Raven can't read replies. Messages here come from Raven and your server's admin."}
            </p>
          ) : summary.canSend ? (
            <Composer
              conversationId={id}
              active={active}
              brief={beside}
              name={summary.kind === "saved" ? "yourself" : name}
              replyingTo={replyingTo}
              editing={editing}
              onCancelReply={() => setReplyingTo(null)}
              onCancelEdit={() => setEditing(null)}
              onSend={send}
              onSaveEdit={(body) =>
                chat.edit(id, editing!.id, body).catch((failure) => {
                  report("Couldn’t save the change.")(failure);
                  throw failure;
                })
              }
              onTyping={() => {
                if (summary.kind !== "saved") chat.typing(id);
              }}
              onEditLast={editLast}
              limits={limits}
              onOpenFileSettings={openFileSettings}
              library={library}
              onSendLibrary={sendLibrary}
              onCreatePoll={polls ? () => setWritingPoll(true) : undefined}
              mentionCandidates={mentionCandidates}
              mentionResolver={mentionResolver}
              nestHeading={data.labels.nestPlural}
            />
          ) : summary.kind === "nest" ? (
            <RoomAccessNote access={{ ...access, level: "view" }} kind="text" now={now} className="mx-auto w-full max-w-3xl shrink-0 px-[var(--chat-gutter,24px)] pb-5 text-center" />
          ) : (
            <p className="mx-auto w-full max-w-3xl shrink-0 px-[var(--chat-gutter,24px)] pb-5 text-center text-small text-muted-foreground">
              {summary.peerDeleted
                ? "This account was deleted. You can still read your conversation."
                : `You and ${name} are not friends at the moment. What was said stays here, but new messages can’t be sent.`}
            </p>
          )}
        </ChatFoot>
        {dropping && takesDrops ? (
          <div className="pointer-events-none absolute inset-3 z-10 flex animate-fade-in flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed border-input bg-card/90 text-body text-muted-foreground">
            <Paperclip className="h-5 w-5" aria-hidden />
            Drop to add to the message
          </div>
        ) : null}
      </ChatPane>

      {polls ? (
        <PollDialog open={writingPoll && summary.canSend} onOpenChange={setWritingPoll} limits={polls} allowAnonymous={summary.kind !== "dm"} replyingTo={replyingTo?.senderName} onSend={sendPoll} />
      ) : null}

      {forwarding ? (
        <ForwardDialog
          chat={chat}
          trees={data.trees}
          messageIds={forwarding}
          messages={forwarding.map((chosen) => conversation.messages.find((each) => each.id === chosen))}
          from={summary.kind}
          me={me}
          onClose={() => setForwarding(null)}
          onForwarded={(conversationId, seq) => {
            setForwarding(null);
            setSelection(null);
            toast({ title: "Forwarded", action: { label: "Open", onClick: () => onNavigate({ kind: "chat", id: conversationId, at: seq }) } });
          }}
        />
      ) : null}
      {viewedMessage && viewedIndex >= 0 ? (
        <ImageViewer
          conversationId={id}
          images={viewedImages}
          index={viewedIndex}
          senderName={viewedMessage.senderId === me ? "you" : viewedMessage.senderName}
          onIndexChange={(index) => setViewing({ messageId: viewedMessage.id, attachmentId: viewedImages[index].id })}
          onClose={() => setViewing(null)}
        />
      ) : null}
      {confirmation ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          title={confirmation.title}
          description={confirmation.description}
          confirmLabel={confirmation.confirmLabel}
          destructive
          busy={working}
          onConfirm={confirm}
        />
      ) : null}
      {summary.kind === "group" ? (
        <GroupPeopleDialog
          open={peopleOpen}
          onOpenChange={setPeopleOpen}
          groupName={summary.name}
          members={conversation.members}
          me={me}
          canManage={summary.canManage}
          friends={friends}
          onAdd={async (userIds) => {
            await chat.addMembers(id, userIds);
          }}
          onRemove={(member) => {
            setPeopleOpen(false);
            setConfirming({ kind: "remove-member", member });
          }}
          onLeave={() => {
            setPeopleOpen(false);
            setConfirming({ kind: "leave" });
          }}
        />
      ) : null}
      <RenameDialog
        open={renameOpen}
        onOpenChange={setRenameOpen}
        title={`Rename ${summary.name}`}
        current={summary.name}
        onRename={async (name) => {
          await chat.rename(id, { name });
        }}
      />
    </>
  );
}

/**
 * The voice-first actions for the person in a direct message, so they stay one click from
 * the sidebar: join them where they are, or knock. In a call the dock has Leave; nothing
 * here repeats it.
 */
function PersonActions({
  person,
  conversationId,
  chat,
  data,
  media,
  entry,
  onNavigate,
}: {
  person: ShellPerson;
  conversationId: string;
  chat: ChatStore;
  data: RavenShellData;
  media: RavenMediaAdapterState;
  entry: NestEntryController;
  onNavigate: (view: RavenView) => void;
}) {
  const knock = useProfileKnock(data, person.id);
  const helpId = useId();
  const where = personNestAction(person, data, { activeNestId: media.activeNestId, entering: Boolean(entry.pending) || media.phase === "joining" });
  const rooms = useRoomJoin({ data, media, entry, chat, view: { kind: "chat", id: conversationId }, onNavigate });
  return (
    <>
      {where?.action === "join" ? (
        <Button size="sm" onClick={() => rooms.join(where.nest.id)} aria-label={`Join ${where.nest.name}`} title={`Join ${person.name} in ${where.nest.name}`}>
          <LogIn className="h-4 w-4" />
          Join
        </Button>
      ) : where?.action === "open" ? (
        <Button size="sm" variant="secondary" className="max-w-48" onClick={() => onNavigate({ kind: "nest", id: where.nest.id })}>
          <LogIn className="h-4 w-4" />
          <span className="truncate">Go to {where.nest.name}</span>
        </Button>
      ) : null}
      <Button size="sm" variant="secondary" disabled={knock.disabled} onClick={knock.knock} title={knock.description} aria-describedby={helpId}>
        <Hand className="h-4 w-4" />
        {knock.label}
      </Button>
      <span id={helpId} className="sr-only" role="status">{knock.description}</span>
    </>
  );
}

/** The real question and its consequence, for each thing that cannot be undone. */
function describeConfirmation(confirming: Confirmation, name: string, kind: ConversationState["summary"]["kind"]) {
  switch (confirming.kind) {
    case "remove-message":
      return {
        title: "Remove this message for you?",
        description: "It disappears from your devices only. Everyone else still sees it.",
        confirmLabel: "Remove",
      };
    case "delete-message":
      if (kind === "saved") {
        return {
          title: "Delete this message?",
          description: `It’s erased from Saved messages and can’t be brought back. ${
            confirming.message.origin ? "The original stays where you saved it from." : "Copies of it that were forwarded are deleted too."
          }${confirming.message.attachments?.some((attachment) => attachment.kind === "file") ? ` ${DOWNLOADS_STAY}` : ""}`,
          confirmLabel: "Delete",
        };
      }
      return {
        title: "Delete this message for everyone?",
        description: deleteForEveryoneText(confirming.message),
        confirmLabel: "Delete",
      };
    case "remove-member":
      return {
        title: `Remove ${confirming.member.displayName} from ${name}?`,
        description: "They stop receiving messages and can no longer read this group until someone adds them again.",
        confirmLabel: "Remove",
      };
    case "clear":
      return {
        title: `Clear ${name} for you?`,
        description: kind === "dm"
          ? "Everything here disappears from your devices, and the conversation leaves your list until there is a new message. The other person keeps their copy."
          : kind === "raven"
          ? "Everything here disappears from your devices. New messages from Raven still arrive."
          : kind === "saved"
          ? "Everything here disappears from your devices and can’t be brought back."
          : "Everything here disappears from your devices. Other people keep their copy, and new messages still arrive.",
        confirmLabel: "Clear",
      };
    case "leave":
      return {
        title: `Leave ${name}?`,
        description: "You stop receiving its messages and can no longer read it. Someone in the group can add you again.",
        confirmLabel: "Leave",
      };
    case "delete":
      return {
        title: `Delete ${name} for everyone?`,
        description: kind === "nest"
          ? "It disappears for everyone and can’t be opened again."
          : "The conversation and every message in it are erased for everyone. This can’t be undone.",
        confirmLabel: "Delete",
      };
  }
}
