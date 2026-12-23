// The chat store: one place that holds what the app knows about conversations, talks to
// the server, and keeps the two in step.
//
// The rules for staying in step are the pure functions in `reducer.ts`. This file does
// the work those rules ask for (fetch the changes after a gap, fetch a list entry again)
// and the person's own actions (send, edit, read). It has no React in it; components
// read it through `useSyncExternalStore`, so a new message re-renders the conversation it
// belongs to and nothing else.

import { recordEmoji } from "../emoji/prefs";
import type { ReactionLimits } from "./attachments";
import { toggledReactions } from "./reactions";
import { modeFor } from "./notify";
import type { ChatApi, ForwardInput } from "./chatApi";
import type { PickedFile } from "../files/transfers";
import { failureText, httpStatusOf } from "./errors";
import { HandoffLedger, type Handoff } from "./handoffs";
import {
  classifySendFailure,
  clearOutbox,
  loadOutbox,
  LocalSendFailure,
  migrateOutboxKey,
  newClientMessageId,
  nextToSend,
  outboxHandles,
  saveOutbox,
  SEND_RETRY_WINDOW_MS,
  type OutboxStorage,
  type SendStep,
} from "./outbox";
import {
  addPending,
  applyChanges,
  applyEvent,
  applyList,
  applyOwnMessage,
  applyPage,
  applySummary,
  emptyChatState,
  expireTyping,
  markReadLocally,
  applySeen,
  applyPins,
  nextTypingExpiry,
  removeConversation,
  removeMessageLocally,
  removePending,
  setLayout,
  setLoading,
  setPinsFailed,
  setPinsLoading,
  setSettings,
  setReactionsLocally,
  unloadConversation,
  updatePending,
  type PageMode,
} from "./reducer";
import type {
  ChatConversation,
  ChatEffect,
  ChatEvent,
  ChatMember,
  ChatMessage,
  ChatPollDraft,
  ChatReplyRef,
  ChatState,
  ChatUser,
  PendingAttachment,
  PendingLibraryItem,
  PendingMessage,
  PreparedAttachment,
  Reduced,
  TreeLayout,
  ChatPollPrivacy,
} from "./types";

/** How many conversations keep their messages loaded besides the ones on screen. */
const KEPT_LOADED = 3;
const PAGE_SIZE = 50;
/** Open at the first unread message rather than the newest once this many are unread. */
const OPEN_AT_UNREAD_FROM = 30;
const READ_DEBOUNCE_MS = 250;
const TYPING_INTERVAL_MS = 4000;
const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000];

type Timer = ReturnType<typeof setTimeout>;

/**
 * The parts of sending attachments that live outside the server: the prepared files on
 * this computer, and the media cache. The app passes the native commands; tests a fake.
 */
export interface AttachmentBackend {
  readVariant(handle: string, variant: string): Promise<ArrayBuffer>;
  discard(handle: string): Promise<void>;
  sweep(keep: string[]): Promise<void>;
  /** Bytes just uploaded, so showing the sent message does not download them again. */
  seed(attachmentId: string, variant: string, bytes: Blob): void;
  /**
   * Hands a sent file to the transfer engine, which owns it from then on. Fails with a
   * `code` and `message`. Leave out where files cannot be sent.
   */
  uploadFile?(file: Handoff): Promise<void>;
  /**
   * Looks at a file before its message is sent. Resolves to why it can't go, for the
   * person, or null when it can.
   */
  checkFile?(file: PickedFile, name: string): Promise<string | null>;
  /** The message holding a file was deleted: stop sending what is left of it. */
  abandonFile?(attachmentId: string): Promise<void>;
  /** A sent file can't be uploaded after all. `message` says why, for the person. */
  fileFailed?(name: string, message: string): void;
}

/** What the engine will say again however often it is asked. */
const FINAL_HANDOFF_ERRORS = new Set(["changed", "missing", "denied", "gone", "stopped", "quota", "not-allowed", "invalid"]);
/** After this many tries a file waits for the next start. */
const HANDOFF_ATTEMPTS = 10;

/** The variant shown in the message list, and so the one worth keeping after a send. */
const LIST_VARIANT = "preview";

/** A step of sending failed; which step decides what the failure means. */
class StepFailure extends Error {
  constructor(readonly step: SendStep, readonly cause: unknown, readonly file = false) {
    super("send step failed");
  }
}

/** The message was taken back (discarded) while it was being sent. */
class Withdrawn extends Error {}

export interface ChatStoreOptions {
  api: ChatApi;
  me: ChatUser;
  /** Where unsent messages are kept across a restart. Leave out in windows that should not keep them. */
  storage?: OutboxStorage | null;
  /**
   * Which account the saved outbox belongs to: `accountScope(serverUrl, userId)`. Defaults
   * to the user id, which is enough where only one server is involved (tests).
   */
  outboxScope?: string;
  /** Called when the server says the session has ended. */
  onSignedOut?: () => void;
  /** Leave out where attachments cannot be sent; messages with them then fail. */
  attachments?: AttachmentBackend | null;
  now?: () => number;
  /** Multiplies every wait (retries, debounces). Tests shrink it; the app leaves it at 1. */
  delayScale?: number;
}

function isNotFound(error: unknown): boolean {
  return httpStatusOf(error) === 404;
}

export class ChatStore {
  private state: ChatState;
  private reactionLimits: ReactionLimits | null = null;
  private readonly incoming = new Set<(message: ChatMessage) => void>();
  private readonly incomingIds = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly api: ChatApi;
  private readonly me: ChatUser;
  private readonly storage: OutboxStorage | null;
  private readonly outboxScope: string;
  /**
   * What was unsent when the app last closed, read once at the start. Until the first list
   * load puts it back on screen, saving keeps it beside whatever is sent meanwhile.
   */
  private savedOutbox: PendingMessage[] | null;
  private readonly onSignedOut?: () => void;
  private readonly attachments: AttachmentBackend | null;
  /** Settles once prepared files no unsent message needs have been cleared away. */
  readonly attachmentsReady: Promise<void>;
  /** Attachments whose list variant is already in the media cache. */
  private readonly seeded = new Set<string>();
  private readonly now: () => number;
  private readonly delayScale: number;
  private disposed = false;

