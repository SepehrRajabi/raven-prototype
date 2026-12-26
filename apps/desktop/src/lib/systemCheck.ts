// The words and install commands for Settings › System check. The facts come from
// `src-tauri/src/system_check.rs`, which looks only when it is asked.

import { invoke } from "@tauri-apps/api/core";
import { installCommand } from "@/lib/library/webmPlayback";

export type SystemPart = "webView" | "display" | "drawing" | "video" | "screenShare" | "systemAudio" | "sound" | "passwordStore";

export interface CheckedPart {
  part: SystemPart;
  works: boolean;
  value: string;
  missing: string[];
  detail: string;
}

export interface SystemCheck {
  parts: CheckedPart[];
  distro: string[];
  desktop: string[];
  /** Null where Raven has no such choice (everywhere but Linux). */
  softwareDrawing: boolean | null;
  /** Raven runs in a Flatpak; `distro` is then the system around it. */
  flatpak: boolean;
}

export interface PartReport {
  part: SystemPart;
  works: boolean;
  label: string;
  /** What Raven uses it for. */
  purpose: string;
  /** Short state for the right-hand side. */
  state: string;
  /** What is wrong and what still works; empty when nothing is. */
  problem: string;
  fix: string;
  /** A command that installs what is missing, or null when none is known or it wouldn't help. */
  install: string | null;
  detail: string;
}

export const runSystemCheck = () => invoke<SystemCheck>("system_check");
export const setSoftwareDrawing = (on: boolean) => invoke<void>("system_set_software_drawing", { on });

const LABELS: Record<SystemPart, [label: string, purpose: string]> = {
  webView: ["Web view", "Draws Raven’s window."],
  display: ["Display", "How Raven’s windows reach your desktop."],
  drawing: ["Graphics", "What draws Raven’s window."],
  video: ["GIFs and video stickers", "Played by GStreamer."],
  screenShare: ["Screen sharing", "The desktop’s screen-sharing portal and GStreamer’s PipeWire plugin."],
  systemAudio: ["Sharing sound", "PipeWire’s tools, to share what your computer plays."],
  sound: ["Microphone and speakers", "The sound devices Raven can use."],
  passwordStore: ["Password store", "Where the system keeps your sign-in."],
};

type Packages = Partial<Record<"arch" | "debian" | "fedora" | "suse" | "void" | "gentoo", string>>;

const PACKAGES: Record<string, Packages> = {
  pipewiresrc: { arch: "gst-plugin-pipewire", debian: "gstreamer1.0-pipewire", fedora: "pipewire-gstreamer", suse: "gstreamer-plugin-pipewire", void: "gstreamer1-pipewire" },
  gstLaunch: { arch: "gstreamer", debian: "gstreamer1.0-tools", fedora: "gstreamer1", suse: "gstreamer-utils", void: "gstreamer1", gentoo: "media-libs/gstreamer" },
  pwRecord: { arch: "pipewire", debian: "pipewire-bin", fedora: "pipewire-utils", suse: "pipewire-tools", void: "pipewire", gentoo: "media-video/pipewire" },
  passwordStore: { arch: "gnome-keyring", debian: "gnome-keyring", fedora: "gnome-keyring", suse: "gnome-keyring", void: "gnome-keyring", gentoo: "gnome-base/gnome-keyring" },
};
PACKAGES.pwDump = PACKAGES.pwRecord;

/** What Raven's Flatpak brings with it, so installing the system's package does not help. */
const IN_FLATPAK = new Set(["gstLaunch", "pipewiresrc", "pwRecord", "pwDump"]);

const FLATPAK_FIX =
  "Raven’s Flatpak brings GStreamer and PipeWire’s tools with it, so this shouldn’t be missing. Update Raven with flatpak update, then restart it. If it stays, report it with the text below.";

const MANAGERS: Record<keyof Packages, string> = {
  arch: "sudo pacman -S --needed",
  debian: "sudo apt install",
  fedora: "sudo dnf install",
  suse: "sudo zypper install",
  void: "sudo xbps-install -S",
  gentoo: "sudo emerge",
};

const FAMILIES = new Map<string, keyof Packages>(Object.entries({
  arch: "arch", debian: "debian", ubuntu: "debian", fedora: "fedora", rhel: "fedora", suse: "suse", opensuse: "suse", void: "void", gentoo: "gentoo",
} as const));

const PORTAL_BACKENDS: Record<"kde" | "gnome" | "hyprland" | "wlr", Packages> = {
  kde: { arch: "xdg-desktop-portal-kde", debian: "xdg-desktop-portal-kde", fedora: "xdg-desktop-portal-kde", suse: "xdg-desktop-portal-kde6", void: "xdg-desktop-portal-kde", gentoo: "kde-plasma/xdg-desktop-portal-kde" },
  gnome: { arch: "xdg-desktop-portal-gnome", debian: "xdg-desktop-portal-gnome", fedora: "xdg-desktop-portal-gnome", suse: "xdg-desktop-portal-gnome", void: "xdg-desktop-portal-gnome", gentoo: "sys-apps/xdg-desktop-portal-gnome" },
  // Fedora and Void don't have it in their own repositories.
  hyprland: { arch: "xdg-desktop-portal-hyprland", debian: "xdg-desktop-portal-hyprland", suse: "xdg-desktop-portal-hyprland", gentoo: "gui-libs/xdg-desktop-portal-hyprland" },
  wlr: { arch: "xdg-desktop-portal-wlr", debian: "xdg-desktop-portal-wlr", fedora: "xdg-desktop-portal-wlr", suse: "xdg-desktop-portal-wlr", void: "xdg-desktop-portal-wlr", gentoo: "gui-libs/xdg-desktop-portal-wlr" },
};

