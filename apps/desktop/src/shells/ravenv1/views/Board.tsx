import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Pin } from "lucide-react";
import { MessageText, type MentionContext } from "@/components/chat/MessageText";
import type { TreeEvent, TreeNote, TreeRule } from "@/lib/api";
import { eventWhen, repeatText } from "@/lib/events";
import { boardTime } from "@/lib/notes";
import { cn } from "@/lib/utils";
import { houseRulesCount } from "../boardIcons";
import { RuleIcon } from "./HouseRules";

const FOLDED_KEY = "raven.boardFolded";

/** Which spaces have their board folded to one line, on this computer. */
function readFolded(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writeFolded(spaceId: string, folded: boolean) {
  try {
    const rest = readFolded().filter((id) => id !== spaceId);
    localStorage.setItem(FOLDED_KEY, JSON.stringify(folded ? [...rest, spaceId] : rest));
  } catch {
    // Without storage the board is simply open again next time.
  }
}

const counted = (count: number, one: string) => `${count} ${count === 1 ? one : `${one}s`}`;

/** "2 announcements, 1 event, 3 house rules", for the board folded to a line. */
export function boardSummary(notes: number, events: number, rules: number): string {
  return [notes ? counted(notes, "announcement") : "", events ? counted(events, "event") : "", rules ? houseRulesCount(rules) : ""].filter(Boolean).join(", ");
}

/** Whether writing starts in a right-to-left script, so a note's own lines follow its words. */
const startsRightToLeft = (text: string) => /^[^A-Za-z\u00C0-\u024F\u0590-\u08FF]*[\u0590-\u08FF]/.test(text);

/** Events shown before the rest are asked for. */
const EVENTS_SHOWN = 4;

/**
 * What the space has to say: announcements, what is coming up and the house rules, side by
 * side where there is room. It folds to one line, per space, and stays as it was left.
 * A part with nothing in it takes no column.
 */
export function SpaceBoard({
  spaceId,
  notes,
  events,
  rules,
  mentions,
  width,
  onOpenEvent,
}: {
  spaceId: string;
  notes: TreeNote[];
  /** Pinned first, then the ones coming up, soonest first. */
  events: TreeEvent[];
  rules: TreeRule[];
  mentions: MentionContext;
  /** How wide the board is drawn, which decides its columns. */
  width: number;
  onOpenEvent: (event: TreeEvent) => void;
}) {
  const [folded, setFolded] = useState(() => readFolded().includes(spaceId));
  const [allEvents, setAllEvents] = useState(false);
  // Folding swaps one button for the other; focus follows, but only when a person asked.
  const toggle = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) toggle.current?.focus();
    asked.current = false;
  }, [folded]);
  if (!notes.length && !events.length && !rules.length) return null;
  const fold = (next: boolean) => {
    asked.current = true;
    writeFolded(spaceId, next);
    setFolded(next);
  };

  if (folded) {
    return (
      <button
        type="button"
        aria-expanded={false}
        onClick={() => fold(false)}
        ref={toggle}
        className="flex h-11 w-full items-center gap-2.5 border-y border-border/70 text-left text-body text-muted-foreground transition-colors hover:text-foreground"
      >
        <Pin className="h-4 w-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{boardSummary(notes.length, events.length, rules.length)}</span>
        <ChevronDown className="mr-1.5 h-4 w-4 shrink-0" aria-hidden />
      </button>
    );
  }

  const parts = [notes.length, events.length, rules.length].filter(Boolean).length;
  const columns =
    parts === 3 && width >= 820
      ? "grid-cols-[minmax(0,1.7fr)_minmax(0,1.1fr)_minmax(0,1.1fr)]"
      : parts > 1 && width >= 540
        ? parts === 2
          ? "grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]"
          : "grid-cols-2"
        : "grid-cols-1";
  // With two columns for three parts, the announcements take the whole first line.
  const notesAcross = columns === "grid-cols-2";
  const shown = allEvents ? events : events.slice(0, EVENTS_SHOWN);

  return (
    <section aria-label="Board" data-rv="board" className="relative border-y border-border/70 py-5">
      <div className={cn("grid items-start gap-x-8 gap-y-5", columns)}>
        {notes.length ? (
          <div className={cn("min-w-0 space-y-4", notesAcross && "col-span-2", parts === 1 && "max-w-[60ch]")}>
            {notes.map((note, index) => (
              <article key={note.id} dir={startsRightToLeft(note.title) ? "rtl" : "ltr"} className={cn("min-w-0", index === 0 && (columns === "grid-cols-1" || notesAcross) && "pr-9")}>
                <MessageText body={note.title} mentions={mentions} className={cn("font-semibold", index === 0 ? "text-title" : "text-title-sm")} />
                {note.description ? <MessageText body={note.description} mentions={mentions} className="mt-1 max-w-[60ch] text-body text-muted-foreground" /> : null}
                {note.endsAt ? (
                  <p className="mt-1 text-caption text-muted-foreground">
                    <bdi dir="ltr">Until {boardTime(note.endsAt)}</bdi>
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        ) : null}
        {events.length ? (
          <div className="min-w-0">
            <h2 className="mb-2 text-small font-medium leading-6 text-muted-foreground">Coming up</h2>
            <ul className="space-y-1">
              {shown.map((event) => {
                const repeats = repeatText(event.rrule);
                return (
                  <li key={event.id}>
                    <button
                      type="button"
                      onClick={() => onOpenEvent(event)}
                      className="-mx-2 block w-[calc(100%+1rem)] rounded-control px-2 py-1 text-left transition-colors hover:bg-secondary"
                    >
                      <span className="block truncate text-body"><bdi>{event.title}</bdi></span>
                      <span className="block text-caption text-muted-foreground">
                        <bdi>{eventWhen(event)}</bdi>
                        {repeats ? ` · ${repeats}` : null}
                      </span>
                    </button>
                    {event.description ? <MessageText body={event.description} mentions={mentions} className="text-small text-muted-foreground" /> : null}
                    {event.hostName ? <p className="text-caption text-muted-foreground">Hosted by <bdi>{event.hostName}</bdi></p> : null}
                  </li>
                );
              })}
            </ul>
            {events.length > EVENTS_SHOWN ? (
              <button type="button" aria-expanded={allEvents} onClick={() => setAllEvents((all) => !all)} className="mt-1 rounded-chip text-small text-muted-foreground transition-colors hover:text-foreground">
                {allEvents ? "Show fewer" : `Show ${events.length - EVENTS_SHOWN} more`}
              </button>
            ) : null}
          </div>
        ) : null}
        {rules.length ? (
          <div className={cn("min-w-0", parts === 1 && "max-w-[60ch]")}>
            <h2 className="mb-2 text-small font-medium leading-6 text-muted-foreground">House rules</h2>
            <ul className="space-y-2">
              {rules.map((rule) => (
                <li key={rule.id} className="flex items-start gap-2.5">
                  <RuleIcon id={rule.icon} className="mt-0.5" />
                  <span className="min-w-0 text-body"><bdi>{rule.text}</bdi></span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <button
        type="button"
        aria-expanded
        ref={toggle}
        aria-label="Fold the board"
        title="Fold the board"
        onClick={() => fold(true)}
        className="absolute right-0 top-[18px] flex h-7 w-7 items-center justify-center rounded-control text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <ChevronUp className="h-4 w-4" aria-hidden />
      </button>
    </section>
  );
}