  // The list fetch: one at a time, remembering which conversations moved during it.
  private listFetching = false;
  private listAgain = false;
  private listAttempts = 0;
  private listTimer: Timer | null = null;
  private listDirty = new Set<string>();
  /** Layout answers are kept in the order they were asked for. */
  private layoutTicket = 0;
  private readonly layoutTaken = new Map<string, number>();

  private readonly changesFetching = new Set<string>();
  private readonly changesAgain = new Set<string>();
  private readonly changesTimers = new Map<string, Timer>();
  private readonly summaryFetching = new Set<string>();
  private readonly pinsFetching = new Set<string>();
  /** Pins and unpins made here, per conversation, so a list fetched before one is not taken over it. */
  private readonly pinChanges = new Map<string, number>();
  private readonly summaryAgain = new Set<string>();

  private readonly sending = new Set<string>();
  private readonly sendTimers = new Map<string, Timer>();
  private readonly firstAttemptAt = new Map<string, number>();

  /** Files whose message is out, or about to be, and whose upload has not started. */
  private readonly handoffs: HandoffLedger;
  private readonly handingOff = new Set<string>();
  private readonly handoffTimers = new Set<Timer>();

  private readonly readTimers = new Map<string, Timer>();
  private readonly readTargets = new Map<string, number>();
  private readonly lastTypingAt = new Map<string, number>();
  private typingTimer: Timer | null = null;

  /** Conversations on screen, and recently on screen (most recent last). */
  private readonly open = new Set<string>();
  private recent: string[] = [];
  private readonly atBottom = new Map<string, boolean>();

  constructor(options: ChatStoreOptions) {
    this.api = options.api;
    this.me = options.me;
    this.storage = options.storage ?? null;
    this.outboxScope = options.outboxScope ?? options.me.id;
    if (this.storage) migrateOutboxKey(this.storage, options.me.id, this.outboxScope);
    this.handoffs = new HandoffLedger(this.storage, this.outboxScope);
    this.savedOutbox = this.storage ? loadOutbox(this.storage, this.outboxScope) : null;
    this.onSignedOut = options.onSignedOut;
    this.now = options.now ?? Date.now;
    this.delayScale = options.delayScale ?? 1;
    this.state = emptyChatState(options.me.id);
    this.attachments = options.attachments ?? null;
    // The sweep removes every prepared file it is not told to keep, so it runs before
    // anything new is prepared, keeping what the saved outbox still needs.
    this.attachmentsReady = this.attachments
      ? this.attachments.sweep(this.storage ? outboxHandles(this.storage) : []).catch(() => undefined)
      : Promise.resolve();
  }

  private later(run: () => void, delayMs: number): Timer {
    return setTimeout(run, delayMs * this.delayScale);
  }

  // ---- reading ----------------------------------------------------------------------

  getState = (): ChatState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  onIncoming(listener: (message: ChatMessage) => void): () => void {
    this.incoming.add(listener);
    return () => { this.incoming.delete(listener); };
  }

  private set(next: ChatState) {
    if (next === this.state || this.disposed) return;
    const pendingChanged = this.storage && this.pendingOf(next) !== this.pendingOf(this.state);
    // A conversation that appears while the list is being fetched (opening a DM, an
    // event) may be missing from that list; applyList keeps it and checks it again.
    if (this.listFetching) {
      for (const id of Object.keys(next.conversations)) if (!this.state.conversations[id]) this.listDirty.add(id);
    }
    this.state = next;
    this.handOffArrived();
    if (pendingChanged) this.persistOutbox();
    this.scheduleTypingExpiry();
    for (const listener of this.listeners) listener();
  }

  private pendingOf(state: ChatState): string {
    // Cheap fingerprint of every unsent message, to tell when they need saving again.
    let key = "";
    for (const conversation of Object.values(state.conversations)) {
      for (const item of conversation.pending) {
        key += `${item.clientMessageId}:${item.state}`;
        for (const attachment of item.attachments ?? []) key += `,${attachment.attachmentId ?? ""}/${attachment.uploaded.join("+")}`;
        key += ";";
      }
    }
    return key;
  }

  private persistOutbox() {
    if (!this.storage) return;
    const all = Object.values(this.state.conversations).flatMap((conversation) => conversation.pending);
    if (this.savedOutbox) {
      // Not restored yet: keep the saved messages, or this save would erase them.
      const shown = new Set(all.map((item) => item.clientMessageId));
      all.unshift(...this.savedOutbox.filter((item) => !shown.has(item.clientMessageId)));
    }
    saveOutbox(this.storage, this.outboxScope, all);
  }

  private apply(reduced: Reduced) {
    this.set(reduced.state);
    this.run(reduced.effects);
  }

  // ---- the stream -------------------------------------------------------------------

  /** The event stream is open. Whatever happened while it was not is fetched now. */
  streamOpened() {
    if (this.disposed) return;
    this.set({ ...this.state, connection: "live" });
    this.refreshList();
  }

  streamClosed() {
    if (this.disposed) return;
    this.set({ ...this.state, connection: "offline" });
  }

  handleEvent(event: ChatEvent) {
    if (this.disposed || !event || typeof event.type !== "string") return;
    const message = event.type === "message.created" ? event.message : undefined;
    const fresh = message && !this.incomingIds.has(message.id) && !this.state.conversations[event.conversationId]?.messages.some((item) => item.id === message.id);
    if (message) {
      this.incomingIds.add(message.id);
      // Bound deduplication for conversations whose messages are not loaded.
      if (this.incomingIds.size > 2000) this.incomingIds.delete(this.incomingIds.values().next().value!);
    }
    if (this.listFetching && event.conversationId) this.listDirty.add(event.conversationId);
    this.apply(applyEvent(this.state, event, this.now(), this.atBottom.get(event.conversationId) ?? true));
    if (fresh) for (const listener of this.incoming) listener(message);
    if (event.type === "conversation.removed") this.forget(event.conversationId);
  }

  /** Friends or tree membership changed, which decides what can be seen and sent. */
  accessMayHaveChanged() {
    this.refreshList();
  }

  /** Fetches one conversation's details again, including who is in it. */
  refreshConversation(conversationId: string) {
    void this.fetchSummary(conversationId);
  }

