import { memo, useRef, useState, type ReactNode } from "react";
import { AlertCircle, Bookmark, CalendarClock, Check, CheckCircle2, CircleStop, Shield, Copy, CornerUpLeft, Download, EyeOff, Forward, Images, MoreHorizontal, Pencil, Pin, PinOff, SmilePlus, Trash2, Users } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { toast } from "@/components/ui/toast";
import { Tooltip } from "@/components/ui/tooltip";
import { api } from "@/lib/api";
import { canShow, captionedWidth, IMAGE_MAX_WIDTH, imagesWidth, messageExcerpt, onlyPictures, summaryOf } from "@/lib/chat/attachments";
import type { ReactionLimits } from "@/lib/chat/attachments";
import { personStyle } from "@/lib/personColor";
import { preloadEmoji } from "@/lib/emoji/data";
import { recentEmoji, recordEmoji } from "@/lib/emoji/prefs";
import { bodyDirection, timePlace, type Direction, type TimePlace } from "@/lib/chat/timePlacement";
import { failureText } from "@/lib/chat/errors";
import { pinActions, pinTooltip } from "@/lib/chat/pins";
import { libraryApi } from "@/lib/library/libraryApi";
import { copyAttachment, saveAttachment } from "@/lib/chat/imageActions";
import { excerptOf } from "@/lib/chat/reducer";
import { emojiOnlyCount } from "@/lib/chat/format";
import { eventCancelledLine, eventInviteLine, systemLine, UNKNOWN_RAVEN_MESSAGE } from "@/lib/chat/text";
import { repeatText } from "@/lib/events";
import { boardTime } from "@/lib/notes";
import { Button } from "@/components/ui/button";
import { clockTime, fullTime, listTime } from "@/lib/chat/time";
import type { ChatAttachment, ChatMessage, ChatOrigin, ChatPin, ChatPollPrivacy, ChatReplyRef, ChatSystemPayload, PendingMessage } from "@/lib/chat/types";
import { NestGlyph } from "@/shells/ravenv1/atoms";
import { returnFocusToKeyboardOnly } from "@/lib/focusHandoff";
import { cn } from "@/lib/utils";
import { MessageAttachments, PendingAttachments } from "./Attachments";
import { LibraryMedia } from "@/components/library/LibraryMedia";
import { libraryBox } from "@/lib/library/types";
import { RavenAvatar, SystemBadge } from "./ConversationRow";
import { LinkPreviewCard } from "./LinkPreview";
import { PollCard } from "./Poll";
import { PollPrivacyDialog } from "./PollDialog";
import { EmojiPicker } from "./EmojiPicker";
import { Reactions } from "./Reactions";
import { MessageText, type MentionContext } from "./MessageText";
import { mentionsAsText, mentionsUser, type MentionResolver } from "@/lib/chat/mentions";
import { canCopy } from "@/lib/chat/selection";
import { useSwipeToReply } from "./useSwipeToReply";

/** What stands above a message without being part of it. */
function Decorations({ dayHeading, newDivider }: { dayHeading?: string; newDivider?: boolean }) {
  return (
    <>
      {dayHeading ? (
        <div className="flex justify-center pb-2 pt-4">
          <span className="rounded-full bg-secondary px-2.5 py-0.5 text-caption text-muted-foreground">{dayHeading}</span>
        </div>
      ) : null}
      {newDivider ? (
        <div className="flex items-center gap-3 pb-2 pt-3" role="separator" aria-label="New messages">
          <span className="h-px flex-1 bg-border" />
          <span className="text-caption font-medium text-muted-foreground">New messages</span>
          <span className="h-px flex-1 bg-border" />
        </div>
      ) : null}
    </>
  );
}

/** The quoted line above a reply. Clicking it goes to the original when there is one to go to. */
function ReplyQuote({ reply, resolve, onOpen }: { reply: ChatReplyRef; /** Names the people and nests the original mentions. */ resolve?: MentionResolver; onOpen?: () => void }) {
  const text = reply.unavailable ? "Original message isn’t available" : reply.deleted ? "Message deleted" : mentionsAsText(messageExcerpt(reply.excerpt, reply.attachments), resolve);
  const person = reply.senderId && !reply.unavailable ? reply.senderId : undefined;
  const content = (
    <>
      {reply.senderName && !reply.unavailable ? <span className={cn("block truncate text-caption font-semibold", person && "raven-person-name")}><bdi>{reply.senderName}</bdi></span> : null}
      {/* The excerpt reads in its own direction but lines up with the name and the bar, not
          with the far edge: match-parent aligns to the start of the quote, not of the text. */}
      <span dir="auto" className={cn("block truncate text-small [text-align:-webkit-match-parent]", reply.unavailable || reply.deleted ? "italic text-subtle" : "raven-bubble-quiet")}>{text}</span>
    </>
  );
  // The bar and the name are in their colour, so a reply shows whose words it answers.
  const className = cn("mb-1 mt-0.5 block w-full min-w-0 rounded-chip border-s-[3px] bg-foreground/[0.07] py-1 pe-2.5 ps-2 text-start", person ? "raven-person raven-person-edge" : "border-subtle");
  const style = person ? personStyle(person) : undefined;
  if (!onOpen || reply.unavailable || !reply.seq) return <div className={className} style={style}>{content}</div>;
  return (
    <button type="button" onClick={onOpen} aria-label="Go to the original message" className={cn(className, "transition-colors hover:bg-foreground/[0.11]")} style={style}>
      {content}
    </button>
  );
}

