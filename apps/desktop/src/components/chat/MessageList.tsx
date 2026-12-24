import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ArrowDown } from "lucide-react";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { isLibraryMessage, type ReactionLimits } from "@/lib/chat/attachments";
import type { ChatStore } from "@/lib/chat/store";
import { typingLine } from "@/lib/chat/text";
import { unreadLabel } from "@/lib/chat/reducer";
import { buildRows, type ChatRow as Row } from "@/lib/chat/rows";
import { EMPTY_WINDOW, nextWindow } from "@/lib/chat/rowWindow";
import { canSelect, type MessageSelection } from "@/lib/chat/selection";
import { lastVisibleIndex, renderedRowBoxes } from "@/lib/chat/visibility";
import type { ChatAttachment, ChatMessage, ConversationState, PendingMessage, ChatPollPrivacy } from "@/lib/chat/types";
import { useSheetMotion } from "./ChatPane";
import { MessageRow, type DeliveryStatus } from "./MessageRow";
import type { MentionContext } from "./MessageText";
import { SeenBy } from "./SeenBy";
import type { SheetPlace } from "./sheetMotion";
import { cn } from "@/lib/utils";

interface RowHandlers {
  onReact: (emoji: string) => Promise<void>;
  onRemoveLinkPreview?: () => Promise<void>;
  onVote: (options: number[]) => Promise<void>;
  onClosePoll?: () => Promise<void>;
  onPollPrivacy?: (privacy: ChatPollPrivacy) => Promise<void>;
  onPin?: (pinned: boolean) => Promise<void>;
}

/** How many rows from the edge of the loaded window the next page is asked for. */
const FETCH_AHEAD_ROWS = 25;
/**
 * The height of an ordinary one-line message, for rows that have not been drawn yet.
 * Without it the list takes the first row it happens to measure as typical.
 */
const USUAL_ROW_HEIGHT = 47;
/** Where "New messages" stands when a conversation opens on it: a little of what came before shows. */
const DIVIDER_TOP = 56;
/** Messages can be edited for this long; the server has the final say. */
const EDIT_WINDOW_MS = 48 * 60 * 60 * 1000;

/** What the parts above and below the rows need. Passed through the list so they keep their identity. */
interface ListContext {
  loadingOlder: boolean;
  atStart: boolean;
  intro?: ReactNode;
  typing: string;
  seen: ReactNode;
}

function ListHeader({ context }: { context?: ListContext }) {
  return (
    <div data-sheet-head className="mx-auto w-full max-w-3xl px-[var(--chat-gutter,24px)] pt-4">
      {context?.atStart ? (
        context.intro ? <div className="pb-2 pt-6 text-center text-small text-muted-foreground">{context.intro}</div> : null
      ) : (
        // The line keeps its place whether or not it has anything to say. If it came and
        // went, everything below would shift each time an earlier page was fetched.
        <p className="h-8 py-2 text-center text-caption text-subtle" role="status">
          {context?.loadingOlder ? "Loading earlier messages…" : null}
        </p>
      )}
    </div>
  );
}

/**
 * One line under the last message, for who is typing and who has seen it, then the room the
 * message box stands in. The line is there whether or not it says anything, so neither ever
 * moves the messages.
 */
function ListFooter({ context }: { context?: ListContext }) {
  return (
    <div data-sheet-foot>
      <div data-sheet-line className="mx-auto flex h-7 w-full max-w-3xl items-start gap-3 px-[var(--chat-gutter,24px)] pt-1.5">
        <p className="min-w-0 flex-1 truncate text-caption text-muted-foreground" aria-live="polite">
          {context?.typing ? <bdi className="animate-fade-in">{context.typing}</bdi> : null}
        </p>
        {context?.seen}
      </div>
      <div style={{ height: "var(--foot, 0px)" }} />
    </div>
  );
}

const LIST_PARTS = { Header: ListHeader, Footer: ListFooter };

/** Where each conversation was left, for coming back to it from another view. */
const leftAt = new WeakMap<ChatStore, Map<string, SheetPlace>>();

export interface MessageListHandle {
  scrollToLatest: () => void;
  /** Brings a message into view and marks it for a moment, loading that part if needed. */
  goTo: (seq: number) => void;
}