  private run(effects: ChatEffect[]) {
    for (const effect of effects) {
      switch (effect.type) {
        case "fetchList":
          this.refreshList();
          break;
        case "fetchSummary":
          void this.fetchSummary(effect.conversationId);
          break;
        case "fetchChanges":
          void this.fetchChanges(effect.conversationId);
          break;
        case "reload":
          void this.reload(effect.conversationId);
          break;
        case "fetchSeen":
          if (this.open.has(effect.conversationId)) void this.fetchSeen(effect.conversationId);
          break;
      }
    }
  }

  refreshList() {
    if (this.disposed) return;
    if (this.listFetching) {
      this.listAgain = true;
      return;
    }
    if (this.listTimer) {
      clearTimeout(this.listTimer);
      this.listTimer = null;
    }
    this.listFetching = true;
    this.listDirty = new Set();
    void this.api.listConversations().then(
      ({ conversations, settings }) => {
        this.listFetching = false;
        this.listAttempts = 0;
        const firstLoad = !this.state.listLoaded;
        const reduced = applyList(this.state, conversations, settings, this.listDirty);
        this.apply(firstLoad ? this.restoreOutbox(reduced) : reduced);
        if (firstLoad) void this.recoverHandoffs();
        if (this.listAgain) {
          this.listAgain = false;
          this.refreshList();
        }
      },
      (error) => {
        this.listFetching = false;
        if (this.handleSignedOut(error) || this.disposed) return;
        // Without the list the app does not know what it missed, so keep trying.
        this.listAttempts += 1;
        const delay = RETRY_DELAYS_MS[Math.min(this.listAttempts, RETRY_DELAYS_MS.length) - 1];
        this.listTimer = this.later(() => {
          this.listTimer = null;
          this.refreshList();
        }, delay);
      },
    );
  }

  /** Puts back the messages that were unsent when the app last closed. */
  private restoreOutbox(reduced: Reduced): Reduced {
    const saved = this.savedOutbox;
    this.savedOutbox = null;
    if (!saved) return reduced;
    let state = reduced.state;
    for (const item of saved) state = addPending(state, item);
    return { state, effects: reduced.effects };
  }

  private async fetchSummary(conversationId: string) {
    if (this.summaryFetching.has(conversationId)) {
      this.summaryAgain.add(conversationId);
      return;
    }
    this.summaryFetching.add(conversationId);
    try {
      const { conversation, members } = await this.api.getConversation(conversationId);
      this.apply(applySummary(this.state, conversation, members));
    } catch (error) {
      if (isNotFound(error)) {
        this.set(removeConversation(this.state, conversationId));
        this.forget(conversationId);
      } else {
        this.handleSignedOut(error);
      }
    } finally {
      this.summaryFetching.delete(conversationId);
      if (this.summaryAgain.delete(conversationId)) void this.fetchSummary(conversationId);
    }
  }

  private async fetchChanges(conversationId: string, attempt = 0) {
    if (this.changesFetching.has(conversationId)) {
      this.changesAgain.add(conversationId);
      return;
    }
    const conversation = this.state.conversations[conversationId];
    if (!conversation?.loaded) return;
    const timer = this.changesTimers.get(conversationId);
    if (timer) {
      clearTimeout(timer);
      this.changesTimers.delete(conversationId);
    }
    this.changesFetching.add(conversationId);
    try {
      const changes = await this.api.changes(conversationId, conversation.syncedSeq);
      this.changesFetching.delete(conversationId);
      this.changesAgain.delete(conversationId);
      // What it returns already says whether more is needed.
      this.apply(applyChanges(this.state, conversationId, changes));
    } catch (error) {
      this.changesFetching.delete(conversationId);
      this.changesAgain.delete(conversationId);
      if (isNotFound(error)) {
        this.set(removeConversation(this.state, conversationId));
        this.forget(conversationId);
        return;
      }
      if (this.handleSignedOut(error) || this.disposed) return;
      // The window knows it is incomplete. Keep trying until it is not.
      const delay = RETRY_DELAYS_MS[Math.min(attempt + 1, RETRY_DELAYS_MS.length) - 1];
      this.changesTimers.set(conversationId, this.later(() => {
        this.changesTimers.delete(conversationId);
        void this.fetchChanges(conversationId, attempt + 1);
      }, delay));
    }
  }

  private async reload(conversationId: string) {
    this.set(unloadConversation(this.state, conversationId));
    if (this.open.has(conversationId)) await this.loadInitial(conversationId);
  }

  private handleSignedOut(error: unknown): boolean {
    if (httpStatusOf(error) !== 401) return false;
    this.onSignedOut?.();
    return true;
  }

  private forget(conversationId: string) {
    this.open.delete(conversationId);
    this.recent = this.recent.filter((id) => id !== conversationId);
    this.atBottom.delete(conversationId);
  }

  // ---- opening and paging -------------------------------------------------------------

  /** A conversation is on screen: load its messages if they are not loaded. */
  async openConversation(conversationId: string) {
    this.open.add(conversationId);
    this.recent = [...this.recent.filter((id) => id !== conversationId), conversationId];
    if (!this.state.conversations[conversationId]) await this.fetchSummary(conversationId);
    const conversation = this.state.conversations[conversationId];
    if (conversation && !conversation.loaded && conversation.loading === "idle") await this.loadInitial(conversationId);
    void this.fetchSeen(conversationId);
  }

  private async fetchSeen(conversationId: string) {
    if (this.disposed) return;
    try {
      this.set(applySeen(this.state, conversationId, await this.api.seen(conversationId)));
    } catch {
      // Not knowing who has seen it only means showing nothing.
    }
  }

  /** A conversation left the screen. Its messages stay loaded for a while in case it is reopened. */
  closeConversation(conversationId: string) {
    this.open.delete(conversationId);
    // Not when it was left somewhere back in the history. Reopening shows the newest
    // messages, and getting there from an old window page by page could take hundreds
    // of requests; starting over takes one.
    if (this.state.conversations[conversationId]?.hasMoreAfter) {
      this.recent = this.recent.filter((id) => id !== conversationId);
      this.set(unloadConversation(this.state, conversationId));
    }
    const idle = this.recent.filter((id) => !this.open.has(id));
    for (const id of idle.slice(0, Math.max(idle.length - KEPT_LOADED, 0))) {
      this.recent = this.recent.filter((candidate) => candidate !== id);
      this.set(unloadConversation(this.state, id));
    }
  }