/**
 * The caption above a copied message: who wrote it, the chat it came from when this viewer
 * may know that, and when. The sender opens their profile; the chat opens at the original.
 */
export function ForwardedFrom({ origin, onOpenPerson, onOpenSource }: { origin: ChatOrigin; onOpenPerson?: (userId: string) => void; onOpenSource?: (conversationId: string, seq: number) => void }) {
  const { senderId, senderName, source } = origin;
  const person = senderName ? (
    <>
      <Avatar name={senderName} src={senderId ? api.userAvatarUrl(senderId) : undefined} className="h-3.5 w-3.5 text-[8px]" />
      <bdi className="min-w-0 truncate">{senderName}</bdi>
    </>
  ) : null;
  const doorway = "inline-flex min-w-0 max-w-full items-center gap-1 rounded-chip border border-subtle/50 px-1.5 leading-5";
  const place = source ? (
    <>
      {source.kind === "dm" && source.peerId ? (
        <Avatar name={source.name} person={source.peerId} src={api.userAvatarUrl(source.peerId)} className="h-3.5 w-3.5 text-[8px]" />
      ) : source.kind === "group" ? (
        <Users className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden />
      ) : (
        <NestGlyph kind="text" className="h-3.5 w-3.5 text-subtle" />
      )}
      <bdi className="min-w-0 truncate">{source.name}</bdi>
    </>
  ) : null;
  return (
    <div className="mb-1 flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-caption text-muted-foreground">
      <Forward className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden />
      {person ? <span className="sr-only">Forwarded from</span> : <span>Forwarded</span>}
      {person && senderId && onOpenPerson ? (
        <button type="button" onClick={() => onOpenPerson(senderId)} aria-label={`Open ${senderName}’s profile`} className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-chip hover:underline">{person}</button>
      ) : person ? (
        <span className="inline-flex min-w-0 max-w-full items-center gap-1">{person}</span>
      ) : null}
      {source && onOpenSource ? (
        <button type="button" onClick={() => onOpenSource(source.conversationId, source.seq)} aria-label={`Open ${source.name} at this message`} className={cn(doorway, "transition-colors hover:border-subtle hover:bg-secondary/60")}>{place}</button>
      ) : place ? (
        <span className={doorway}>{place}</span>
      ) : null}
      <time dateTime={origin.createdAt} title={fullTime(origin.createdAt)} className="tabular-nums text-subtle">{listTime(Date.parse(origin.createdAt))}</time>
    </div>
  );
}

export type DeliveryStatus = "waiting" | "sent" | "read";

export interface MessageRowProps {
  message: ChatMessage;
  /** This message has not been acknowledged by the server yet; `message` is made from it. */
  pending?: PendingMessage;
  onRetry?: (pending: PendingMessage) => void;
  onDiscard?: (pending: PendingMessage) => void;
  mine: boolean;
  me: string;
  /** Leave room for avatars: true where more than two people talk. */
  withAvatars: boolean;
  /** Show who wrote it: on the first message of a run, where there are avatars. */
  showSender: boolean;
  continuation: boolean;
  /** The last message of a run: it has the run's corner, and the sender's picture beside it. */
  last?: boolean;
  /** Names the run, so its picture can stay where it is while the run goes on. */
  run?: string;
  status?: DeliveryStatus;
  /** The current copy of the message this replies to, when it is loaded. */
  parent?: ChatMessage;
  canReply: boolean;
  reactionLimits?: ReactionLimits | null;
  nameOf?: (id: string) => string;
  onReact?: (emoji: string) => Promise<void>;
  canEdit: boolean;
  canDeleteForEveryone: boolean;
  dayHeading?: string;
  newDivider?: boolean;
  highlighted?: boolean;
  onReply: (message: ChatMessage) => void;
  onEdit: (message: ChatMessage) => void;
  /** Takes the link preview off this message for everyone. Set on your own messages. */
  onRemoveLinkPreview?: () => Promise<void>;
  /** Sets my choices in this message's poll. */
  onVote?: (options: number[]) => Promise<void>;
  /** Ends this message's poll. Set on your own polls. */
  onClosePoll?: () => Promise<void>;
  /** Changes what leaves the chat from this message's poll. Set on your own polls. */
  onPollPrivacy?: (privacy: ChatPollPrivacy) => Promise<void>;
  /**
   * Pins or unpins this message. Set only in a text room of a server that has pins;
   * `pinActions` decides which, if either, the menu offers.
   */
  onPin?: (pinned: boolean) => Promise<void>;
  /** The viewer may pin here: they manage the room, or the room lets members pin. */
  canPin?: boolean;
  /** The viewer manages the room: they may unpin any message. */
  canManagePins?: boolean;
  onRemoveForMe: (message: ChatMessage) => void;
  onDeleteForEveryone: (message: ChatMessage) => void;
  onOpenReply: (seq: number) => void;
  /** Opens the viewer on one of the message's images. */
  onOpenImage: (message: ChatMessage, attachment: ChatAttachment) => void;
  /** Opens the sender's profile page. Without it the avatar and name are plain. */
  onOpenPerson?: (userId: string) => void;
  /** Opens a space's lobby, from an event invitation. Without it the card has no button. */
  onOpenSpace?: (treeId: string) => void;
  /** Adds the message to Saved messages. Without it the menu does not offer that. */
  onSave?: (message: ChatMessage) => void;
  /** Opens the chat a copy came from, at the original. */
  onOpenSource?: (conversationId: string, seq: number) => void;
  /** Opens the forward picker for this message. Without it the menu does not offer that. */
  onForward?: (message: ChatMessage) => void;
  /** Starts choosing messages, with this one chosen. */
  onSelect?: (message: ChatMessage) => void;
  /** Selection mode: clicking the row chooses it, and nothing in it acts. */
  selecting?: boolean;
  selected?: boolean;
  onToggleSelected?: (message: ChatMessage, shift: boolean) => void;
  /** Saved messages has one reader, so there is one way to delete. */
  inSaved?: boolean;
  /** Draws mentions; without it they show as unknown. */
  mentions?: MentionContext;
}

