import { describe, expect, test } from "bun:test";
import { decideWebm, describeWebmProblem, installCommand, webviewPlaysWebm, type NativePlayback } from "./webmPlayback";

const native = (part: Partial<NativePlayback> = {}): NativePlayback => ({ ready: true, cause: null, missing: [], detail: "", distro: ["arch"], flatpak: false, ...part });
const video = (answers: Record<string, CanPlayTypeResult>) => ({ canPlayType: (type: string) => answers[type] ?? "" }) as HTMLVideoElement;

describe("webviewPlaysWebm", () => {
  test("no when it claims nothing, yes for VP9 or WebM in general", () => {
    expect(webviewPlaysWebm(video({}))).toBe(false);
    expect(webviewPlaysWebm(video({ 'video/webm; codecs="vp9"': "probably" }))).toBe(true);
    expect(webviewPlaysWebm(video({ "video/webm": "maybe" }))).toBe(true);
  });
});

describe("decideWebm", () => {
  test("away from Linux only the webview is asked, and there is nothing to report", () => {
    expect(decideWebm(true, null)).toEqual({ plays: true, problem: null });
    expect(decideWebm(false, native({ distro: [] }))).toEqual({ plays: false, problem: null });
  });

  test("a missing plugin stops playback even when the webview says yes", () => {
    // Without autoaudiosink WebKit still claims WebM, then freezes.
    const result = decideWebm(true, native({ ready: false, cause: "missingPlugins", missing: ["autoaudiosink"] }));
    expect(result.plays).toBe(false);
    expect(result.problem).toEqual({ cause: "missingPlugins", missing: ["autoaudiosink"], detail: "", install: "sudo pacman -S gst-plugins-base gst-plugins-good", flatpak: false });
  });

  test("a webview that says no with everything installed is its own cause", () => {
    expect(decideWebm(false, native()).problem?.cause).toBe("webview");
  });

  test("installing is offered only where it helps", () => {
    for (const cause of ["incompatible", "turnedOff"] as const) expect(decideWebm(false, native({ ready: false, cause })).problem?.install).toBeNull();
  });

  test("in a Flatpak the system's plugins are never the answer", () => {
    for (const cause of ["notInstalled", "missingPlugins"] as const) {
      const { problem } = decideWebm(false, native({ ready: false, cause, missing: ["vp9dec"], flatpak: true }));
      expect(problem).toMatchObject({ cause, install: null, flatpak: true });
      expect(describeWebmProblem(problem!)).toContain("Raven’s Flatpak");
    }
  });

  test("an unknown distribution on Linux still gets the cause", () => {
    expect(decideWebm(false, native({ ready: false, cause: "notInstalled", distro: [] })).problem).toMatchObject({ cause: "notInstalled", install: null });
  });
});

test("the command follows the distribution, then what it is like", () => {
  expect(installCommand(["void"])).toContain("xbps-install");
  expect(installCommand(["linuxmint", "ubuntu", "debian"])).toContain("apt install");
  expect(installCommand(["opensuse-tumbleweed", "opensuse", "suse"])).toContain("zypper");
  expect(installCommand(["constructor", "nixos"])).toBeNull();
});

test("the cause names what is missing", () => {
  expect(describeWebmProblem({ cause: "missingPlugins", missing: ["matroskademux", "vp9dec", "autoaudiosink"], detail: "", install: null, flatpak: false }))
    .toBe("GStreamer is installed, but it has no matroskademux, vp9dec or autoaudiosink.");
});
