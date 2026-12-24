import { useSyncExternalStore } from "react";
import type { LauncherNest, Nest, NestDoor, NestOutsideSettings, OutsideParticipant, SessionSummary, TreeDetails } from "@/lib/api";
import { entryKey, type ArrangeEntry, type NestKind } from "@/lib/chat/layout";
import type { AccessRule, RoomLabels, RoomRef } from "@/lib/roomAccess";
import { treeCan } from "@/lib/permissions";

/**
 * One room's settings, wherever they were opened from: a row in the sidebar, a row on the
 * space page or the call's header. The dialog is mounted once by the shell, so it stays up
 * when the row that opened it moves or goes away.
 */
let open: RoomRef | null = null;
const listeners = new Set<() => void>();

function show(room: RoomRef | null) {
  open = room;
  for (const listener of listeners) listener();
}

/** What had focus when the dialog opened; it gets it back. */
let opener: HTMLElement | null = null;

/**
 * Opened a moment after the menu that asked has closed and put focus back on its row, so
 * closing the dialog returns there. A dialog with no trigger of its own would leave it on
 * the page.
 */
export function openRoomSettings(room: RoomRef) {
  setTimeout(() => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    show(room);
  }, 30);
}

export function closeRoomSettings() {
  show(null);
  const back = opener;
  opener = null;
  // After the dialog has let go of focus.
  if (back) setTimeout(() => back.isConnected && back.focus({ preventScroll: true }), 30);
}

export function useOpenRoomSettings(): RoomRef | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => open,
  );
}

/**
 * Who may change a voice room: whoever the server lets change its door. In a space that is
 * `rooms.manage`; a temporary room belongs to whoever made it.
 */
export function canChangeRoom(nest: Pick<Nest | LauncherNest, "treeId" | "creatorUserId">, details: TreeDetails | undefined, userId: string | undefined): boolean {
  if (nest.treeId) return treeCan(details, "rooms.manage");
  return Boolean(userId) && nest.creatorUserId === userId;
}

export type RoomMenuEntry = "look" | "back" | "open" | "join" | "settings";

/** What a room's menu offers on the space page. Opening what is already open is not offered. */
export function roomMenuEntries({ kind, here, showing, canJoin, mayChange }: { kind: NestKind; here: boolean; showing: boolean; canJoin: boolean; mayChange: boolean }): RoomMenuEntry[] {
  const entries: RoomMenuEntry[] = [];
  if (!showing) entries.push(kind === "text" ? "open" : here ? "back" : "look");
  if (kind === "voice" && !here && canJoin) entries.push("join");
  if (mayChange) entries.push("settings");
  return entries;
}

const SHOWN: [keyof NestOutsideSettings, string][] = [
  ["names", "who is inside"],
  ["speaking", "who is speaking"],
  ["muted", "who is muted"],
  ["camera", "whose camera is on"],
  ["screen", "whether a screen is shared"],
];

function sentence(parts: string[]) {
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0] ?? "";
}

/** The five switches as they can be: with names off, nothing about one person is shown. */
export function outsideMask(outside: NestOutsideSettings): NestOutsideSettings {
  return outside.names ? outside : { ...outside, speaking: false, muted: false, camera: false };
}

export function sameOutside(a: NestOutsideSettings, b: NestOutsideSettings): boolean {
  return SHOWN.every(([key]) => a[key] === b[key]);
}

/** Whether `next` shows outsiders anything that `now` does not. */
export function showsMore(next: NestOutsideSettings, now: NestOutsideSettings): boolean {
  return SHOWN.some(([key]) => next[key] && !now[key]);
}

/** What two settings both show: what outsiders see while showing more has yet to start. */
export function bothShow(a: NestOutsideSettings, b: NestOutsideSettings): NestOutsideSettings {
  return outsideMask({ names: a.names && b.names, speaking: a.speaking && b.speaking, muted: a.muted && b.muted, camera: a.camera && b.camera, screen: a.screen && b.screen });
}

/** "who is inside and who is muted". The number inside is always shown. */
export function outsideWords(outside: NestOutsideSettings): string {
  const shown = outsideMask(outside);
  const parts = SHOWN.filter(([key]) => shown[key]).map(([, words]) => words);
  if (!shown.names) parts.unshift("how many are inside");
  return sentence(parts);
}

/**
 * What the menu and the outside page say. Null on a server that does not report it, where
 * nothing is promised about what outsiders see. `noun` is what a room is called here.
 */
export function outsideLine(nest: Pick<Nest | LauncherNest, "outside" | "outsidePending">, supported: boolean, noun: string): { now: string; pending: string | null } | null {
  if (!supported || !nest.outside) return null;
  return {
    now: `From outside, people see ${outsideWords(nest.outside)}.`,
    pending: nest.outsidePending && showsMore(nest.outsidePending, nest.outside)
      ? `Once the ${noun.toLowerCase()} is empty, they will see ${outsideWords(nest.outsidePending)}.`
      : null,
  };
}

/** What room settings hold. `categoryId` is "" out of every category. */
export interface RoomValues {
  name: string;
  categoryId: string;
  door: NestDoor;
  outside: NestOutsideSettings;
  membersCanPin: boolean;
}

