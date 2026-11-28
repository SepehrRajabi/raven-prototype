import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  ACTIVITY_POLL_MS,
  canDetectActivity,
  listRunningApps,
  onActivitySettingsChange,
  pickActivity,
  readActivitySettings,
  sameActivity,
  type ActivityApp,
  type ActivitySettings,
} from "@/lib/status";

/**
 * Shares what you are using while you have that turned on, from the apps you added.
 *
 * `active` is false while signed out, on a server without statuses, or while you are
 * Invisible: then nothing is looked at, and anything already shown is cleared. Only a
 * change is sent. The server ends it when the app says goodbye or stops being online.
 */
export function useActivitySharing(userId: string | null | undefined, active: boolean) {
  const [settings, setSettings] = useState<ActivitySettings>(() => readActivitySettings(userId));
  // What the server was last told for this account, so only a change is sent.
  const sent = useRef<{ userId: string | null | undefined; activity: ActivityApp | null }>({ userId, activity: null });

  useEffect(() => {
    setSettings(readActivitySettings(userId));
    if (!userId) return;
    return onActivitySettingsChange(userId, setSettings);
  }, [userId]);

  useEffect(() => {
    if (sent.current.userId !== userId) sent.current = { userId, activity: null };
    if (!userId) return;
    let cancelled = false;
    let timer: number | null = null;

    const send = async (next: ActivityApp | null) => {
      const previous = sent.current.activity;
      if (sameActivity(previous, next)) return;
      sent.current = { userId, activity: next };
      try {
        if (next) await api.setActivity(next.kind, next.name);
        else await api.clearActivity();
      } catch {
        // Tried again on the next look, or when sharing changes.
        if (sent.current.userId === userId) sent.current = { userId, activity: previous };
      }
    };

    const sharing = active && settings.enabled && settings.apps.length > 0 && canDetectActivity();
    if (!sharing) {
      void send(null);
      return;
    }
    const look = async () => {
      try {
        const running = await listRunningApps();
        if (!cancelled) await send(pickActivity(settings.apps, running));
      } catch {
        // The list could not be read this time; what is shown stays until the next look.
      }
      if (!cancelled) timer = window.setTimeout(() => void look(), ACTIVITY_POLL_MS);
    };
    void look();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [active, settings, userId]);
}
