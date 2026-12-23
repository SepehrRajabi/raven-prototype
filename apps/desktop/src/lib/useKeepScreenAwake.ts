import { useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

const RECHECK_MS = 5000;

/**
 * Whether anyone can see this window. The page alone is not enough: WebView2 goes on
 * calling itself visible while its window is minimised or hidden in the tray.
 */
async function windowShown() {
  if (document.visibilityState !== "visible") return false;
  try {
    const appWindow = getCurrentWindow();
    const [minimised, visible] = await Promise.all([appWindow.isMinimized(), appWindow.isVisible()]);
    return visible && !minimised;
  } catch {
    // No window to ask (a phone, a plain browser): the page's answer stands.
    return true;
  }
}

/**
 * Keeps the display from dimming or turning off while `active` and the window is shown.
 * Watching a shared screen is using the computer with no key pressed, and a picture drawn
 * on a canvas, unlike a playing `<video>`, does not tell the system so. A webview without
 * the Screen Wake Lock API is left to the system's power settings.
 */
export function useKeepScreenAwake(active: boolean) {
  useEffect(() => {
    if (!active || !navigator.wakeLock) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    // One change at a time, each looking at the window as it is by then.
    let queue = Promise.resolve();
    const sync = () => {
      queue = queue.then(async () => {
        const wanted = !done && await windowShown();
        if (!wanted) {
          await lock?.release();
          lock = null;
        } else if (!lock || lock.released) {
          lock = await navigator.wakeLock.request("screen");
        }
        // Refused (a low battery can do that): the power settings apply.
      }).catch(() => undefined);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    // Minimising or hiding the window raises no event that can be relied on, so look.
    // Display timeouts are minutes long: a few seconds late costs nothing.
    const recheck = window.setInterval(sync, RECHECK_MS);
    return () => {
      done = true;
      window.clearInterval(recheck);
      document.removeEventListener("visibilitychange", sync);
      sync();
    };
  }, [active]);
}
