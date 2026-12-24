import type { ChatConversation } from "@/lib/chat/types";
import type { PendingItem } from "./state";

/**
 * The sidebar's two tabs. "places" is the Spaces tab (by place) and "people" the People tab
 * (by person). The stored values are older than the tabs' names and are kept.
 */
export type SidebarLens = "places" | "people";

export const LENS_KEY = "raven.sidebar.lens";

export function readLens(): SidebarLens {
  try {
    return localStorage.getItem(LENS_KEY) === "people" ? "people" : "places";
  } catch {
    return "places";
  }
}

export function storeLens(lens: SidebarLens) {
  try {
    localStorage.setItem(LENS_KEY, lens);
  } catch {
    // The tab is a convenience; without storage it starts at Spaces.
  }
}

/** Someone, or a group, waiting on the People tab. */
export interface Waiter {
  /** One per person, however many ways they are waiting. */
  key: string;
  name: string;
  /** Whose picture to draw, where we know. */
  personId?: string;
  /** Set for a group or Raven, which are not a person. */
  conversation?: ChatConversation;
  /** They knocked, asked or invited, rather than wrote. */
  reaching: boolean;
}

/**
 * Who waits on the People tab: people reaching you first, then whoever wrote, newest first.
 * Text rooms belong to the Spaces tab and Saved messages are your own.
 */
export function peopleWaiting(pending: readonly PendingItem[], conversations: readonly ChatConversation[]): Waiter[] {
  const waiting = new Map<string, Waiter>();
  for (const item of pending) {
    const personId = "fromId" in item ? item.fromId : undefined;
    const key = personId ? `person:${personId}` : `pending:${item.id}`;
    if (!waiting.has(key)) waiting.set(key, { key, name: item.from, personId, reaching: true });
  }
  const unread = conversations
    .filter((conversation) => conversation.unreadCount > 0 && !conversation.archived && conversation.kind !== "nest" && conversation.kind !== "saved")
    .sort((a, b) => b.lastActivityMs - a.lastActivityMs || a.id.localeCompare(b.id));
  for (const conversation of unread) {
    const personId = conversation.kind === "dm" ? conversation.peer?.id : undefined;
    const key = personId ? `person:${personId}` : `chat:${conversation.id}`;
    if (!waiting.has(key)) waiting.set(key, { key, name: conversation.name, personId, conversation: personId ? undefined : conversation, reaching: false });
  }
  return [...waiting.values()];
}

/** The faces on the closed tab: up to two, or one and how many more, so the tab never outgrows its half. */
export function waitingFaces<T>(waiting: readonly T[]): { faces: T[]; more: number } {
  const faces = waiting.slice(0, waiting.length > 2 ? 1 : 2);
  return { faces, more: waiting.length - faces.length };
}

/** How many text rooms in your spaces have new messages. */
export function roomsWithNew(conversations: readonly ChatConversation[], treeIds: ReadonlySet<string>): number {
  return conversations.filter((conversation) => conversation.kind === "nest" && !conversation.archived && conversation.unreadCount > 0 && treeIds.has(conversation.treeId ?? "")).length;
}

/** What the closed People tab says to a screen reader: the same as its faces, in words. */
export function peopleTabWords(waiting: readonly Waiter[]): string {
  if (!waiting.length) return "People";
  const { faces, more } = waitingFaces(waiting);
  const names = faces.map((waiter) => waiter.name);
  const said = more ? `${names.join(", ")} and ${more} ${more === 1 ? "other" : "others"}` : names.join(" and ");
  if (waiting.every((waiter) => !waiter.reaching)) return `People, new messages from ${said}`;
  return `People, waiting for you: ${said}`;
}

/** What the closed Spaces tab says to a screen reader. */
export function spacesTabWords(count: number, labels: { treePlural: string; nestSingular: string; nestPlural: string }): string {
  if (!count) return labels.treePlural;
  return `${labels.treePlural}, new messages in ${count} ${(count === 1 ? labels.nestSingular : labels.nestPlural).toLowerCase()}`;
}
