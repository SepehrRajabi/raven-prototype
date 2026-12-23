import { useEffect, useMemo, useRef, useState } from "react";
import { ActivitySharer } from "@/lib/activitySharing";
import { api } from "@/lib/api";
import { canDetectActivity, listRunningApps, onActivitySettingsChange, readActivitySettings, type ActivitySettings } from "@/lib/status";

const REQUEST_TIMEOUT_MS = 8_000;

/** Gives up on a request that hangs, so a later one is not kept waiting behind it. */
async function withTimeout<T>(request: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await request(controller.signal);
  } finally {
    window.clearTimeout(timer);
  }
}

function newSharer() {
  return new ActivitySharer({
    listApps: listRunningApps,
    setActivity: (activity, repeat) => withTimeout((signal) => api.setActivity(activity.kind, activity.name, repeat, signal)),
    clearActivity: () => withTimeout((signal) => api.clearActivity(signal)),
    schedule: (callback, ms) => {
      const timer = window.setTimeout(callback, ms);
      return () => window.clearTimeout(timer);
    },
    now: () => Date.now(),
  });
}

/**
 * Shares what you are using while you have that turned on, from the apps you added.
 *
 * `userId` is null while signed out or on a server without statuses: then nothing is
 * looked at or sent. `active` is false while you are Invisible: then nothing is looked
 * at, and what this device showed is taken down. The server ends it when the app says
 * goodbye, signs out or stops repeating it.
 */
export function useActivitySharing(userId: string | null, active: boolean) {
  const stored = useMemo(() => readActivitySettings(userId), [userId]);
  const [changed, setChanged] = useState<{ userId: string; settings: ActivitySettings } | null>(null);
  // Never one account's choice under another's name, not even for one render.
  const settings = changed && changed.userId === userId ? changed.settings : stored;
  const sharer = useRef<ActivitySharer | null>(null);

  useEffect(() => {
    if (!userId) return;
    const current = newSharer();
    sharer.current = current;
    const unsubscribe = onActivitySettingsChange(userId, (next) => setChanged({ userId, settings: next }));
    return () => {
      unsubscribe();
      current.dispose();
      sharer.current = null;
    };
  }, [userId]);

  useEffect(() => {
    sharer.current?.update(active && canDetectActivity(), settings);
  }, [active, settings, userId]);
}
