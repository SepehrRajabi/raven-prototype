import { isTauri } from "@tauri-apps/api/core";
import { isAndroid } from "@/mobileNative/platform";

/**
 * Whether this build can send and download files. The transfer engine is in the desktop
 * app only, so the web client and the Android app show a file without offering either.
 * Under bun test there is no window, and it counts as the desktop.
 */
export const canTransferFiles = !isAndroid && (typeof window === "undefined" || isTauri());
