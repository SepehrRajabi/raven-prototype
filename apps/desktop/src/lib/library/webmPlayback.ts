// Whether GIFs and video stickers can play here, and what to tell the person when they
// can't. On Linux the webview needs GStreamer plugins, and a <video> without them freezes
// the page, so nothing may create one before `webmPlayback()` has said yes.

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { logUiError } from "@/lib/diagnostics";

export type PlaybackCause = "notInstalled" | "incompatible" | "turnedOff" | "missingPlugins";

/** The native check's answer (`src-tauri/src/video_playback.rs`). */
export interface NativePlayback {
  ready: boolean;
  cause: PlaybackCause | null;
  missing: string[];
  detail: string;
  distro: string[];
  /** Raven runs in a Flatpak, which brings its own GStreamer; `distro` is the system around it. */
  flatpak: boolean;
}

export interface WebmProblem {
  /** "webview" when GStreamer has every part and the webview still says no. */
  cause: PlaybackCause | "webview";
  missing: string[];
  detail: string;
  /** The command that installs what is missing, or null when it wouldn't help or isn't known. */
  install: string | null;
  flatpak: boolean;
}

/** What to do when something the Flatpak brings is missing. The system's packages don't reach it. */
export const FLATPAK_FIX =
  "Raven’s Flatpak brings GStreamer and PipeWire’s tools with it, so this shouldn’t happen. Run flatpak update, which updates the runtime they come from, and install the newest .flatpak of Raven if this isn’t it. Then restart Raven. If it stays like this, report it.";

export interface WebmPlayback {
  plays: boolean;
  /** Set when there is something to tell the person: on Linux only. */
  problem: WebmProblem | null;
}

const INSTALL = new Map(Object.entries({
  arch: "sudo pacman -S gst-plugins-base gst-plugins-good",
  debian: "sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good",
  ubuntu: "sudo apt install gstreamer1.0-plugins-base gstreamer1.0-plugins-good",
  fedora: "sudo dnf install gstreamer1-plugins-base gstreamer1-plugins-good",
  suse: "sudo zypper install gstreamer-plugins-base gstreamer-plugins-good",
  opensuse: "sudo zypper install gstreamer-plugins-base gstreamer-plugins-good",
  void: "sudo xbps-install -S gst-plugins-base1 gst-plugins-good1",
  gentoo: "sudo emerge media-libs/gst-plugins-base media-libs/gst-plugins-good media-plugins/gst-plugins-vpx",
}));

/** The install command for a distribution, from its os-release ids, most specific first. */
export function installCommand(distro: string[]): string | null {
  for (const id of distro) {
    const command = INSTALL.get(id);
    if (command) return command;
  }
  return null;
}

/** What the webview and the native check say together. `native` is null outside the desktop app. */
export function decideWebm(webviewSaysYes: boolean, native: NativePlayback | null): WebmPlayback {
  // Away from Linux the native check has nothing to add, and names no distribution.
  if (!native || (native.ready && native.distro.length === 0)) return { plays: webviewSaysYes, problem: null };
  if (native.ready && webviewSaysYes) return { plays: true, problem: null };
  const cause = native.cause ?? "webview";
  return {
    plays: false,
    problem: {
      cause,
      missing: native.missing,
      detail: native.detail,
      install: !native.flatpak && (cause === "notInstalled" || cause === "missingPlugins") ? installCommand(native.distro) : null,
      flatpak: native.flatpak,
    },
  };
}

export function webviewPlaysWebm(video: Pick<HTMLVideoElement, "canPlayType">): boolean {
  return video.canPlayType('video/webm; codecs="vp9"') !== "" || video.canPlayType("video/webm") !== "";
}

const problemListeners = new Set<(problem: WebmProblem) => void>();
let answer: Promise<WebmPlayback> | null = null;

/** Asked once, the first time something would play; it holds until Raven restarts. */
export function webmPlayback(): Promise<WebmPlayback> {
  answer ??= invoke<NativePlayback>("video_playback_check")
    .catch(() => null)
    .then((native) => {
      const result = decideWebm(webviewPlaysWebm(document.createElement("video")), native);
      if (result.problem) {
        const { cause, missing, detail } = result.problem;
        logUiError("video playback", `${cause}; missing: ${missing.join(", ") || "none"}; ${detail}`);
        for (const listener of [...problemListeners]) listener(result.problem);
      }
      return result;
    });
  return answer;
}

/** Hears of the problem once it is found, if there is one. */
export function onWebmProblem(listener: (problem: WebmProblem) => void) {
  problemListeners.add(listener);
  return () => {
    problemListeners.delete(listener);
  };
}

/** Null until it is known. Asks only once something is `wanted` on screen. */
export function useWebmPlays(wanted: boolean): boolean | null {
  const [plays, setPlays] = useState<boolean | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void webmPlayback().then((result) => live && setPlays(result.plays));
    return () => {
      live = false;
    };
  }, [wanted]);
  return plays;
}

/** The cause in a sentence or two, for the notice and the dialog. */
export function describeWebmProblem(problem: WebmProblem): string {
  switch (problem.cause) {
    case "notInstalled":
      return problem.flatpak
        ? "The GStreamer in Raven’s Flatpak doesn’t load. Raven’s window plays video through it."
        : "GStreamer isn’t installed on this system. Raven’s window plays video through it.";
    case "incompatible":
      return "The GStreamer on this system doesn’t load together with the libraries in Raven’s AppImage.";
    case "turnedOff":
      return "Raven was started with RAVEN_GSTREAMER=bundled, so it doesn’t use this system’s GStreamer.";
    case "missingPlugins":
      return `${problem.flatpak ? "The GStreamer in Raven’s Flatpak" : "GStreamer is installed, but it"} has no ${listOf(problem.missing)}.`;
    case "webview":
      return "GStreamer has every part it needs, but the web view (WebKitGTK) says it can’t play WebM.";
  }
}

function listOf(items: string[]) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`;
}
