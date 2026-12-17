import { useEffect, useRef, useState } from "react";
import { ActivitySharer } from "@/lib/activitySharing";
import { api } from "@/lib/api";
import { canDetectActivity, listRunningApps, onActivitySettingsChange, readActivitySettings, type ActivitySettings } from "@/lib/status";

function newSharer() {
  return new ActivitySharer({
    listApps: listRunningApps,
    setActivity: (activity) => api.setActivity(activity.kind, activity.name),
    clearActivity: () => api.clearActivity(),
    schedule: (callback, ms) => {
      const timer = window.setTimeout(callback, ms);
      return () => window.clearTimeout(timer);
    },
  });
}

/**
 * Shares what you are using while you have that turned on, from the apps you added.
 *
 * `active` is false while signed out, on a server without statuses, or while you are
 * Invisible: then nothing is looked at, and anything already shown is cleared. Only a
 * change is sent. The server ends it when the app says goodbye or stops being online.
 */
export function useActivitySharing(userId: string | null | undefined, active: boolean) {
  const [settings, setSettings] = useState<ActivitySettings>(() => readActivitySettings(userId));
  // Each account has its own, so what was sent for one is never taken for another's.
  const sharer = useRef<{ userId: string; current: ActivitySharer } | null>(null);

  useEffect(() => {
    setSettings(readActivitySettings(userId));
    if (!userId) return;
    return onActivitySettingsChange(userId, setSettings);
  }, [userId]);

  useEffect(() => {
    if (!userId) {
      sharer.current = null;
      return;
    }
    if (sharer.current?.userId !== userId) sharer.current = { userId, current: newSharer() };
    const { current } = sharer.current;
    current.update(active && canDetectActivity(), settings);
    return () => current.stop();
  }, [active, settings, userId]);
}