/** A sender's face or name; opens their profile when the conversation can. */
function PersonLink({ message, onOpenPerson, className, children }: { message: ChatMessage; onOpenPerson?: (userId: string) => void; className?: string; children: ReactNode }) {
  if (!onOpenPerson) return <>{children}</>;
  return (
    <button type="button" onClick={() => onOpenPerson(message.senderId)} aria-label={`Open ${message.senderName}’s profile`} className={cn("max-w-full rounded-control text-start", className)}>
      {children}
    </button>
  );
}

/** A pinned message's quiet mark, beside its time. The tooltip says who pinned it and when. */
function PinMark({ pin, me }: { pin: ChatPin; me: string }) {
  const label = pinTooltip(pin, me);
  return (
    <Tooltip label={label}>
      <span role="img" aria-label={label} className="flex items-center">
        <Pin className="h-3.5 w-3.5" aria-hidden />
      </span>
    </Tooltip>
  );
}

const TICK_WORDS: Record<DeliveryStatus, string> = { waiting: "Sending", sent: "Sent", read: "Read" };

/** One drawing whose lines move between the three states, so a message being sent never blinks. */
function Tick({ status }: { status: DeliveryStatus }) {
  return (
    <svg className="raven-tick" data-state={status} viewBox="0 0 16 12" role="img" aria-label={TICK_WORDS[status]}>
      <path data-part="clock" d="M8 3v3.5l2 1M8 1.2a4.8 4.8 0 1 0 0 9.6 4.8 4.8 0 0 0 0-9.6z" />
      <path data-part="first" pathLength="1" d="m2 6.5 2.5 2.5 5-6" />
      <path data-part="second" pathLength="1" d="m8 8.5.6.5 5-6" />
    </svg>
  );
}

/** The message just jumped to. The style is spelled out because `cn` takes "outline" and "outline-2" for the same thing and keeps one. */
const MARKED = "[outline-style:solid] outline-2 outline-ring";

const META_PLACE: Record<TimePlace, string> = {
  // On the last line of text: 16 px in a line of 22, set down so the two share a baseline.
  line: "raven-meta float-end ms-2.5 mt-1",
  below: "raven-meta mt-1 justify-end",
  // Over a picture the colours behind are anyone's guess, so it gets a scrim.
  over: "pointer-events-none absolute bottom-1.5 right-1.5 rounded-chip bg-black/55 px-1.5 text-white backdrop-blur-md",
};

/** The time, and for my own messages how far it has got. Spans, since it stands inside a line of text. */
function MessageMeta({ message, me, deleted, status, failed, place, dir, className }: { message: ChatMessage; me: string; deleted: boolean; status?: DeliveryStatus; failed?: boolean; place: TimePlace; dir?: Direction; className?: string }) {
  return (
    <span dir={dir} className={cn("flex h-4 select-none items-center gap-1 whitespace-nowrap text-caption", META_PLACE[place], className)}>
      {message.pin && !deleted ? <PinMark pin={message.pin} me={me} /> : null}
      {message.editedAt && !deleted ? <span title={`Edited ${fullTime(message.editedAt)}`}>edited</span> : null}
      <time dir="ltr" dateTime={message.createdAt} title={fullTime(message.createdAt)} className="tabular-nums">{clockTime(message.createdAt)}</time>
      {failed ? <AlertCircle className={cn("h-3.5 w-3.5", place !== "over" && "text-destructive")} role="img" aria-label="Not sent" /> : status && !deleted ? <Tick status={status} /> : null}
    </span>
  );
}

/**
 * A message from Raven or the server admin, in the Raven contact. It comes from Raven, not
 * from the person it is addressed to, whatever sender the server records. The admin's words
 * are plain text: they are shown as written, never parsed for mentions or formatting.
 */