/** The part of the portal that shares the screen belongs to the desktop. */
function portalPackages(desktop: string[], family: keyof Packages): string | null {
  const base = family === "gentoo" ? "sys-apps/xdg-desktop-portal" : "xdg-desktop-portal";
  const backend = desktop.includes("kde") ? "kde"
    : desktop.includes("gnome") ? "gnome"
    : desktop.includes("hyprland") ? "hyprland"
    : desktop.some((name) => ["sway", "river", "wayfire", "labwc", "wlroots"].includes(name)) ? "wlr"
    : null;
  if (!backend) return base;
  const half = PORTAL_BACKENDS[backend][family];
  return half ? `${base} ${half}` : null;
}

/** The command that installs these missing things, or null when one of them has no known package. */
export function installMissing(missing: string[], distro: string[], desktop: string[]): string | null {
  const family = distro.map((id) => FAMILIES.get(id)).find(Boolean);
  if (!family || !missing.length) return null;
  const packages = missing.map((name) => (name === "portal" ? portalPackages(desktop, family) : PACKAGES[name]?.[family]));
  if (packages.some((name) => !name)) return null;
  return `${MANAGERS[family]} ${[...new Set(packages.join(" ").split(" "))].join(" ")}`;
}

/** Everything the page and the copied report say about one part. */
export function describePart(part: CheckedPart, check: SystemCheck): PartReport {
  const [label, purpose] = LABELS[part.part];
  const report: PartReport = {
    part: part.part, works: part.works, label, purpose,
    state: part.value || (part.works ? "Works" : "Not working"),
    problem: "", fix: "", install: null, detail: part.detail,
  };
  if (part.part === "drawing") report.state = check.softwareDrawing ? "Software drawing" : "Graphics card";
  if (part.works) return report;
  const install = installMissing(part.missing, check.distro, check.desktop);
  switch (part.part) {
    case "video":
      report.problem = part.missing.length
        ? `GStreamer has no ${part.missing.join(", ")}. GIFs and video stickers show a still picture.`
        : `${part.detail ? "Raven can’t use GStreamer" : "GStreamer isn’t installed"}. GIFs and video stickers show a still picture.`;
      report.install = part.detail ? null : installCommand(check.distro);
      report.fix = part.detail
        ? "The GStreamer on this system doesn’t load together with Raven’s libraries. Update your system, then restart Raven."
        : report.install ? "Install the plugins, then restart Raven." : "Install GStreamer’s “base” and “good” plugin packages, then restart Raven.";
      break;
    case "screenShare": {
      const lacking = [
        part.missing.includes("portal") && "a screen-sharing portal that answers",
        part.missing.includes("gstLaunch") && "GStreamer’s gst-launch-1.0",
        part.missing.includes("pipewiresrc") && "GStreamer’s PipeWire plugin",
      ].filter((name): name is string => Boolean(name));
      report.problem = `This system is missing ${listAnd(lacking)}. You can’t share your screen; watching other people’s works.`;
      report.install = install;
      report.fix = part.missing.includes("portal")
        ? "Install what is missing, then sign out of your desktop and in again, so the portal starts."
        : "Install what is missing, then check again.";
      break;
    }
    case "systemAudio":
      report.problem = part.missing.length
        ? "PipeWire’s pw-record and pw-dump aren’t both installed. You can’t share your computer’s sound; your microphone works."
        : "PipeWire isn’t running, or has no output. You can’t share your computer’s sound; your microphone may still work.";
      report.install = install;
      report.fix = install ? "Install PipeWire’s tools, then check again." : "Start PipeWire for your session, then check again.";
      break;
    case "sound": {
      const none = part.missing.map((name) => (name === "microphone" ? "microphone" : "speaker or headphones"));
      report.problem = `The system lists no ${none.join(" and no ")}.${part.missing.includes("microphone") ? " People can’t hear you in calls." : ""}${part.missing.includes("speaker") ? " You can’t hear calls." : ""}`;
      report.fix = "Connect one and see that your system’s sound settings show it, then check again.";
      break;
    }
    case "passwordStore":
      report.problem = "No password store answers. Raven keeps your sign-in in its own files instead, where any program you run can read it.";
      report.install = install;
      report.fix = check.distro.length
        ? "Install one, such as GNOME Keyring or KWallet, and sign out of your desktop and in again. Then restart Raven."
        : "Restart your computer. If it stays, report it with the text below.";
      break;
    default:
      report.problem = "It doesn’t work.";
  }
  // GIFs play through the Flatpak's own GStreamer; only what lives outside it, such as the
  // portal, is the system's to install.
  if (check.flatpak && (part.part === "video" || part.missing.some((name) => IN_FLATPAK.has(name)))) {
    const outside = part.part === "video" ? [] : part.missing.filter((name) => !IN_FLATPAK.has(name));
    report.install = installMissing(outside, check.distro, check.desktop);
    report.fix = FLATPAK_FIX;
  }
  return report;
}

/** Plain text for a bug report. It names parts of the system, never the person or a server. */
export function reportText(check: SystemCheck, version: string): string {
  const head = [
    `Raven ${version}${check.flatpak ? " (Flatpak)" : ""}`,
    check.distro.length ? `System: ${check.distro[0]}${check.desktop.length ? `, ${check.desktop.join(" ")}` : ""}` : null,
  ];
  const parts = check.parts.map((part) => describePart(part, check)).flatMap((report) => [
    `${report.works ? "[ok]" : "[!!]"} ${report.label}: ${report.state}`,
    ...(report.works ? [] : [report.problem, report.detail].filter(Boolean).map((line) => `     ${line.replace(/\n/g, "\n     ")}`)),
  ]);
  return [...head.filter(Boolean), ...parts].join("\n");
}

function listAnd(items: string[]) {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