  /** Whether the person is looking at the newest messages of a conversation. */
  setAtBottom(conversationId: string, atBottom: boolean) {
    this.atBottom.set(conversationId, atBottom);
  }

  private async loadPage(conversationId: string, loading: "initial" | "older" | "newer", cursor: { before?: number; after?: number; around?: number; limit?: number }, mode: PageMode) {
    const conversation = this.state.conversations[conversationId];
    if (!conversation || conversation.loading !== "idle") return;
    this.set(setLoading(this.state, conversationId, loading));
    try {
      const page = await this.api.messages(conversationId, { limit: PAGE_SIZE, ...cursor });
      this.apply(applyPage(this.state, conversationId, page, mode));
    } catch (error) {
      this.set(setLoading(this.state, conversationId, "idle"));
      if (isNotFound(error)) {
        this.set(removeConversation(this.state, conversationId));
        this.forget(conversationId);
        return;
      }
      if (!this.handleSignedOut(error)) throw error;
    }
  }

  private loadInitial(conversationId: string) {
    const summary = this.state.conversations[conversationId]?.summary;
    // With a lot unread, start where the person left off; otherwise at the newest.
    const cursor = summary && summary.unreadCount >= OPEN_AT_UNREAD_FROM && summary.readSeq > 0 ? { around: summary.readSeq, limit: PAGE_SIZE * 2 } : {};
    return this.loadPage(conversationId, "initial", cursor, "replace").catch(() => undefined);
  }

  loadOlder(conversationId: string) {
    const conversation = this.state.conversations[conversationId];
    if (!conversation?.loaded || !conversation.hasMoreBefore || conversation.messages.length === 0) return Promise.resolve();
    return this.loadPage(conversationId, "older", { before: conversation.messages[0].seq }, "older").catch(() => undefined);
  }

  loadNewer(conversationId: string) {
    const conversation = this.state.conversations[conversationId];
    if (!conversation?.loaded || !conversation.hasMoreAfter || conversation.messages.length === 0) return Promise.resolve();
    return this.loadPage(conversationId, "newer", { after: conversation.messages[conversation.messages.length - 1].seq }, "newer").catch(() => undefined);
  }

  jumpToLatest(conversationId: string) {
    return this.loadPage(conversationId, "initial", {}, "replace").catch(() => undefined);
  }

  /** Brings a message into the window, for following a reply to what it quotes. */
  async jumpTo(conversationId: string, seq: number) {
    const conversation = this.state.conversations[conversationId];
    if (conversation?.messages.some((message) => message.seq === seq)) return;
    await this.loadPage(conversationId, "initial", { around: seq, limit: PAGE_SIZE }, "replace").catch(() => undefined);
  }

  // ---- sending ------------------------------------------------------------------------

  /**
   * Shows the message at once and sends it in the background. Returns its client id.
   * `attachments` are what the composer's tray prepared; the text is then their caption
   * and may be empty.
   */
  send(conversationId: string, body: string, replyTo?: ChatReplyRef, attachments: PreparedAttachment[] = []): string | null {
    const text = body.trim();
    if ((!text && attachments.length === 0) || !this.state.conversations[conversationId]) return null;
    const pending: PendingMessage = {
      clientMessageId: newClientMessageId(),
      conversationId,
      body: text,
      ...(attachments.length
        ? {
            attachments: attachments.map((description): PendingAttachment => ({
              handle: description.handle,
              clientUploadId: newClientMessageId(),
              kind: description.kind,
              description,
              uploaded: [],
            })),
          }
        : {}),
      replyTo,
      createdAt: new Date(this.now()).toISOString(),
      state: "queued",
      attempts: 0,
    };
    this.set(addPending(this.state, pending));
    this.pump(conversationId);
    return pending.clientMessageId;
  }

  /** Sends a GIF or sticker from a library. It goes alone: no text, no other attachments. */
  sendLibrary(conversationId: string, library: PendingLibraryItem, replyTo?: ChatReplyRef): string | null {
    if (!this.state.conversations[conversationId]) return null;
    const pending: PendingMessage = {
      clientMessageId: newClientMessageId(),
      conversationId,
      body: "",
      library,
      replyTo,
      createdAt: new Date(this.now()).toISOString(),
      state: "queued",
      attempts: 0,
    };
    this.set(addPending(this.state, pending));
    this.pump(conversationId);
    return pending.clientMessageId;
  }

  /** Sends a failed message again. It keeps its id, so it cannot arrive twice. */
  retry(conversationId: string, clientMessageId: string) {
    this.firstAttemptAt.delete(clientMessageId);
    this.set(updatePending(this.state, conversationId, clientMessageId, { state: "queued", error: undefined, attempts: 0 }));
    this.pump(conversationId);
  }

  discard(conversationId: string, clientMessageId: string) {
    this.firstAttemptAt.delete(clientMessageId);
    const item = this.pendingItem(conversationId, clientMessageId);
    this.handoffs.forgetMessage(clientMessageId);
    this.set(removePending(this.state, conversationId, clientMessageId));
    this.discardFiles(item);
    this.pump(conversationId);
  }

  private pendingItem(conversationId: string, clientMessageId: string): PendingMessage | undefined {
    return this.state.conversations[conversationId]?.pending.find((item) => item.clientMessageId === clientMessageId);
  }

  private discardFiles(item: PendingMessage | undefined) {
    for (const attachment of item?.attachments ?? []) {
      if (attachment.handle) void this.attachments?.discard(attachment.handle).catch(() => undefined);
      // A declared file holds its size against the quota until the server hears it is not coming.
      else if (item && attachment.attachmentId) void this.api.stopFile(item.conversationId, attachment.attachmentId).catch(() => undefined);
    }
  }

  // ---- files, from the outbox to the transfer engine --------------------------------------

  /** Own messages that arrived by an event or a page, ahead of the answer to their send. */
  private handOffArrived() {
    const waiting = this.handoffs.all().filter((record) => !record.sent);
    for (const { conversationId, clientMessageId } of waiting) {
      const arrived = this.state.conversations[conversationId]?.messages.some((message) => message.clientMessageId === clientMessageId && message.senderId === this.me.id);
      if (arrived) this.handOff(clientMessageId);
    }
  }