function RavenMessageRow({ message, dayHeading, newDivider, onOpenSpace }: { message: ChatMessage; dayHeading?: string; newDivider?: boolean; onOpenSpace?: (treeId: string) => void }) {
  const system = message.system;
  const admin = system?.type === "admin";
  return (
    <div>
      <Decorations dayHeading={dayHeading} newDivider={newDivider} />
      <div className="flex items-start gap-2 pt-2.5">
        <RavenAvatar className="h-[34px] w-[34px] self-end" />
        <div data-bubble className="raven-bubble min-w-0 max-w-[min(100%,34rem)] rounded-panel rounded-bl-[5px] bg-bubble-theirs px-3 pb-2 pt-[7px]">
          <div className="flex items-center gap-1.5 text-caption">
            <span className="font-medium text-muted-foreground">Raven</span>
            <SystemBadge />
            {system?.type === "event" && system.updated && !system.cancelled ? <span className="shrink-0 rounded-full bg-accent px-1.5 text-caption text-foreground">Updated</span> : null}
          </div>
          {system?.type === "event" ? (
            <EventInvitation system={system} onOpenSpace={onOpenSpace} />
          ) : admin ? (
            <>
              <p className="pt-0.5 text-caption text-subtle">From the server admin</p>
              <p dir="auto" className="whitespace-pre-wrap break-words text-[15px] leading-[22px] text-foreground">{message.system?.text ?? ""}</p>
            </>
          ) : (
            <p className="text-body text-muted-foreground">{UNKNOWN_RAVEN_MESSAGE}</p>
          )}
          <time className="raven-meta mt-1 block text-end text-caption tabular-nums" dateTime={message.createdAt} title={fullTime(message.createdAt)}>{clockTime(message.createdAt)}</time>
        </div>
      </div>
    </div>
  );
}

/** Raven's message about an event: who invited you to what, when and where. Times are the viewer's own. */
function EventInvitation({ system, onOpenSpace }: { system: ChatSystemPayload; onOpenSpace?: (treeId: string) => void }) {
  if (system.cancelled) return <p dir="auto" className="pt-0.5 text-body text-foreground">{eventCancelledLine(system)}</p>;
  const repeats = repeatText(system.rrule ?? null);
  const when = [system.startsAt ? boardTime(system.startsAt) : "", repeats].filter(Boolean).join(" · ");
  return (
    <div className="pt-0.5">
      <p dir="auto" className="text-body text-foreground">{eventInviteLine(system)}</p>
      {when ? <p className="mt-1 flex items-center gap-1.5 text-small text-muted-foreground"><CalendarClock className="h-3.5 w-3.5 shrink-0 text-subtle" aria-hidden />{when}</p> : null}
      {system.target?.name ? (
        <p className="mt-0.5 flex items-center gap-1.5 text-small text-muted-foreground">
          <NestGlyph kind={system.target.kind === "text" ? "text" : "voice"} className="h-3.5 w-3.5 shrink-0 text-subtle" />
          <bdi className="min-w-0 truncate">{system.target.name}</bdi>
        </p>
      ) : null}
      {onOpenSpace && system.treeId ? (
        <Button size="sm" variant="outline" className="mt-2" onClick={() => onOpenSpace(system.treeId!)}>
          Open <bdi className="ms-1 min-w-0 truncate">{system.space}</bdi>
        </Button>
      ) : null}
    </div>
  );
}

