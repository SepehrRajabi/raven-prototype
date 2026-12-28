import { describe, expect, test } from "bun:test";
import { describePart, installMissing, reportText, type CheckedPart, type SystemCheck } from "./systemCheck";

const part = (over: Partial<CheckedPart>): CheckedPart => ({ part: "screenShare", works: false, value: "", missing: [], detail: "", ...over });
const check = (over: Partial<SystemCheck> = {}): SystemCheck => ({ parts: [], distro: ["arch"], desktop: ["hyprland"], softwareDrawing: false, flatpak: false, ...over });

describe("installMissing", () => {
  test("names each package once, for the distribution's family", () => {
    expect(installMissing(["pwRecord", "pwDump"], ["linuxmint", "ubuntu"], [])).toBe("sudo apt install pipewire-bin");
  });

  test("the portal comes with the desktop's own half", () => {
    expect(installMissing(["portal"], ["arch"], ["hyprland"])).toBe("sudo pacman -S --needed xdg-desktop-portal xdg-desktop-portal-hyprland");
    expect(installMissing(["portal"], ["fedora"], ["gnome"])).toBe("sudo dnf install xdg-desktop-portal xdg-desktop-portal-gnome");
    expect(installMissing(["portal"], ["void"], ["sway"])).toBe("sudo xbps-install -S xdg-desktop-portal xdg-desktop-portal-wlr");
    expect(installMissing(["portal"], ["arch"], ["i3"])).toBe("sudo pacman -S --needed xdg-desktop-portal");
  });

  test("says nothing rather than half a command", () => {
    expect(installMissing(["gstLaunch", "pipewiresrc"], ["gentoo"], [])).toBeNull();
    expect(installMissing(["pipewiresrc"], ["nixos"], [])).toBeNull();
    expect(installMissing([], ["arch"], [])).toBeNull();
  });
});

describe("describePart", () => {
  test("in a Flatpak, what the Flatpak brings is not the system's to install", () => {
    const flatpak = check({ flatpak: true });
    const share = describePart(part({ missing: ["portal", "pipewiresrc"] }), flatpak);
    expect(share.install).toBe("sudo pacman -S --needed xdg-desktop-portal xdg-desktop-portal-hyprland");
    expect(share.fix).toContain("flatpak update");
    const sound = describePart(part({ part: "systemAudio", missing: ["pwRecord", "pwDump"] }), flatpak);
    expect(sound.install).toBeNull();
    expect(sound.fix).toContain("flatpak update");
    const gifs = describePart(part({ part: "video", missing: ["matroskademux"] }), flatpak);
    expect(gifs.install).toBeNull();
    expect(gifs.fix).toContain("flatpak update");
    // A .flatpak installed by hand is not updated by flatpak update; its runtime is.
    expect(gifs.fix).toContain("install the newest .flatpak");
    // The portal alone is outside the Flatpak.
    expect(describePart(part({ missing: ["portal"] }), flatpak).fix).not.toContain("flatpak update");
    expect(describePart(part({ part: "passwordStore", missing: ["passwordStore"] }), flatpak).install).toBe("sudo pacman -S --needed gnome-keyring");
  });

  test("names every missing half of screen sharing and what still works", () => {
    const { problem, install } = describePart(part({ missing: ["portal", "pipewiresrc"] }), check());
    expect(problem).toContain("portal");
    expect(problem).toContain("PipeWire plugin");
    expect(problem).toContain("watching other people’s works");
    expect(install).toContain("gst-plugin-pipewire");
  });

  test("says whether the person can be heard", () => {
    expect(describePart(part({ part: "sound", missing: ["microphone"] }), check()).problem).toContain("People can’t hear you");
    expect(describePart(part({ part: "sound", missing: ["speaker"] }), check()).problem).not.toContain("People can’t hear you");
  });

  test("a GStreamer that doesn't load is not fixed by installing it", () => {
    expect(describePart(part({ part: "video", missing: ["vp9dec"], detail: "GLIBC_9 not found" }), check()).install).toBeNull();
    expect(describePart(part({ part: "video", missing: ["vp9dec"] }), check()).install).toContain("gst-plugins-good");
  });

  test("a part that works has no problem", () => {
    expect(describePart(part({ part: "webView", works: true, value: "WebKitGTK 2.50" }), check())).toMatchObject({ state: "WebKitGTK 2.50", problem: "", install: null });
    expect(describePart(part({ part: "drawing", works: true }), check({ softwareDrawing: true })).state).toBe("Software drawing");
  });
});

test("the report marks what fails and carries the system's own words", () => {
  const text = reportText(check({ parts: [part({ part: "display", works: true, value: "Wayland" }), part({ missing: ["portal"], detail: "ServiceUnknown" })] }), "0.1.13");
  expect(text).toContain("Raven 0.1.13\nSystem: arch, hyprland");
  expect(text).toContain("[ok] Display: Wayland");
  expect(text).toContain("[!!] Screen sharing: Not working");
  expect(text).toContain("ServiceUnknown");
});