export interface MessageListProps {
  store: ChatStore;
  reactionLimits?: ReactionLimits | null;
  conversation: ConversationState;
  me: string;
  /** The person can see the window, so what is on screen counts as read. */
  windowActive: boolean;
  /** This conversation is the one on screen. The others are kept as they were left. */
  active?: boolean;
  /** It leaves the screen: the seq of the message being read, or null at the end. */
  onLeave?: (seq: number | null) => void;
  /** Shown above the first message once the whole history is loaded. */
  intro?: ReactNode;
  onReply: (message: ChatMessage) => void;
  onEdit: (message: ChatMessage) => void;
  onRemoveForMe: (message: ChatMessage) => void;
  onDeleteForEveryone: (message: ChatMessage) => void;
  onOpenImage: (message: ChatMessage, attachment: ChatAttachment) => void;
  onOpenPerson: (userId: string) => void;
  /** Opens a space's lobby, from an event invitation. */
  onOpenSpace?: (treeId: string) => void;
  /** Adds a message to Saved messages. Absent inside Saved messages. */
  onSave?: (message: ChatMessage) => void;
  /** Opens the chat a copied message came from, at the original. */
  onOpenSource?: (conversationId: string, seq: number) => void;
  onForward?: (message: ChatMessage) => void;
  onStartSelecting?: (message: ChatMessage) => void;
  /** The messages being chosen; null when not choosing. */
  selection?: MessageSelection | null;
  /** A click on a message while choosing. `order` is what can be chosen, in order. */
  onToggleSelected?: (message: ChatMessage, shift: boolean, order: string[]) => void;
  mentions?: MentionContext;
  /** Messages here can be pinned: a text room, on a server that has pins. */
  pins?: boolean;
}

/**
 * The messages of one conversation. Only the rows near the viewport exist in the page,
 * and only a window of the conversation is held in memory, so a conversation of any
 * length scrolls the same.
 */
