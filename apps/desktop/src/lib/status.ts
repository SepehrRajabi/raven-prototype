import { invoke } from "@tauri-apps/api/core";
import type { ActivityKind, PersonStatus } from "./api";

/**
 * Statuses: a line someone types, and what they are using when they turn that on.
 *
 * The activity is worked out here, on the device. The person adds the apps that may be
 * shown and turns sharing on. While it is on, and they are not Invisible, the app looks
 * at which apps are open every `ACTIVITY_POLL_MS` and sends the server the first of their
 * apps that is (in their order), or tells it to clear (`activitySharing.ts`). The list of
 * open apps and the list of chosen apps stay on this device.
 */

export const STATUS_TEXT_MAX = 80;
export const ACTIVITY_NAME_MAX = 64;
export const ACTIVITY_POLL_MS = 15_000;

export const ACTIVITY_KINDS: ActivityKind[] = ["playing", "listening", "watching", "using"];

export const ACTIVITY_VERB: Record<ActivityKind, string> = {
  playing: "Playing",
  listening: "Listening to",
  watching: "Watching",
  using: "Using",
};

/** One app the person allowed to be shown, under the name and verb they chose. */
export interface ActivityApp {
  id: string;
  name: string;
  kind: ActivityKind;
}

export interface ActivitySettings {
  enabled: boolean;
  apps: ActivityApp[];
}

export interface RunningApp {
  id: string;
  name: string;
}

const OFF: ActivitySettings = { enabled: false, apps: [] };
const CHANGED_EVENT = "raven:activity-settings";

function key(userId: string) {
  return `raven.activity.${userId}`;
}

function isKind(value: unknown): value is ActivityKind {
  return typeof value === "string" && (ACTIVITY_KINDS as string[]).includes(value);
}

/** This account's activity settings on this device. Off when nothing was saved. */
export function readActivitySettings(userId: string | null | undefined): ActivitySettings {
  if (!userId) return OFF;
  try {
    const raw = window.localStorage.getItem(key(userId));
    if (!raw) return OFF;
    const parsed = JSON.parse(raw) as Partial<ActivitySettings>;
    const apps = Array.isArray(parsed.apps)
      ? parsed.apps.flatMap((app) =>
          app && typeof app.id === "string" && typeof app.name === "string" && app.id && app.name.trim()
            ? [{ id: app.id, name: app.name.trim().slice(0, ACTIVITY_NAME_MAX), kind: isKind(app.kind) ? app.kind : "using" }]
            : [],
        )
      : [];
    return { enabled: parsed.enabled === true, apps };
  } catch {
    return OFF;
  }
}

export function writeActivitySettings(userId: string, settings: ActivitySettings) {
  try {
    window.localStorage.setItem(key(userId), JSON.stringify(settings));
  } catch {
    // Without storage the choice lasts until the app closes.
  }
  window.dispatchEvent(new CustomEvent(CHANGED_EVENT, { detail: { userId, settings } }));
}

/** Calls back with the new settings whenever this account's are changed in this window. */
export function onActivitySettingsChange(userId: string, callback: (settings: ActivitySettings) => void) {
  const listener = (event: Event) => {
    const detail = (event as CustomEvent<{ userId: string; settings: ActivitySettings }>).detail;
    if (detail?.userId === userId) callback(detail.settings);
  };
  window.addEventListener(CHANGED_EVENT, listener);
  return () => window.removeEventListener(CHANGED_EVENT, listener);
}