/** One message in a conversation. */
export const MessageRow = memo(function MessageRow(props: MessageRowProps) {
  const { message, mine, showSender, continuation, parent } = props;
  const [menuOpen, setMenuOpen] = useState(false);
  // The picture that was right-clicked, which Save and Copy are then about.
  const [menuPicture, setMenuPicture] = useState<string | null>(null);
  // Reply and Edit move to the composer. An open menu keeps focus to itself and hands it to
  // its trigger as it closes, so they wait until it has closed.
  const writeAfterMenu = useRef<(() => void) | null>(null);
  const [reactionOpen, setReactionOpen] = useState(false);
  // The menu hands over to the drawer once it has closed, so the two never fight over focus.
  const reactAfterMenu = useRef(false);
  const { pending } = props;
  const [privacyOpen, setPrivacyOpen] = useState(false);
  // Swipe left to reply, wherever the Reply button would show.
  const swipe = useSwipeToReply({
    disabled: !props.canReply || Boolean(pending) || message.kind === "system" || Boolean(message.deletedAt) || Boolean(props.selecting),
    onReply: () => props.onReply(message),
  });

  if (message.kind === "system" && message.system?.type) {
    return <RavenMessageRow message={message} dayHeading={props.dayHeading} newDivider={props.newDivider} onOpenSpace={props.onOpenSpace} />;
  }
  if (message.kind === "system") {
    return (
      <div>
        <Decorations dayHeading={props.dayHeading} newDivider={props.newDivider} />
        <p className="py-1.5 text-center text-caption text-muted-foreground"><bdi>{systemLine(message.system, message.senderId, message.senderName, props.me)}</bdi></p>
      </div>
    );
  }

  const deleted = Boolean(message.deletedAt);
  // A reply shows the original as it is now when that is on screen, and otherwise as it
  // was when this message was fetched.
  const reply: ChatReplyRef | undefined = message.replyTo && parent
    ? { id: parent.id, seq: parent.seq, senderId: parent.senderId, senderName: parent.senderName, deleted: Boolean(parent.deletedAt), excerpt: parent.deletedAt ? undefined : excerptOf(parent.body), attachments: parent.deletedAt ? undefined : summaryOf(parent) }
    : message.replyTo;
  const attachments = !deleted ? message.attachments ?? [] : [];
  const failed = pending?.state === "failed";
  const waitingFiles = pending?.attachments ?? [];
  const library = pending?.library;
  const hasText = message.body.trim() !== "";
  // Pictures with nothing to say about them stand on their own, without a bubble.
  const origin = !deleted ? message.origin : undefined;
  const poll = !deleted ? message.poll : undefined;
  const holdsFiles = attachments.length > 0 || waitingFiles.length > 0 || Boolean(library);
  const bareEmoji = !deleted && !poll && !origin && !holdsFiles && !reply && emojiOnlyCount(message.body) > 0;
  const pictures = Boolean(library) || onlyPictures(pending ? waitingFiles.map(({ kind }) => ({ kind, source: "stored" as const })) : attachments);
  const barePictures = !origin && holdsFiles && !hasText && !reply && pictures;
  const bare = bareEmoji || barePictures;
  const shown = attachments.filter(canShow);
  // The server copies a file only once it has all of it.
  const copyable = canCopy(message);
  const images = shown.filter(({ kind }) => kind === "image");
  const savable = images.find(({ id }) => id === menuPicture) ?? (shown.length === 1 ? images[0] : undefined) ?? null;
  // Words wrap where the pictures above them end. A link card needs a little more.
  const pictureWidths = library ? [libraryBox(library.kind, library.width, library.height).width]
    : pending ? [imagesWidth(waitingFiles.map(({ description }) => description))]
    : [...(images.length ? [imagesWidth(images)] : []), ...shown.filter(({ kind }) => kind !== "image").map((item) => libraryBox(item.kind as "gif" | "sticker", item.width, item.height).width)];
  const fill = pictures && !bare ? captionedWidth([...pictureWidths, ...(message.linkPreview ? [IMAGE_MAX_WIDTH + 12] : [])]) : undefined;
  // The pictures reach 6 px into the bubble's padding of 12 on each side.
  const bubbleWidth = fill ? { maxWidth: `min(34rem, var(--chat-bubble, 78%), ${fill + 12}px)` } : undefined;

  const libraryAttachment = shown.length === 1 && (shown[0].kind === "gif" || shown[0].kind === "sticker") ? shown[0] : null;
  const saveToLibrary = () => {
    if (!libraryAttachment) return;
    const what = libraryAttachment.kind === "gif" ? "GIF" : "sticker";
    void libraryApi.save({ attachmentId: libraryAttachment.id }).then(
      () => toast({ title: `Saved to your ${what}s` }),
      (failure: unknown) => toast({ title: `Couldn’t save the ${what}`, description: failureText(failure, "Try again in a moment."), tone: "error" }),
    );
  };

  const save = () => {
    if (!savable) return;
    void saveAttachment(message.conversationId, savable).then(
      (saved) => {
        if (saved) toast({ title: "Image saved" });
      },
      () => toast({ title: "Couldn’t save the image", description: "Try again in a moment.", tone: "error" }),
    );
  };

  const copyImage = () => {
    if (!savable) return;
    void copyAttachment(message.conversationId, savable).then(
      () => toast({ title: "Image copied" }),
      () => toast({ title: "Couldn’t copy the image", description: "Save it instead, then copy the file.", tone: "error" }),
    );
  };

  const closePoll = () => {
    void props.onClosePoll?.().catch((failure: unknown) => toast({ title: failureText(failure, "Couldn’t end the poll."), tone: "error" }));
  };

  const pinning = props.onPin
    ? pinActions(message, { canPin: Boolean(props.canPin), canManage: Boolean(props.canManagePins), canWrite: Boolean(props.canReply), me: props.me })
    : { pin: false, unpin: false };
  const setPinned = (pinned: boolean) => {
    void props.onPin?.(pinned).catch((failure: unknown) => toast({ title: failureText(failure, pinned ? "Couldn’t pin that message." : "Couldn’t unpin that message."), tone: "error" }));
  };

  const removeLinkPreview = () => {
    void props.onRemoveLinkPreview?.().catch((failure: unknown) => toast({ title: failureText(failure, "Couldn’t remove the preview."), tone: "error" }));
  };

  const copy = () => {
    void navigator.clipboard.writeText(message.body).then(
      () => toast({ title: "Copied" }),
      () => toast({ title: "Couldn’t copy", description: "Select the text and copy it instead.", tone: "error" }),
    );
  };

  const canReact = Boolean(props.reactionLimits && props.canReply && !deleted && !pending && props.onReact);
  const react = (emoji: string) => {
    setReactionOpen(false);
    setMenuOpen(false);
    void props.onReact?.(emoji).catch((failure: unknown) => toast({ title: failureText(failure, "Couldn’t react to that."), tone: "error" }));
  };
  const yours = (emoji: string) => message.reactions?.some((reaction) => reaction.emoji === emoji && reaction.userIds.includes(props.me));
  const hasChips = Boolean(!deleted && props.reactionLimits && message.reactions?.length);
  const chips = (align: "start" | "end") => hasChips ? <Reactions
    reactions={message.reactions!} me={props.me} align={align} limits={props.reactionLimits!}
    canSend={props.canReply} nameOf={props.nameOf ?? (() => "Someone")} onReact={react}
  /> : null;
  const recent = canReact && menuOpen ? recentEmoji().slice(0, 6) : [];

  const inSaved = Boolean(props.inSaved);
  const status = props.status === "waiting" || (mine && !inSaved) ? props.status ?? (mine && !inSaved ? "sent" : undefined) : undefined;
  const direction = hasText && !deleted ? bodyDirection(message.body) : "ltr";
  // A message of words alone reads one way as a whole: its name, its quote and its
  // reactions start where its text does.
  const wordsOnly = !holdsFiles && !poll && !origin && !message.linkPreview;
  const time = timePlace({ body: message.body, bareEmoji, barePictures, deleted, after: Boolean(poll || (!deleted && message.linkPreview)), reactions: hasChips });
  const meta = (place: TimePlace, className?: string) => (
    <MessageMeta message={message} me={props.me} deleted={deleted} status={status} failed={failed} place={place} dir={place === "below" ? direction : undefined} className={className} />
  );
  const files = (footer?: ReactNode) => {
    if (library) {
      const box = libraryBox(library.kind, library.width, library.height);
      return (
        <div className="relative max-w-full" style={{ width: box.width }}>
          <LibraryMedia media={library} width={box.width} height={box.height} />
          {footer}
        </div>
      );
    }
    if (pending) return waitingFiles.length > 0 ? <PendingAttachments attachments={waitingFiles} footer={footer} fill={fill} /> : null;
    return (
      <MessageAttachments
        conversationId={message.conversationId}
        attachments={attachments}
        senderName={mine ? "you" : message.senderName}
        mine={mine}
        onOpen={(attachment) => props.onOpenImage(message, attachment)}
        footer={footer}
        fill={fill}
      />
    );
  };
  const sender = showSender && !mine ? (
    <div className="truncate text-small font-semibold">
      <PersonLink message={message} onOpenPerson={props.onOpenPerson} className="max-w-full truncate hover:underline"><bdi className="raven-person raven-person-name" style={personStyle(message.senderId)}>{message.senderName}</bdi></PersonLink>
    </div>
  ) : null;

  const actions = (
    <div data-mine={mine || undefined} className={cn("raven-message-actions flex shrink-0 items-center self-center", menuOpen || reactionOpen ? "opacity-100" : "pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100")}>
      {canReact ? <Popover open={reactionOpen} onOpenChange={setReactionOpen}>
        <Tooltip label="React"><PopoverTrigger asChild>
          <button type="button" aria-label="React" onPointerEnter={preloadEmoji} onFocus={preloadEmoji} className="flex h-7 w-7 items-center justify-center rounded-control text-subtle transition-colors hover:bg-secondary hover:text-foreground"><SmilePlus className="h-4 w-4" /></button>
        </PopoverTrigger></Tooltip>
        {/* The whole drawer at once, with the emoji you used lately first. */}
        <PopoverContent side="top" align={mine ? "end" : "start"} className="w-auto p-0" onCloseAutoFocus={returnFocusToKeyboardOnly}>
          <EmojiPicker autoFocus onPick={react} />
        </PopoverContent>
      </Popover> : null}
      {props.canReply && !deleted ? (
        <Tooltip label="Reply">
          <button type="button" aria-label="Reply" onClick={() => props.onReply(message)} className="flex h-7 w-7 items-center justify-center rounded-control text-subtle transition-colors hover:bg-secondary hover:text-foreground">
            <CornerUpLeft className="h-4 w-4" />
          </button>
        </Tooltip>
      ) : null}
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label="More for this message" onPointerDown={() => setMenuPicture(null)} onKeyDown={() => setMenuPicture(null)} className="flex h-7 w-7 items-center justify-center rounded-control text-subtle transition-colors hover:bg-secondary hover:text-foreground">
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={mine ? "end" : "start"} onCloseAutoFocus={(event) => {
          if (reactAfterMenu.current) {
            reactAfterMenu.current = false;
            event.preventDefault();
            setReactionOpen(true);
            return;
          }
          const write = writeAfterMenu.current;
          if (!write) return returnFocusToKeyboardOnly(event);
          writeAfterMenu.current = null;
          event.preventDefault();
          write();
        }}>
          {canReact ? recent.length > 0 ? <>
            <div className="flex gap-0.5" onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              event.stopPropagation();
              const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]'));
              const index = items.indexOf(document.activeElement as HTMLElement);
              items[(index + (event.key === "ArrowLeft" ? -1 : 1) + items.length) % items.length]?.focus();
            }}>
              {recent.map((emoji) => (
                <DropdownMenuItem
                  key={emoji}
                  aria-label={`React with ${emoji}`}
                  onSelect={() => { recordEmoji(emoji); react(emoji); }}
                  className={cn("flex h-9 w-9 items-center justify-center rounded-control p-0 text-[22px] leading-none", yours(emoji) && "bg-foreground/[0.16] ring-1 ring-inset ring-foreground/25")}
                >
                  {emoji}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem aria-label="More emoji" onSelect={() => { reactAfterMenu.current = true; }} className="flex h-9 w-9 items-center justify-center rounded-control p-0">
                <SmilePlus className="text-muted-foreground" />
              </DropdownMenuItem>
            </div>
            <DropdownMenuSeparator />
          </> : (
            <DropdownMenuItem onSelect={() => { reactAfterMenu.current = true; }}>
              <SmilePlus className="text-muted-foreground" />
              React…
            </DropdownMenuItem>
          ) : null}
          {props.canReply && !deleted ? (
            <DropdownMenuItem onSelect={() => { writeAfterMenu.current = () => props.onReply(message); }}>
              <CornerUpLeft className="text-muted-foreground" />
              Reply
            </DropdownMenuItem>
          ) : null}
          {props.onForward && copyable && message.poll?.forwardable !== false ? (
            <DropdownMenuItem onSelect={() => props.onForward!(message)}>
              <Forward className="text-muted-foreground" />
              Forward
            </DropdownMenuItem>
          ) : null}
          {props.onSelect && copyable ? (
            <DropdownMenuItem onSelect={() => props.onSelect!(message)}>
              <CheckCircle2 className="text-muted-foreground" />
              Select
            </DropdownMenuItem>
          ) : null}
          {props.onSave && copyable ? (
            <DropdownMenuItem onSelect={() => props.onSave!(message)}>
              <Bookmark className="text-muted-foreground" />
              Add to Saved messages
            </DropdownMenuItem>
          ) : null}
          {pinning.pin ? (
            <DropdownMenuItem onSelect={() => setPinned(true)}>
              <Pin className="text-muted-foreground" />
              Pin
            </DropdownMenuItem>
          ) : pinning.unpin ? (
            <DropdownMenuItem onSelect={() => setPinned(false)}>
              <PinOff className="text-muted-foreground" />
              Unpin
            </DropdownMenuItem>
          ) : null}
          {!deleted && savable ? (
            <DropdownMenuItem onSelect={save}>
              <Download className="text-muted-foreground" />
              Save image…
            </DropdownMenuItem>
          ) : null}
          {!deleted && savable ? (
            <DropdownMenuItem onSelect={copyImage}>
              <Images className="text-muted-foreground" />
              Copy image
            </DropdownMenuItem>
          ) : null}
          {!deleted && libraryAttachment ? (
            <DropdownMenuItem onSelect={saveToLibrary}>
              <Bookmark className="text-muted-foreground" />
              Save to my library
            </DropdownMenuItem>
          ) : null}
          {!deleted && hasText ? (
            <DropdownMenuItem onSelect={copy}>
              <Copy className="text-muted-foreground" />
              Copy text
            </DropdownMenuItem>
          ) : null}
          {poll && !poll.mirror && poll.copyResults !== undefined && props.onPollPrivacy ? (
            <DropdownMenuItem onSelect={() => setPrivacyOpen(true)}>
              <Shield className="text-muted-foreground" />
              Poll privacy…
            </DropdownMenuItem>
          ) : null}
          {poll && !poll.closedAt && !poll.mirror && props.onClosePoll ? (
            <DropdownMenuItem onSelect={closePoll}>
              <CircleStop className="text-muted-foreground" />
              {poll.quiz ? "End quiz" : "End poll"}
            </DropdownMenuItem>
          ) : null}
          {props.canEdit && !deleted ? (
            <DropdownMenuItem onSelect={() => { writeAfterMenu.current = () => props.onEdit(message); }}>
              <Pencil className="text-muted-foreground" />
              Edit
            </DropdownMenuItem>
          ) : null}
          {!deleted ? <DropdownMenuSeparator /> : null}
          {!props.inSaved ? (
            <DropdownMenuItem onSelect={() => props.onRemoveForMe(message)}>
              <EyeOff className="text-muted-foreground" />
              Remove for me
            </DropdownMenuItem>
          ) : null}
          {props.canDeleteForEveryone && !deleted ? (
            <DropdownMenuItem destructive onSelect={() => props.onDeleteForEveryone(message)}>
              <Trash2 />
              {props.inSaved ? "Delete" : "Delete for everyone"}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );

  return (
    <div>
      <Decorations dayHeading={props.dayHeading} newDivider={props.newDivider} />
      <div
        className={cn("relative", props.selecting && "flex cursor-pointer select-none items-center gap-2 rounded-control transition-colors", props.selected && "bg-secondary/60")}
        // In selection mode the whole row is one control: nothing inside it opens or reacts.
        onClickCapture={props.selecting ? (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (copyable) props.onToggleSelected?.(message, event.shiftKey);
        } : undefined}
      >
      {props.selecting ? (
        !copyable ? <span className="h-5 w-5 shrink-0" aria-hidden /> : (
          <button
            type="button"
            role="checkbox"
            aria-checked={Boolean(props.selected)}
            aria-label="Select this message"
            className={cn("flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors", props.selected ? "border-primary bg-primary text-primary-foreground" : "border-input")}
          >
            {props.selected ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
          </button>
        )
      ) : null}
      <span ref={swipe.arrowRef} aria-hidden className={cn("pointer-events-none absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full opacity-0", swipe.armed ? "bg-primary text-primary-foreground" : "bg-secondary text-muted-foreground")} style={{ transform: "scale(0.6)" }}>
        <CornerUpLeft className="h-4 w-4" />
      </span>
      <div
        ref={swipe.rowRef}
        className={cn("group relative flex touch-pan-y items-end gap-2", continuation ? "pt-0.5" : "pt-2.5", mine ? "flex-row-reverse" : props.withAvatars && "ps-[42px]", props.selecting && "min-w-0 flex-1")}
        onContextMenu={(event) => {
          if (props.selecting || pending) {
            event.preventDefault();
            return;
          }
          // Right-click opens the same menu as the button, unless text is being selected.
          if (window.getSelection()?.toString()) return;
          event.preventDefault();
          setMenuPicture((event.target as HTMLElement).closest<HTMLElement>("[data-attachment]")?.dataset.attachment ?? null);
          setMenuOpen(true);
        }}
      >
        {/* Beside the last message of the run, and outside the flow: a run that goes on
            moves the picture and changes no row's height. */}
        {!mine && props.withAvatars && props.last !== false ? (
          <span data-face={props.run ?? message.id} className="absolute bottom-0 left-0 h-[34px] w-[34px]">
            <PersonLink message={message} onOpenPerson={props.onOpenPerson} className="block rounded-full"><Avatar name={message.senderName} person={message.senderId} src={api.userAvatarUrl(message.senderId)} className="h-[34px] w-[34px]" /></PersonLink>
          </span>
        ) : null}
        {bare ? (
          <div data-bubble className={cn("min-w-0 max-w-[min(34rem,var(--chat-bubble,78%))] rounded-control", props.highlighted && MARKED)}>
            {sender}
            {bareEmoji ? <>
              <MessageText body={message.body} mentions={props.mentions} />
              {hasChips ? <div className="mt-1">{chips(mine ? "end" : "start")}</div> : null}
              {meta("below", mine ? undefined : "justify-start")}
            </> : <>
              {files(meta("over"))}
              {hasChips ? <div className="mt-1">{chips(mine ? "end" : "start")}</div> : null}
            </>}
          </div>
        ) : (
          <div
            data-bubble
            dir={wordsOnly ? direction : undefined}
            style={bubbleWidth}
            className={cn(
              "raven-bubble min-w-0 max-w-[min(34rem,var(--chat-bubble,78%))] rounded-panel px-3 pb-2 pt-[7px]",
              mine ? "raven-bubble-mine bg-bubble-mine" : "bg-bubble-theirs",
              // The last of a run points at whoever wrote it.
              props.last !== false && (mine ? "rounded-br-[5px]" : "rounded-bl-[5px]"),
              // A link card needs the width of a single picture (400px) inside the padding; the
              // percentage keeps a narrow window from pushing it past the edge.
              !deleted && message.linkPreview && "min-w-[min(78%,424px)]",
              // A message that mentions you catches a thin edge of light on its side.
              !mine && !deleted && mentionsUser(message.body, props.me) && "shadow-[inset_2px_0_0_0_hsl(var(--live))]",
              props.highlighted && MARKED,
            )}
          >
            {sender}
            {origin ? <ForwardedFrom origin={origin} onOpenPerson={props.onOpenPerson} onOpenSource={props.onOpenSource} /> : null}
            {reply && !deleted ? <ReplyQuote reply={reply} resolve={props.mentions?.resolve} onOpen={reply.seq && !pending ? () => props.onOpenReply(reply.seq!) : undefined} /> : null}
            {holdsFiles ? <div className="-mx-1.5 mb-1 mt-0.5">{files()}</div> : null}
            {deleted ? (
              <p className="flow-root text-[15px] italic leading-[22px] text-subtle">Message deleted{meta("line", "not-italic")}</p>
            ) : poll ? (
              <PollCard poll={poll} question={message.body} mine={mine} canVote={props.canReply && Boolean(props.onVote) && !props.selecting} nameOf={props.nameOf} onVote={props.onVote ?? (() => Promise.resolve())} source={origin?.source} onOpenSource={props.selecting ? undefined : props.onOpenSource} />
            ) : hasText ? (
              <MessageText body={message.body} mentions={props.mentions} end={time === "line" ? meta("line") : undefined} />
            ) : null}
            {!deleted && message.linkPreview ? (
              <LinkPreviewCard
                conversationId={message.conversationId}
                messageId={message.id}
                preview={message.linkPreview}
                onRemove={props.onRemoveLinkPreview ? removeLinkPreview : undefined}
              />
            ) : null}
            {hasChips ? (
              // Reactions share the last line with the time, as in a printed note's footer.
              <div className="mt-1.5 flex flex-wrap items-end gap-x-3 gap-y-1">
                {chips("start")}
                {meta("below", "ms-auto mt-0")}
              </div>
            ) : time === "below" ? meta("below") : null}
          </div>
        )}
        {props.selecting || pending ? null : actions}
      </div>
      </div>
      {failed ? (
        <div className="mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-caption" role="alert">
          <span className="text-destructive">Not sent. {pending.error && pending.error !== "Not sent." ? pending.error : "Nobody has seen this."}</span>
          <button type="button" onClick={() => props.onRetry?.(pending)} className="rounded-chip px-1.5 py-0.5 font-medium text-foreground transition-colors hover:bg-secondary">Send again</button>
          <button type="button" onClick={() => props.onDiscard?.(pending)} className="rounded-chip px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground">Discard</button>
        </div>
      ) : null}
      {privacyOpen && poll && props.onPollPrivacy ? (
        <PollPrivacyDialog
          open={privacyOpen}
          onOpenChange={setPrivacyOpen}
          current={{ forwardable: poll.forwardable !== false, copyResults: poll.copyResults !== false, copyVoters: poll.copyVoters !== false }}
          onSave={props.onPollPrivacy}
        />
      ) : null}
    </div>
  );
});