export const MessageList = memo(forwardRef<MessageListHandle, MessageListProps>(function MessageList(
  { store, conversation, me, windowActive, active = true, onLeave, intro, reactionLimits, onReply, onEdit, onRemoveForMe, onDeleteForEveryone, onOpenImage, onOpenPerson, onOpenSpace, onSave, onOpenSource, onForward, onStartSelecting, selection, onToggleSelected, mentions, pins = false },
  ref,
) {
  const { summary, messages, pending } = conversation;
  const id = summary.id;
  const virtuoso = useRef<VirtuosoHandle>(null);
  const motion = useSheetMotion();
  const atBottom = useSyncExternalStore(motion.subscribe, () => motion.atEnd);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  // The list's scrolling element: what is on screen is read from it, not from the range
  // Virtuoso renders, which reaches 600 px beyond the viewport.
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  // Where "New messages" goes is decided once, when the conversation is opened: before
  // what was unread then. Messages that arrive while reading do not get a divider.
  const [dividerAfterSeq, setDividerAfterSeq] = useState<number | null>(() => (summary.unreadCount > 0 ? summary.readSeq : null));
  // A message outside what is loaded that was asked for, until its part has been loaded.
  const wanted = useRef<{ seq: number; epoch: number } | null>(null);

  const inSaved = summary.kind === "saved";
  const loadedRows = useMemo(
    // Saved messages keep no trace of what was deleted: a copy goes with its original.
    () => buildRows({ messages: inSaved ? messages.filter((message) => !message.deletedAt) : messages, pending, me, dividerAfterSeq, hasMoreBefore: conversation.hasMoreBefore, hasMoreAfter: conversation.hasMoreAfter }),
    [inSaved, messages, pending, me, dividerAfterSeq, conversation.hasMoreBefore, conversation.hasMoreAfter],
  );

  const rowWindow = useRef(EMPTY_WINDOW);
  const { rows, letGo, first: firstItemIndex, epoch, whole: atStart } = useMemo(() => {
    rowWindow.current = nextWindow(rowWindow.current, loadedRows, messages, conversation.hasMoreBefore);
    return rowWindow.current;
    // `loadedRows` is built from the messages and changes with them.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedRows]);
  const nameOf = useMemo(() => {
    const names = new Map<string, string>();
    for (const message of messages) if (message.senderName && !names.has(message.senderId)) names.set(message.senderId, message.senderName);
    for (const member of conversation.members) names.set(member.id, member.displayName || member.username);
    return (id: string) => names.get(id) || "Someone";
  }, [messages, conversation.members]);
  const byId = useMemo(() => new Map(messages.map((message) => [message.id, message])), [messages]);
  const selectable = useMemo(() => rows.flatMap((row) => (row.kind === "message" && canSelect(row.message) ? [row.message.id] : [])), [rows]);

  // Asked to go to the newest messages, which are not loaded yet.
  const toLatest = useRef(false);
  /** The row the list opens on, or null for the end. */
  const startRow = (): SheetPlace | null => {
    if (toLatest.current) return null;
    const target = wanted.current ? rows.find((row) => row.message.seq === wanted.current!.seq) : undefined;
    if (target) return { key: target.key, top: null };
    // A list that starts over under someone who is reading goes on where they are.
    const here = motion.place();
    if (here && rows.some((row) => row.key === here.key)) return here;
    const divider = rows.find((row) => row.newDivider);
    if (divider) return { key: divider.key, top: DIVIDER_TOP };
    const left = leftAt.get(store)?.get(id);
    return left && rows.some((row) => row.key === left.key) ? left : null;
  };
  const start = useMemo(startRow, [epoch, conversation.loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  const startRef = useRef(start);
  startRef.current = start;
  const initialIndex = useMemo(() => {
    const at = start ? rows.findIndex((row) => row.key === start.key) : -1;
    if (at < 0) return { index: "LAST" as const, align: "end" as const };
    // The middle is that of the part the message box leaves free.
    return start!.top === null ? { index: at, align: "center" as const, offset: motion.covered / 2 } : { index: at, align: "start" as const, offset: -start!.top };
    // Only read when the list (re)starts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  const firstDrawn = useRef({ epoch, firstItemIndex });
  useLayoutEffect(() => {
    const before = firstDrawn.current;
    firstDrawn.current = { epoch, firstItemIndex };
    if (before.epoch === epoch && firstItemIndex > before.firstItemIndex) motion.rowsDropped();
  }, [motion, epoch, firstItemIndex]);

  const newest = !conversation.hasMoreAfter;
  useLayoutEffect(() => {
    motion.setNewest(newest);
    if (!newest || !toLatest.current) return;
    toLatest.current = false;
    motion.toEnd();
  }, [motion, newest]);
  const scrollerRef = useCallback((element: HTMLElement | Window | null) => {
    const next = element instanceof HTMLElement ? element : null;
    setScroller(next);
    motion.setScroller(next);
    if (!next) return;
    if (startRef.current) motion.startAt(startRef.current);
    else motion.toEnd();
    // The place it was left at is for this opening only.
    leftAt.get(store)?.delete(id);
  }, [motion, store, id]);

  // Left for another view: the place is kept for coming back.
  useLayoutEffect(() => () => {
    const places = leftAt.get(store) ?? new Map<string, SheetPlace>();
    leftAt.set(store, places);
    const place = motion.place();
    if (place) places.set(id, place);
    else places.delete(id);
  }, [motion, store, id]);

  // Opened again after another conversation: what came in meanwhile is marked as new, and
  // someone who had the newest message in view is taken to where it starts. Anyone reading further up is
  // left where they were.
  const wasActive = useRef(active);
  /** The last seq read before that, until the first one after it has been brought into view. */
  const showNew = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (wasActive.current === active) return;
    wasActive.current = active;
    if (!active) {
      const place = motion.seesNewest ? null : motion.place();
      const reading = place && rows.find((row) => row.key === place.key);
      onLeave?.(reading?.kind === "message" ? reading.message.seq : null);
      return;
    }
    showNew.current = summary.unreadCount > 0 && motion.seesNewest ? summary.readSeq : null;
    setDividerAfterSeq(summary.unreadCount > 0 ? summary.readSeq : null);
    // Only the change of `active` matters; the rest is read as it is at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  useLayoutEffect(() => {
    if (showNew.current === null) return;
    const divider = rows.find((row) => row.newDivider);
    // The mark may still be the one from the visit before.
    if (!divider || divider.message.seq <= showNew.current) return;
    showNew.current = null;
    motion.startAt({ key: divider.key, top: DIVIDER_TOP });
  }, [rows, motion]);

  useEffect(() => {
    if (active) store.setAtBottom(id, atBottom);
  }, [store, id, atBottom, active]);

  // What is on screen has been seen, provided the person can see the window.
  const markVisibleRead = useCallback(() => {
    if (!windowActive || !scroller) return;
    const top = scroller.getBoundingClientRect().top;
    // What lies under the message box is not in view.
    const lastSeen = lastVisibleIndex(renderedRowBoxes(scroller), top, top + motion.visibleBottom);
    for (let index = Math.min(lastSeen, rows.length - 1); index >= 0; index -= 1) {
      const row = rows[index];
      if (row?.kind !== "message") continue;
      if (row.message.seq > summary.readSeq) store.markRead(id, row.message.seq);
      return;
    }
  }, [windowActive, scroller, rows, summary.readSeq, store, id, motion]);

  useEffect(markVisibleRead, [markVisibleRead]);

  // Scrolling within the rows already rendered changes what is seen without changing the
  // rendered range, so look again once per frame while scrolling.
  const markVisibleReadRef = useRef(markVisibleRead);
  markVisibleReadRef.current = markVisibleRead;
  useEffect(() => {
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        markVisibleReadRef.current();
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    // A new message rises into view without the list scrolling.
    const unsubscribe = motion.onRest(() => markVisibleReadRef.current());
    return () => {
      unsubscribe();
      scroller.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [scroller, motion]);

  const scrollToLatest = useCallback(() => {
    if (conversation.hasMoreAfter) {
      wanted.current = null;
      toLatest.current = true;
      // Once it has answered and been drawn, or failed, this no longer applies.
      void store.jumpToLatest(id).then(() => window.setTimeout(() => (toLatest.current = false)));
      return;
    }
    motion.toEnd();
  }, [conversation.hasMoreAfter, store, id, motion]);
  /** The rows the list has drawn, for knowing which way a message lies. */
  const drawnFrom = useRef(Number.POSITIVE_INFINITY);
  const drawnTo = useRef(-1);
  // Ask for the next page while there is still some way to go, so that scrolling steadily
  // does not run into the edge of what is loaded and have to wait there. Asked again after
  // each page: the view may be among rows the store has let go of, several pages back.
  const fetchNear = useCallback(() => {
    // While the list finds the row it opens on, more rows would only keep it out of sight longer.
    if (!active || drawnTo.current < 0 || motion.placing) return;
    if (conversation.hasMoreBefore && drawnFrom.current - letGo < FETCH_AHEAD_ROWS) void store.loadOlder(id);
    if (conversation.hasMoreAfter && rows.length - 1 - drawnTo.current < FETCH_AHEAD_ROWS) void store.loadNewer(id);
  }, [active, store, id, motion, letGo, rows, conversation.hasMoreBefore, conversation.hasMoreAfter]);
  useEffect(() => motion.onRest(fetchNear), [motion, fetchNear]);
  useEffect(() => {
    if (letGo > 0) fetchNear();
  }, [letGo, fetchNear]);

  useLayoutEffect(() => {
    if (!wanted.current) return;
    const { seq, epoch: from } = wanted.current;
    const at = rows.findIndex((row) => row.message.seq === seq);
    if (at < 0) return;
    wanted.current = null;
    // A list that started over has opened on it. One whose part overlaps with what was
    // loaded goes on, and has to be taken there.
    if (from === epoch) motion.goTo(rows[at].key, at <= drawnFrom.current, () => virtuoso.current?.scrollToIndex({ index: at, align: "center", behavior: "auto" }));
  }, [rows, epoch, motion]);

  const openReply = useCallback(
    (seq: number) => {
      toLatest.current = false;
      const flash = (messageId: string) => {
        setHighlighted(messageId);
        window.setTimeout(() => setHighlighted((current) => (current === messageId ? null : current)), 1600);
      };
      const at = rows.findIndex((row) => row.kind === "message" && row.message.seq === seq);
      if (at >= 0) {
        motion.goTo(rows[at].key, at <= drawnFrom.current, () => virtuoso.current?.scrollToIndex({ index: at, align: "center", behavior: "auto" }));
        flash(rows[at].message.id);
        return;
      }
      // It is outside the loaded window: load the part of the conversation around it.
      wanted.current = { seq, epoch };
      void store.jumpTo(id, seq).then(() => {
        const found = store.getState().conversations[id]?.messages.find((message) => message.seq === seq);
        if (found) flash(found.id);
      });
    },
    [rows, store, id, motion, epoch],
  );

  useImperativeHandle(ref, () => ({ scrollToLatest, goTo: openReply }), [scrollToLatest, openReply]);

  // One set of handlers per message, kept while the conversation and what may be done in
  // it stay the same, so MessageRow's memo holds when other rows change.
  const canSend = summary.canSend;
  const rowHandlers = useMemo(() => {
    const cache = new Map<string, RowHandlers>();
    return (messageId: string, mine: boolean): RowHandlers => {
      const key = `${mine ? "1" : "0"}${messageId}`;
      let handlers = cache.get(key);
      if (!handlers) {
        handlers = {
          onReact: (emoji) => store.react(id, messageId, emoji),
          onRemoveLinkPreview: mine && canSend ? () => store.removeLinkPreview(id, messageId) : undefined,
          onVote: (options) => store.votePoll(id, messageId, options),
          onClosePoll: mine && canSend ? () => store.closePoll(id, messageId) : undefined,
          onPollPrivacy: mine && canSend ? (privacy) => store.setPollPrivacy(id, messageId, privacy) : undefined,
          // Who may pin or unpin which message is decided per message, by pinActions.
          onPin: pins ? (pinned) => store.setPinned(id, messageId, pinned) : undefined,
        };
        cache.set(key, handlers);
      }
      return handlers;
    };
  }, [store, id, canSend, pins]);
  const toggleSelected = useCallback(
    (toggled: ChatMessage, shift: boolean) => onToggleSelected?.(toggled, shift, selectable),
    [onToggleSelected, selectable],
  );

  const retry = useCallback((item: PendingMessage) => store.retry(id, item.clientMessageId), [store, id]);
  const discard = useCallback((item: PendingMessage) => store.discard(id, item.clientMessageId), [store, id]);

  const typing = typingLine(conversation.typing);
  const withAvatars = summary.kind !== "dm";
  const loadingOlder = conversation.loading === "older";
  const lastRow = rows[rows.length - 1];
  const seen = conversation.seen;
  const seenLine = useMemo(() => {
    if (!newest || lastRow?.kind !== "message" || inSaved) return null;
    const { message } = lastRow;
    if (message.seq !== summary.lastSeq || message.deletedAt || (message.senderId !== me && summary.kind === "dm")) return null;
    return (
      <SeenBy
        onOpenPerson={onOpenPerson}
        direct={summary.kind === "dm"}
        readers={seen?.seq === message.seq ? seen.readers : []}
        fallbackAt={summary.peerReadSeq !== undefined && summary.peerReadSeq >= message.seq ? summary.peerReadAt : undefined}
      />
    );
  }, [newest, lastRow, inSaved, summary, me, onOpenPerson, seen]);
  const context = useMemo<ListContext>(() => ({ loadingOlder, atStart, intro, typing, seen: seenLine }), [loadingOlder, atStart, intro, typing, seenLine]);

  const away = !atBottom || conversation.hasMoreAfter;

  if (!conversation.loaded) {
    return (
      <div className="absolute inset-0 flex items-center justify-center text-small text-muted-foreground" role="status">
        Loading messages…
      </div>
    );
  }

  return (
    <>
      <Virtuoso<Row, ListContext>
        key={epoch}
        ref={virtuoso}
        scrollerRef={scrollerRef}
        // The scrollbar's room is kept on both sides, so the column stands in the middle and
        // the message box, which has no scrollbar, can share its edges.
        className="!absolute inset-0 [scroll-padding-bottom:var(--foot,0px)] [scrollbar-gutter:stable_both-edges]"
        data={rows}
        context={context}
        components={LIST_PARTS}
        firstItemIndex={firstItemIndex}
        initialTopMostItemIndex={initialIndex}
        computeItemKey={(_, row) => row.key}
        alignToBottom
        increaseViewportBy={{ top: 600, bottom: 600 }}
        defaultItemHeight={USUAL_ROW_HEIGHT}
        // Row heights are applied in the frame they are measured. A frame later, a row
        // taller than expected would show for an instant in the wrong place while
        // scrolling up.
        skipAnimationFrameInResizeObserver
        rangeChanged={({ startIndex, endIndex }) => {
          drawnFrom.current = startIndex - firstItemIndex;
          drawnTo.current = endIndex - firstItemIndex;
          markVisibleRead();
          fetchNear();
        }}
        itemContent={(_, row) => {
          const { message } = row;
          const waiting = row.kind === "pending" ? row.pending : undefined;
          const mine = message.senderId === me;
          const status: DeliveryStatus | undefined = waiting ? "waiting" : mine && !inSaved
            ? message.seq <= (summary.kind === "dm" ? (summary.peerReadSeq ?? 0) : (conversation.seen?.readSeq ?? 0)) ? "read" : "sent"
            : undefined;
          // A copy stays as it was saved; your own notes in Saved messages have no time limit.
          const handlers = rowHandlers(message.id, mine);
          const editable = mine && summary.canSend && !message.origin && !message.poll && !isLibraryMessage(message) && (inSaved || Date.now() - Date.parse(message.createdAt) < EDIT_WINDOW_MS);
          return (
            <div data-row={row.key} className="mx-auto w-full max-w-3xl px-[var(--chat-gutter,24px)]">
              <MessageRow
                message={message}
                pending={waiting}
                onRetry={retry}
                onDiscard={discard}
                last={row.last}
                run={row.run}
                mine={mine}
                me={me}
                withAvatars={withAvatars}
                showSender={withAvatars && !mine && !row.continuation}
                continuation={row.continuation}
                status={status}
                parent={message.replyTo ? byId.get(message.replyTo.id) : undefined}
                reactionLimits={reactionLimits}
                nameOf={nameOf}
                onReact={handlers.onReact}
                onRemoveLinkPreview={handlers.onRemoveLinkPreview}
                onVote={handlers.onVote}
                onClosePoll={handlers.onClosePoll}
                onPollPrivacy={handlers.onPollPrivacy}
                onPin={handlers.onPin}
                canPin={pins && Boolean(summary.canPin)}
                canManagePins={pins && summary.canManage}
                canReply={summary.canSend}
                canEdit={editable}
                canDeleteForEveryone={mine || summary.canManage}
                dayHeading={row.dayHeading}
                newDivider={row.newDivider}
                highlighted={highlighted === message.id}
                onReply={onReply}
                onEdit={onEdit}
                onRemoveForMe={onRemoveForMe}
                onDeleteForEveryone={onDeleteForEveryone}
                onOpenReply={openReply}
                onOpenImage={onOpenImage}
                onOpenPerson={onOpenPerson}
                onOpenSpace={onOpenSpace}
                onSave={onSave}
                onOpenSource={onOpenSource}
                onForward={onForward}
                onSelect={onStartSelecting}
                selecting={Boolean(selection)}
                selected={selection?.ids.has(message.id)}
                onToggleSelected={toggleSelected}
                inSaved={inSaved}
                mentions={mentions}
              />
            </div>
          );
        }}
      />
      <div data-foot-rider className="pointer-events-none absolute right-6 z-[1]" style={{ bottom: "calc(var(--foot, 0px) + 12px)" }}>
        <button
          type="button"
          onClick={scrollToLatest}
          aria-label={summary.unreadCount > 0 ? `Go to the latest messages, ${unreadLabel(summary.unreadCount)} unread` : "Go to the latest messages"}
          tabIndex={away ? 0 : -1}
          aria-hidden={!away}
          className={cn(
            "relative flex h-10 w-10 items-center justify-center rounded-full bg-popover text-popover-foreground shadow-raised transition-[transform,opacity,background-color] duration-200 ease-out hover:bg-accent motion-reduce:transition-none",
            away ? "pointer-events-auto" : "scale-75 opacity-0",
          )}
        >
          <ArrowDown className="h-[18px] w-[18px]" aria-hidden />
          {away && summary.unreadCount > 0 ? (
            <span className="absolute -top-1.5 flex h-5 min-w-5 animate-pop-in items-center justify-center rounded-full bg-primary px-1.5 text-caption font-semibold tabular-nums text-primary-foreground">{unreadLabel(summary.unreadCount)}</span>
          ) : null}
        </button>
      </div>
    </>
  );
}));
