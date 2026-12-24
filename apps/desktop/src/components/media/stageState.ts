/** Whether a person's one mark says they are listening: hearing nothing says more than only hearing. */
export function showsListening(person: { listenOnly?: boolean; serverDeafened?: boolean; deafened?: boolean; connecting?: boolean }) {
  return Boolean(person.listenOnly) && !person.serverDeafened && !person.deafened && !person.connecting;
}

/**
 * "Watch new shares automatically" is its own preference. The old "Follow screen
 * shares" defaulted on and only moved a share that was already being received, so
 * carrying it over would turn on downloading every share for nearly everyone.
 */
export function watchNewSharesPreference(preferences: { watchNewShares?: boolean; followScreenShares?: boolean }) {
  return preferences.watchNewShares === true;
}

/**
 * Shares that appeared since the last look. `previous` is null until the stage has
 * seen the room once, so shares that were already running when you joined (or came
 * back after a reconnect) are not announced or auto-watched.
 */
export function newShareKeys(previous: ReadonlySet<string> | null, current: Iterable<string>) {
  if (!previous) return [];
  return [...current].filter((key) => !previous.has(key));
}

/** The pause, said to the person it concerns: the sharer is told which app to restore. */
export function sharePausedText(tile: { isLocal: boolean; displayName: string; shareAppName?: string }) {
  return tile.isLocal
    ? `Sharing is paused while ${tile.shareAppName || "the app"} is minimized.`
    : `${tile.displayName} minimized the app. Sharing is paused.`;
}

export type StageShare = { key: string; isLocal: boolean; shareStartedAt?: number; receiving: boolean };

/**
 * The one screen on the stage. The share you picked last, while you still watch it; else
 * the newest one you watch; else your own, if you asked for a preview. A share in its own
 * window is not drawn twice, so it leaves the stage to the people.
 */
export function shareOnStage(shares: readonly StageShare[], pickedKey: string | null, inWindow: (key: string) => boolean): string | null {
  const watched = shares.filter((share) => share.receiving && !inWindow(share.key));
  const picked = watched.find((share) => share.key === pickedKey);
  if (picked) return picked.key;
  const remote = watched.filter((share) => !share.isLocal).sort((a, b) => (b.shareStartedAt ?? 0) - (a.shareStartedAt ?? 0));
  return remote[0]?.key ?? watched[0]?.key ?? null;
}

/** Watched shares that are neither on the stage nor in a window: nobody sees them, so they should stop. */
export function unseenShares<T extends StageShare>(shares: readonly T[], onStageKey: string | null, inWindow: (key: string) => boolean): T[] {
  const stage = shares.find((share) => share.key === onStageKey);
  if (!stage || stage.isLocal) return [];
  return shares.filter((share) => !share.isLocal && share.receiving && share.key !== onStageKey && !inWindow(share.key));
}

export type PersonState = {
  connecting?: boolean;
  connectionQuality: string;
  away?: boolean;
  loading?: boolean;
  mediaError?: string;
};
export type PersonNote = { kind: "connecting" | "lost" | "weak" | "turn" | "away" | "starting" | "stopped" | "paused"; text: string };

/** The one line under a name, when something about the person is worth a line. */
export function personNote(person: PersonState, { yourTurn = false, videoPaused = false }: { yourTurn?: boolean; videoPaused?: boolean } = {}): PersonNote | null {
  if (person.connecting) return { kind: "connecting", text: "Connecting…" };
  if (person.connectionQuality === "lost") return { kind: "lost", text: "Connection lost" };
  if (person.connectionQuality === "poor") return { kind: "weak", text: "Weak connection" };
  if (yourTurn) return { kind: "turn", text: "Your turn" };
  if (person.away) return { kind: "away", text: "Back in a bit" };
  if (person.mediaError) return { kind: "stopped", text: "Camera stopped working" };
  if (videoPaused) return { kind: "paused", text: "Video paused" };
  if (person.loading) return { kind: "starting", text: "Starting camera…" };
  return null;
}