/** What of the edits differs from the room as it is, and so is worth sending. */
export function roomChanges(live: RoomValues, edits: Partial<RoomValues>): Partial<RoomValues> {
  const changes: Partial<RoomValues> = {};
  const name = edits.name?.trim();
  if (name && name !== live.name) changes.name = name;
  if (edits.categoryId !== undefined && edits.categoryId !== live.categoryId) changes.categoryId = edits.categoryId;
  if (edits.door && edits.door !== live.door) changes.door = edits.door;
  // With names off the other switches are remembered here, and sent as off.
  const outside = edits.outside && outsideMask(edits.outside);
  if (outside && !sameOutside(outside, live.outside)) changes.outside = outside;
  if (edits.membersCanPin !== undefined && edits.membersCanPin !== live.membersCanPin) changes.membersCanPin = edits.membersCanPin;
  return changes;
}

export interface RoomWrites {
  /** A voice room's name, door and what it shows, in one request. */
  settings: (patch: Pick<Partial<RoomValues>, "name" | "door" | "outside">) => Promise<void>;
  rename: (name: string) => Promise<void>;
  pin: (on: boolean) => Promise<void>;
  move: (categoryId: string) => Promise<void>;
}

/** Sends one Save. The first failure stops it and is thrown; nothing is retried. */
export async function saveRoom(kind: NestKind, changes: Partial<RoomValues>, writes: RoomWrites): Promise<void> {
  const { name, door, outside, membersCanPin, categoryId } = changes;
  if (kind === "voice") {
    if (name !== undefined || door !== undefined || outside !== undefined) await writes.settings({ ...(name !== undefined && { name }), ...(door !== undefined && { door }), ...(outside !== undefined && { outside }) });
  } else {
    if (name !== undefined) await writes.rename(name);
    if (membersCanPin !== undefined) await writes.pin(membersCanPin);
  }
  if (categoryId !== undefined) await writes.move(categoryId);
}

/**
 * What the people in a room are told when what it shows outside is changed. `pending` is
 * what was asked for and waits for the room to empty.
 */
export function outsideNotice(room: string, noun: string, now: NestOutsideSettings, pending: NestOutsideSettings | null | undefined): { title: string; description: string } {
  if (pending && showsMore(pending, now)) {
    return {
      title: `More will be shown outside ${room}`,
      description: `Once the ${noun.toLowerCase()} is empty, people outside will see ${outsideWords(pending)}. Until then they see ${outsideWords(now)}.`,
    };
  }
  return { title: `What people outside ${room} see changed`, description: `They now see ${outsideWords(now)}.` };
}

/** The layout after moving one room into a category (or out of all of them), at its end. */
export function movedToCategory(entries: ArrangeEntry[], room: RoomRef, categoryId: string): ArrangeEntry[] {
  const key = `${room.kind}:${room.id}`;
  const moved = entries.find((entry) => entry.type === "item" && entryKey(entry) === key);
  if (!moved) return entries;
  const rest = entries.filter((entry) => entry !== moved);
  const heading = categoryId ? rest.findIndex((entry) => entry.type === "category" && entry.id === categoryId) : -1;
  if (categoryId && heading < 0) return entries;
  let end = heading + 1;
  while (end < rest.length && rest[end].type === "item") end++;
  return [...rest.slice(0, end), moved, ...rest.slice(end)];
}

/** How many rules that are still running are about this room, by name, by label or with every room. */
export function rulesAbout(room: RoomRef, rules: readonly AccessRule[], roomLabels: readonly RoomLabels[], now: number): number {
  const labels = new Set(roomLabels.find((entry) => entry.kind === room.kind && entry.id === room.id)?.labelIds ?? []);
  return rules.filter((rule) => {
    if (rule.expiresAt && Date.parse(rule.expiresAt) <= now) return false;
    if (rule.scope === "all") return rule.kind === room.kind;
    if (rule.scope === "label") return Boolean(rule.targetId && labels.has(rule.targetId));
    return rule.kind === room.kind && rule.targetId === room.id;
  }).length;
}

/** Who is in a room, as this client was told: full inside the call, the outside version elsewhere. */
export function roomParticipants(nest: Nest | LauncherNest, session: SessionSummary | null | undefined): readonly OutsideParticipant[] {
  return "currentParticipants" in nest ? nest.currentParticipants : session?.participants ?? [];
}

/** Whether a screen is shared, where the room says so without saying whose. */
export function roomSharesScreen(nest: Nest | LauncherNest, session: SessionSummary | null | undefined): boolean {
  const room = "screenSharing" in nest ? nest.screenSharing : session?.screenSharing;
  return Boolean(room) || roomParticipants(nest, session).some((person) => person.screen);
}

/** "Ava" from "Ava Reza". A name in one word is kept whole. */
export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

export function peopleInside(count: number): string {
  return `${count} ${count === 1 ? "person" : "people"} inside`;
}

/** What deleting a room does, said before it is done. */
export function deleteWords(noun: string, voice: boolean): string {
  return voice
    ? `Anyone inside is put out of the call, and the ${noun} disappears for everyone.`
    : `The ${noun} disappears for everyone and can’t be opened again.`;
}