function isTauriRuntime() {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

/** Whether this build can see which apps are open (the desktop app, not a browser tab). */
export function canDetectActivity() {
  return isTauriRuntime();
}

let unavailable: Promise<string | null> | undefined;

/** Why this computer can't see which apps are open even in the desktop app (inside a Flatpak), or null. Asked once. */
export function activityUnavailable(): Promise<string | null> {
  if (!isTauriRuntime()) return Promise.resolve(null);
  unavailable ??= invoke<string | null>("activity_unavailable").catch(() => null);
  return unavailable;
}

/** The apps open right now, by name. Empty outside the desktop app. */
export async function listRunningApps(): Promise<RunningApp[]> {
  if (!isTauriRuntime()) return [];
  return invoke<RunningApp[]>("activity_running_apps");
}

/** The first of the person's apps that is open, in their order. */
export function pickActivity(apps: ActivityApp[], running: RunningApp[]): ActivityApp | null {
  const open = new Set(running.map((app) => app.id));
  return apps.find((app) => open.has(app.id)) ?? null;
}

export function sameActivity(a: Pick<ActivityApp, "kind" | "name"> | null, b: Pick<ActivityApp, "kind" | "name"> | null) {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.name === b.name;
}

export function activityLine(status: Pick<PersonStatus, "activityKind" | "activityName"> | null | undefined) {
  if (!status?.activityName) return "";
  return `${ACTIVITY_VERB[status.activityKind ?? "using"] ?? "Using"} ${status.activityName}`;
}

/** The line to show for a status: what they typed, or else what they are using. */
export function statusLine(status: PersonStatus | null | undefined) {
  if (!status) return "";
  const typed = status.text?.trim() ?? "";
  if (typed) return typed;
  return activityLine(status);
}

export function hasStatus(status: PersonStatus | null | undefined) {
  return Boolean(status && (status.text?.trim() || status.emoji || status.activityName));
}

export type StatusClearChoice = "1h" | "4h" | "today" | "never";

export const STATUS_CLEAR_LABEL: Record<StatusClearChoice, string> = {
  "1h": "In 1 hour",
  "4h": "In 4 hours",
  today: "At the end of today",
  never: "Don’t clear",
};

/** When a line set now with this choice clears, or null for never. */
export function statusClearsAt(choice: StatusClearChoice, now: Date): string | null {
  if (choice === "never") return null;
  if (choice === "1h") return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  if (choice === "4h") return new Date(now.getTime() + 4 * 60 * 60 * 1000).toISOString();
  const end = new Date(now);
  end.setHours(23, 59, 59, 0);
  // A second before midnight: if it is already past that, give it a minute.
  if (end.getTime() <= now.getTime()) return new Date(now.getTime() + 60 * 1000).toISOString();
  return end.toISOString();
}

/** Whether the time a line was to clear at is gone. False for a line that does not clear. */
export function statusHasCleared(clearsAt: string | null | undefined, now: Date) {
  return Boolean(clearsAt) && !(Date.parse(clearsAt!) > now.getTime());
}

/**
 * Who sees your status, in one sentence. `spaces` is how many spaces you share it with,
 * or null while that is not known for all of them; the nouns are the person's own words
 * for a space.
 */
export function statusAudience(spaces: number | null, nouns: { treeSingular: string; treePlural: string }) {
  const one = nouns.treeSingular.toLowerCase();
  const many = nouns.treePlural.toLowerCase();
  if (spaces === null) return `Your friends see it while you’re online. Your ${many} haven’t all loaded, so some of them may see it too.`;
  if (spaces === 0) return `Your friends see it while you’re online. No ${many} see it.`;
  if (spaces === 1) return `Your friends see it while you’re online, and so do the members of 1 ${one}.`;
  return `Your friends see it while you’re online, and so do the members of ${spaces} ${many}.`;
}

/** "Clears at 18:30", "Clears tomorrow at 09:00", or "" when it does not clear. */
export function statusClearsLine(clearsAt: string | null | undefined, now: Date) {
  if (!clearsAt) return "";
  const at = new Date(clearsAt);
  if (!Number.isFinite(at.getTime())) return "";
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const sameDay = at.toDateString() === now.toDateString();
  if (sameDay) return `Clears at ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (at.toDateString() === tomorrow.toDateString()) return `Clears tomorrow at ${time}`;
  return `Clears ${at.toLocaleDateString([], { day: "numeric", month: "short" })} at ${time}`;
}

/** A status as one line of text: "🎧 Mixing tonight", "Playing Chess", "🎧". */
export function statusCaption(status: PersonStatus | null | undefined) {
  if (!status) return "";
  return [status.emoji, statusLine(status)].filter(Boolean).join(" ");
}