  /** Its message arrived: gives each of its files to the transfer engine. */
  private handOff(clientMessageId: string) {
    for (const record of this.handoffs.markSent(clientMessageId)) void this.startUpload(record, 1);
  }

  private async startUpload(record: Handoff, attempt: number) {
    const { attachmentId } = record;
    // Another account may be signed in by the time a disposed store hears back. The
    // record stays for this one's next start.
    if (this.disposed || !this.attachments?.uploadFile || this.handingOff.has(attachmentId) || !this.handoffs.has(attachmentId)) return;
    this.handingOff.add(attachmentId);
    try {
      await this.attachments.uploadFile(record);
      this.handoffs.forget(attachmentId);
    } catch (error) {
      if (this.disposed) return;
      const { code, message } = (error ?? {}) as { code?: string; message?: string };
      if (code && FINAL_HANDOFF_ERRORS.has(code)) {
        this.handoffs.forget(attachmentId);
        if (code === "gone" || code === "stopped") return;
        // The others should not wait for it. The message stays and says it was stopped.
        void this.api.stopFile(record.conversationId, attachmentId).catch(() => undefined);
        this.attachments.fileFailed?.(record.name, message || "The file couldn’t be sent.");
      } else if (attempt < HANDOFF_ATTEMPTS) {
        const timer = this.later(() => {
          this.handoffTimers.delete(timer);
          void this.startUpload(record, attempt + 1);
        }, RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length) - 1]);
        this.handoffTimers.add(timer);
      }
    } finally {
      this.handingOff.delete(attachmentId);
    }
  }

  /**
   * Raven closed between sending a message and handing its files over. One known to have
   * arrived carries on. For the rest, whether it did is looked up: if so it carries on
   * too, and if not it waits with its unsent message, or goes when that is gone.
   */
  private async recoverHandoffs() {
    const messages = new Map<string, Handoff>();
    for (const record of this.handoffs.all()) messages.set(record.clientMessageId, record);
    for (const { conversationId, clientMessageId, sent } of messages.values()) {
      if (sent) {
        this.handOff(clientMessageId);
        continue;
      }
      try {
        const page = await this.api.messages(conversationId, { limit: PAGE_SIZE });
        if (this.disposed) return;
        if (page.messages.some((message) => message.clientMessageId === clientMessageId && message.senderId === this.me.id)) {
          this.handOff(clientMessageId);
          this.set(removePending(this.state, conversationId, clientMessageId));
        } else if (!this.pendingItem(conversationId, clientMessageId)) {
          this.handoffs.forgetMessage(clientMessageId);
        }
      } catch {
        // Looked up again at the next start. Sending the message again also settles it.
      }
    }
  }

  /** Records how far sending an attachment got, on the pending message itself. */
  private recordAttachment(conversationId: string, clientMessageId: string, index: number, patch: Partial<PendingAttachment>): PendingAttachment {
    const item = this.pendingItem(conversationId, clientMessageId);
    const current = item?.attachments?.[index];
    if (!item || !current) throw new Withdrawn();
    const next = { ...current, ...patch };
    const attachments = item.attachments!.slice();
    attachments[index] = next;
    this.set(updatePending(this.state, conversationId, clientMessageId, { attachments }));
    return next;
  }

  /**
   * Sends one message. With attachments it is three steps, each safe to repeat and each
   * recorded as it completes, so a retry or a restart carries on where it stopped:
   * create every attachment, upload each variant the server is missing, then send the
   * message naming them in order. A file is only declared here. Its bytes go up after the
   * message is sent, by the transfer engine.
   */
  private async deliver(conversationId: string, clientMessageId: string): Promise<ChatMessage> {
    const item = this.pendingItem(conversationId, clientMessageId);
    if (!item) throw new Withdrawn();
    const attachmentIds: string[] = [];
    const files: Handoff[] = [];
    for (let index = 0; index < (item.attachments?.length ?? 0); index += 1) {
      let attachment = this.pendingItem(conversationId, clientMessageId)?.attachments?.[index];
      if (!attachment) throw new Withdrawn();
      if (!this.attachments) throw new StepFailure("create", new LocalSendFailure("Files and images can’t be sent from here."));
      const { description } = attachment;
      const isFile = attachment.kind === "file";
      const declared = description.variants.map((variant) => variant.variant);
      if (description.file) {
        // It may have waited here for hours, or through a restart. Better to hear it now
        // than to send a message whose file never follows.
        const problem = (await this.attachments.checkFile?.(description.file, description.name).catch(() => null)) ?? null;
        if (problem) throw new StepFailure("create", new LocalSendFailure(problem), true);
      }
      if (!attachment.attachmentId) {
        const created = await this.api
          .createAttachment(conversationId, {
            clientUploadId: attachment.clientUploadId,
            kind: attachment.kind,
            source: "stored",
            contentType: description.contentType,
            size: description.size,
            name: description.name || undefined,
            width: description.width || undefined,
            height: description.height || undefined,
            placeholder: description.placeholder || undefined,
            variants: description.variants,
          })
          .catch((error: unknown) => {
            throw new StepFailure("create", error, isFile);
          });
        attachment = this.recordAttachment(conversationId, clientMessageId, index, {
          attachmentId: created.attachment.id,
          uploaded: declared.filter((variant) => !created.missingVariants.includes(variant)),
          ...(isFile ? { chunkSize: created.attachment.chunkSize } : {}),
        });
      }
      for (const variant of description.variants) {
        if (attachment.uploaded.includes(variant.variant)) continue;
        let bytes: ArrayBuffer;
        try {
          bytes = await this.attachments.readVariant(attachment.handle, variant.variant);
        } catch {
          throw new StepFailure("upload", new LocalSendFailure("The image is no longer on this computer. Discard this and add it again."));
        }
        const attachmentId = attachment.attachmentId!;
        const result = await this.api.uploadVariant(conversationId, attachmentId, variant.variant, bytes, variant.contentType).catch((error: unknown) => {
          throw new StepFailure("upload", error);
        });
        if (variant.variant === LIST_VARIANT) {
          this.attachments.seed(attachmentId, variant.variant, new Blob([bytes], { type: variant.contentType }));
          this.seeded.add(attachmentId);
        }
        const uploaded = declared.filter((name) => !result.missingVariants.includes(name));
        attachment = this.recordAttachment(conversationId, clientMessageId, index, { uploaded: uploaded.includes(variant.variant) ? uploaded : [...uploaded, variant.variant] });
      }
      attachmentIds.push(attachment.attachmentId!);
      if (description.file) {
        files.push({ conversationId, clientMessageId, attachmentId: attachment.attachmentId!, name: description.name, file: description.file, chunkSize: attachment.chunkSize ?? 0, sent: false });
      }
    }
    // Before the send: its message can arrive, and take the pending one away, ahead of the answer.
    this.handoffs.add(files);
    const { message } = await this.api
      .send(conversationId, {
        clientMessageId,
        body: item.body,
        replyToMessageId: item.replyTo?.id,
        ...(attachmentIds.length ? { attachmentIds } : {}),
        ...(item.library ? { libraryItemId: item.library.itemId } : {}),
      })
      .catch((error: unknown) => {
        throw new StepFailure("send", error);
      });
    return message;
  }

  /** After a send: keep the list variant of each image in the cache, then let the files go. */
  private async finishAttachments(item: PendingMessage, message: ChatMessage) {
    const sent = message.attachments ?? [];
    for (const [index, attachment] of (item.attachments ?? []).entries()) {
      const id = attachment.attachmentId ?? sent[index]?.id;
      // Uploaded in an earlier session, so not seeded while uploading.
      if (id && this.attachments && !this.seeded.has(id)) {
        const variant = attachment.description.variants.find((candidate) => candidate.variant === LIST_VARIANT);
        if (variant) {
          await this.attachments.readVariant(attachment.handle, variant.variant).then(
            (bytes) => this.attachments?.seed(id, variant.variant, new Blob([bytes], { type: variant.contentType })),
            () => undefined,
          );
        }
      }
      if (id) this.seeded.delete(id);
      if (attachment.handle) await this.attachments?.discard(attachment.handle).catch(() => undefined);
    }
  }

  private pump(conversationId: string) {
    if (this.disposed || this.sending.has(conversationId) || this.sendTimers.has(conversationId)) return;
    const conversation = this.state.conversations[conversationId];
    const item = conversation && nextToSend(conversation.pending);
    if (!item) return;
    this.sending.add(conversationId);
    if (!this.firstAttemptAt.has(item.clientMessageId)) this.firstAttemptAt.set(item.clientMessageId, this.now());
    this.set(updatePending(this.state, conversationId, item.clientMessageId, { state: "sending", attempts: item.attempts + 1 }));
    void this.deliver(conversationId, item.clientMessageId).then(
      (message) => {
        this.sending.delete(conversationId);
        this.firstAttemptAt.delete(item.clientMessageId);
        const sent = this.pendingItem(conversationId, item.clientMessageId) ?? item;
        // First, so the message is drawn with its files already on their way.
        this.handOff(item.clientMessageId);
        // The event for this message may already have been applied; merging is by id.
        let reduced = applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true);
        reduced = { state: removePending(reduced.state, conversationId, item.clientMessageId), effects: reduced.effects };
        this.apply(reduced);
        if (sent.attachments?.length) void this.finishAttachments(sent, message);
        this.pump(conversationId);
      },
      (thrown: unknown) => {
        this.sending.delete(conversationId);
        if (thrown instanceof Withdrawn) {
          this.firstAttemptAt.delete(item.clientMessageId);
          this.pump(conversationId);
          return;
        }
        const step = thrown instanceof StepFailure ? thrown.step : "send";
        const error = thrown instanceof StepFailure ? thrown.cause : thrown;
        const file = thrown instanceof StepFailure && thrown.file;
        const current = this.pendingItem(conversationId, item.clientMessageId) ?? item;
        const attempts = item.attempts + 1;
        const failure = current.attachments?.length
          ? classifySendFailure(error, attempts, { step, reuploaded: current.reuploaded, file })
          : classifySendFailure(error, attempts);
        if (failure.kind === "reupload") {
          // The server purged the uploads while the message waited. Start them over, once.
          this.handoffs.forgetMessage(item.clientMessageId);
          this.set(updatePending(this.state, conversationId, item.clientMessageId, {
            reuploaded: true,
            attachments: current.attachments?.map((attachment) => ({ ...attachment, attachmentId: undefined, chunkSize: undefined, uploaded: [], clientUploadId: newClientMessageId() })),
          }));
          this.pump(conversationId);
          return;
        }
        const started = this.firstAttemptAt.get(item.clientMessageId) ?? this.now();
        if (failure.kind === "retry" && this.now() - started + failure.delayMs <= SEND_RETRY_WINDOW_MS) {
          // It stays "sending" and holds its place; the ones behind it wait.
          this.sendTimers.set(conversationId, this.later(() => {
            this.sendTimers.delete(conversationId);
            this.pump(conversationId);
          }, failure.delayMs));
          return;
        }
        this.firstAttemptAt.delete(item.clientMessageId);
        const message = failure.kind === "fail" ? failure.message : failure.kind === "signedOut" ? "You were signed out before this was sent." : "Couldn’t reach the server.";
        this.set(updatePending(this.state, conversationId, item.clientMessageId, { state: "failed", error: message }));
        if (failure.kind === "signedOut") {
          this.onSignedOut?.();
          return;
        }
        this.pump(conversationId);
      },
    );
  }

  // ---- changing and removing messages ---------------------------------------------------


  setReactionLimits(limits: ReactionLimits | null) {
    this.reactionLimits = limits;
  }

  async react(conversationId: string, messageId: string, emoji: string) {
    const conversation = this.state.conversations[conversationId];
    const before = conversation?.messages.find((message) => message.id === messageId);
    if (!this.reactionLimits || !conversation?.summary.canSend || !before || before.deletedAt || before.kind !== "text") return;
    const previous = before.reactions ?? [];
    const add = !previous.some((reaction) => reaction.emoji === emoji && reaction.userIds.includes(this.me.id));
    const reactions = toggledReactions(previous, this.me.id, emoji, this.reactionLimits.maxPerPerson);
    this.set(setReactionsLocally(this.state, conversationId, messageId, reactions));
    if (add) recordEmoji(emoji);
    try {
      const { message } = await this.api.react(conversationId, messageId, emoji, add);
      this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
    } catch (failure) {
      const current = this.state.conversations[conversationId]?.messages.find((message) => message.id === messageId);
      // A newer event or a later local toggle must not be undone by this request.
      if (current?.changedSeq === before.changedSeq && current.reactions === reactions) {
        this.set(setReactionsLocally(this.state, conversationId, messageId, previous));
      }
      throw failure;
    }
  }

  /**
   * Sends a poll. It skips the outbox: the dialog it is written in stays open until the
   * server has it, and shows the reason when it is refused.
   */
  async sendPoll(conversationId: string, poll: ChatPollDraft, replyTo?: ChatReplyRef) {
    const { message } = await this.api.send(conversationId, { clientMessageId: newClientMessageId(), body: "", replyToMessageId: replyTo?.id, poll });
    this.apply(applyOwnMessage(this.state, message, true));
  }

  /** Sets my choices in a poll; none takes my vote back. */
  async votePoll(conversationId: string, messageId: string, options: number[]) {
    const { message } = await this.api.votePoll(conversationId, messageId, options);
    this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
  }

  /** Changes what leaves the chat from a poll I asked. Its copies follow at once. */
  async setPollPrivacy(conversationId: string, messageId: string, privacy: ChatPollPrivacy) {
    const { message } = await this.api.setPollPrivacy(conversationId, messageId, privacy);
    this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
  }

  /** Ends a poll I asked. */
  async closePoll(conversationId: string, messageId: string) {
    const { message } = await this.api.closePoll(conversationId, messageId);
    this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
  }

  /**
   * Pins or unpins a message in a text room. Nothing changes on screen until the server
   * agrees; a refusal (the room is full, no right to) is thrown for the caller to show.
   */
  async setPinned(conversationId: string, messageId: string, pinned: boolean) {
    const { message } = await this.api.pinMessage(conversationId, messageId, pinned);
    this.pinChanges.set(conversationId, (this.pinChanges.get(conversationId) ?? 0) + 1);
    this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
  }

  /**
   * Fetches a text room's pinned messages, for the list that shows them. While the list is
   * held, every copy of a message that arrives keeps it in step; each look fetches it
   * again in case something was missed while the stream was down.
   */
  async loadPins(conversationId: string) {
    const conversation = this.state.conversations[conversationId];
    if (this.disposed || !conversation || conversation.summary.kind !== "nest" || this.pinsFetching.has(conversationId)) return;
    this.pinsFetching.add(conversationId);
    this.set(setPinsLoading(this.state, conversationId));
    const changes = this.pinChanges.get(conversationId) ?? 0;
    try {
      const { pins } = await this.api.listPins(conversationId);
      // A pin or unpin of mine answered meanwhile: the list held is newer than this one.
      const overtaken = changes !== (this.pinChanges.get(conversationId) ?? 0) && this.state.conversations[conversationId]?.pins?.status === "loaded";
      if (!overtaken) this.set(applyPins(this.state, conversationId, pins ?? []));
    } catch (error) {
      if (this.handleSignedOut(error)) return;
      this.set(setPinsFailed(this.state, conversationId, failureText(error, "Couldn’t load the pinned messages. Check your connection, then try again.")));
    } finally {
      this.pinsFetching.delete(conversationId);
    }
  }

  async edit(conversationId: string, messageId: string, body: string) {
    const { message } = await this.api.edit(conversationId, messageId, body.trim());
    this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
  }

  async removeLinkPreview(conversationId: string, messageId: string) {
    const { message } = await this.api.removeLinkPreview(conversationId, messageId);
    this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
  }

  async deleteForEveryone(conversationId: string, messageId: string) {
    // Read first: the event can empty the message before the answer comes.
    const before = this.state.conversations[conversationId]?.messages.find((item) => item.id === messageId);
    const { message } = await this.api.deleteForEveryone(conversationId, messageId);
    for (const attachment of before?.attachments ?? []) {
      if (attachment.kind === "file" && !before?.origin) void this.attachments?.abandonFile?.(attachment.id).catch(() => undefined);
    }
    this.apply(applyOwnMessage(this.state, message, this.atBottom.get(conversationId) ?? true));
  }

  async deleteForMe(conversationId: string, messageId: string) {
    const { hideRev, unreadCount } = await this.api.deleteForMe(conversationId, messageId);
    this.apply(removeMessageLocally(this.state, conversationId, messageId, hideRev, unreadCount));
  }

  // ---- reading and typing ---------------------------------------------------------------

  /**
   * The person has seen the conversation up to `seq`. The count updates at once; the
   * server is told shortly after, once, with the furthest position reached.
   */
  markRead(conversationId: string, seq: number) {
    const conversation = this.state.conversations[conversationId];
    if (!conversation || seq <= conversation.summary.readSeq) return;
    this.set(markReadLocally(this.state, conversationId, seq));
    this.readTargets.set(conversationId, Math.max(this.readTargets.get(conversationId) ?? 0, seq));
    if (this.readTimers.has(conversationId)) return;
    this.readTimers.set(conversationId, this.later(() => {
      this.readTimers.delete(conversationId);
      const target = this.readTargets.get(conversationId) ?? 0;
      this.readTargets.delete(conversationId);
      void this.api.markRead(conversationId, target).then(
        ({ readSeq, unreadCount }) => {
          this.apply(applyEvent(this.state, { type: "conversation.read", conversationId, userId: this.me.id, readSeq, unreadCount }, this.now()));
        },
        (error) => {
          // The position is still ahead locally; the next read or the next list fixes it.
          this.handleSignedOut(error);
        },
      );
    }, READ_DEBOUNCE_MS));
  }

  /** Call while the person is writing. The server is told at most once every few seconds. */
  typing(conversationId: string) {
    const last = this.lastTypingAt.get(conversationId) ?? 0;
    if (this.now() - last < TYPING_INTERVAL_MS || !this.state.conversations[conversationId]?.summary.canSend) return;
    this.lastTypingAt.set(conversationId, this.now());
    void this.api.typing(conversationId).catch(() => undefined);
  }

  private scheduleTypingExpiry() {
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
    }
    const expiry = nextTypingExpiry(this.state);
    if (expiry === null) return;
    this.typingTimer = setTimeout(() => {
      this.typingTimer = null;
      this.set(expireTyping(this.state, this.now()));
    }, Math.max(expiry - this.now(), 0) + 20);
  }

  // ---- conversations ---------------------------------------------------------------------

  private take(result: { conversation: ChatConversation; members?: ChatMember[] }): ChatConversation {
    this.apply(applySummary(this.state, result.conversation, result.members));
    return result.conversation;
  }

  /** Returns the direct message with someone, creating it if there is none. */
  async openDM(userId: string) {
    return this.take(await this.api.openDM(userId));
  }

  /** Returns my Saved messages, creating it if there is none. */
  async openSaved() {
    return this.take(await this.api.openSaved());
  }

  /** Copies a message into Saved messages and returns the copy, new or already there. */
  saveMessage(messageId: string) {
    return this.saveMessages([messageId]);
  }

  /** Copies several messages into Saved messages. */
  async saveMessages(messageIds: string[]) {
    const { conversationId, saved, alreadySaved } = await this.api.saveMessages(messageIds);
    // The copy itself arrives as an event; a Saved messages this store has not met needs its row.
    if (!this.state.conversations[conversationId]) await this.fetchSummary(conversationId);
    return { conversationId, copy: saved[0] ?? alreadySaved[0], already: saved.length === 0 };
  }

  /** Forwards messages. `to` is null for a Saved messages that has not been created yet. */
  async forward(input: Omit<ForwardInput, "to"> & { to: string | null }) {
    const to = input.to ?? (await this.openSaved()).id;
    const result = await this.api.forward({ ...input, to });
    // The copies arrive as events; a conversation this store has not met needs its row.
    if (!this.state.conversations[to]) await this.fetchSummary(to);
    return result;
  }

  async createGroup(name: string, memberIds: string[]) {
    return this.take(await this.api.createGroup(name, memberIds));
  }

  async rename(conversationId: string, patch: { name?: string; topic?: string }) {
    return this.take(await this.api.updateConversation(conversationId, patch));
  }

  /** Lets members of a text room pin messages too, or stops them. The server writes the change into the room. */
  async setMembersCanPin(conversationId: string, on: boolean) {
    return this.take(await this.api.updateConversation(conversationId, { membersCanPin: on }));
  }

  async addMembers(conversationId: string, userIds: string[]) {
    return this.take(await this.api.addMembers(conversationId, userIds));
  }

  async removeMember(conversationId: string, userId: string) {
    await this.api.removeMember(conversationId, userId);
    if (userId === this.me.id) {
      this.set(removeConversation(this.state, conversationId));
      this.forget(conversationId);
    } else {
      void this.fetchSummary(conversationId);
    }
  }

  leave(conversationId: string) {
    return this.removeMember(conversationId, this.me.id);
  }

  async deleteConversation(conversationId: string) {
    await this.api.deleteConversation(conversationId);
    this.set(removeConversation(this.state, conversationId));
    this.forget(conversationId);
  }

  async setNotify(conversationId: string, on: boolean) {
    const summary = this.state.conversations[conversationId]?.summary;
    if (summary) this.take(await this.api.setNotify(conversationId, modeFor(summary.kind, on)));
  }

  async setArchived(conversationId: string, archived: boolean) {
    this.take(await this.api.setArchived(conversationId, archived));
  }

  /** Empties a conversation for me only. A direct message also leaves my list. */
  async clear(conversationId: string) {
    const kind = this.state.conversations[conversationId]?.summary.kind;
    await this.api.clearConversation(conversationId);
    if (kind === "dm") {
      this.set(removeConversation(this.state, conversationId));
      this.forget(conversationId);
    } else {
      await this.fetchSummary(conversationId);
    }
  }

  async setReadSwitch(key: "readDm" | "readGroup" | "readPrivateSpace" | "readPublicSpace", value: boolean) {
    const { settings } = await this.api.updateSettings({ [key]: value });
    this.set(setSettings(this.state, settings));
    this.refreshList();
  }

  // ---- tree layout -----------------------------------------------------------------------

  async loadLayout(treeId: string) {
    const ticket = ++this.layoutTicket;
    return this.takeLayout(ticket, (await this.api.treeLayout(treeId)).layout);
  }

  /** Drops an answer that something asked later, for example because access changed, has overtaken. */
  private takeLayout(ticket: number, layout: TreeLayout): TreeLayout {
    if (ticket < (this.layoutTaken.get(layout.treeId) ?? 0)) return this.state.layouts[layout.treeId] ?? layout;
    this.layoutTaken.set(layout.treeId, ticket);
    this.set(setLayout(this.state, layout));
    return layout;
  }

  async saveLayout(treeId: string, layout: { categories: string[]; items: Array<{ kind: "voice" | "text"; id: string; categoryId?: string }> }) {
    const ticket = ++this.layoutTicket;
    return this.takeLayout(ticket, (await this.api.saveTreeLayout(treeId, layout)).layout);
  }

  async createCategory(treeId: string, name: string) {
    const { category } = await this.api.createCategory(treeId, name);
    await this.loadLayout(treeId);
    return category;
  }

  async renameCategory(treeId: string, categoryId: string, name: string) {
    await this.api.renameCategory(treeId, categoryId, name);
    await this.loadLayout(treeId);
  }

  async deleteCategory(treeId: string, categoryId: string) {
    await this.api.deleteCategory(treeId, categoryId);
    await this.loadLayout(treeId);
  }

  async createTextNest(treeId: string, name: string, categoryId?: string) {
    const { conversation } = await this.api.createTextNest(treeId, name, categoryId);
    this.apply(applySummary(this.state, conversation));
    await this.loadLayout(treeId);
    return conversation;
  }

  // ---- ending ----------------------------------------------------------------------------

  /** Stops everything. With `signingOut`, unsent messages are discarded too. */
  dispose(signingOut = false) {
    if (signingOut) {
      for (const conversation of Object.values(this.state.conversations)) {
        for (const item of conversation.pending) this.discardFiles(item);
      }
    }
    this.disposed = true;
    for (const timer of [this.listTimer, this.typingTimer, ...this.changesTimers.values(), ...this.sendTimers.values(), ...this.readTimers.values(), ...this.handoffTimers]) {
      if (timer) clearTimeout(timer);
    }
    this.listeners.clear();
    this.incoming.clear();
    this.incomingIds.clear();
    if (signingOut && this.storage) clearOutbox(this.storage, this.outboxScope);
  }
}
