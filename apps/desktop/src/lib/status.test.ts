import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  activityLine,
  hasStatus,
  onActivitySettingsChange,
  pickActivity,
  readActivitySettings,
  sameActivity,
  statusAudience,
  statusCaption,
  statusClearsAt,
  statusClearsLine,
  statusHasCleared,
  statusLine,
  writeActivitySettings,
  type ActivityApp,
} from "./status";

const realWindow = (globalThis as { window?: unknown }).window;

beforeAll(() => {
  const store = new Map<string, string>();
  const target = new EventTarget();
  (globalThis as { window?: unknown }).window = Object.assign(target, {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    },
  });
});

afterAll(() => {
  (globalThis as { window?: unknown }).window = realWindow;
});

const chess: ActivityApp = { id: "org.chess", name: "Chess", kind: "playing" };
const music: ActivityApp = { id: "com.apple.Music", name: "Music", kind: "listening" };

describe("activity settings", () => {
  test("start off, and are kept per account", () => {
    expect(readActivitySettings("ana")).toEqual({ enabled: false, apps: [] });
    expect(readActivitySettings(null)).toEqual({ enabled: false, apps: [] });
    writeActivitySettings("ana", { enabled: true, apps: [chess] });
    expect(readActivitySettings("ana")).toEqual({ enabled: true, apps: [chess] });
    expect(readActivitySettings("ben")).toEqual({ enabled: false, apps: [] });
  });

  test("drop what is not an app and fix an unknown verb", () => {
    window.localStorage.setItem(
      "raven.activity.cy",
      JSON.stringify({ enabled: "yes", apps: [{ id: "a", name: " Blender ", kind: "building" }, { id: "", name: "x" }, { name: "no id" }, null] }),
    );
    expect(readActivitySettings("cy")).toEqual({ enabled: false, apps: [{ id: "a", name: "Blender", kind: "using" }] });
    window.localStorage.setItem("raven.activity.cy", "{not json");
    expect(readActivitySettings("cy")).toEqual({ enabled: false, apps: [] });
  });

  test("tell this window when they change, for that account only", () => {
    const seen: boolean[] = [];
    const stop = onActivitySettingsChange("dee", (settings) => seen.push(settings.enabled));
    writeActivitySettings("dee", { enabled: true, apps: [] });
    writeActivitySettings("eve", { enabled: true, apps: [] });
    stop();
    writeActivitySettings("dee", { enabled: false, apps: [] });
    expect(seen).toEqual([true]);
  });
});

describe("picking the activity", () => {
  test("is the first of your apps that is open, in your order", () => {
    const running = [{ id: "com.apple.Music", name: "Music" }, { id: "org.chess", name: "Chess" }, { id: "other", name: "Other" }];
    expect(pickActivity([chess, music], running)).toEqual(chess);
    expect(pickActivity([music, chess], running)).toEqual(music);
    expect(pickActivity([chess], [{ id: "other", name: "Other" }])).toBeNull();
    expect(pickActivity([], running)).toBeNull();
  });

  test("a change is a different name or verb", () => {
    expect(sameActivity(chess, { ...chess })).toBe(true);
    expect(sameActivity(chess, { ...chess, kind: "watching" })).toBe(false);
    expect(sameActivity(chess, null)).toBe(false);
    expect(sameActivity(null, null)).toBe(true);
  });
});

describe("status lines", () => {
  test("what they typed comes first, then what they are using", () => {
    expect(statusLine({ text: "Mixing tonight", emoji: "🎧", activityKind: "playing", activityName: "Chess" })).toBe("Mixing tonight");
    expect(statusLine({ activityKind: "listening", activityName: "Music" })).toBe("Listening to Music");
    expect(statusCaption({ text: "Mixing tonight", emoji: "🎧" })).toBe("🎧 Mixing tonight");
    expect(statusCaption({ emoji: "🎧" })).toBe("🎧");
    expect(statusCaption({ emoji: "🎧", activityKind: "playing", activityName: "Chess" })).toBe("🎧 Playing Chess");
    expect(statusCaption(undefined)).toBe("");
    expect(activityLine({ activityName: "Blender" })).toBe("Using Blender");
    expect(hasStatus({})).toBe(false);
    expect(hasStatus({ emoji: "🎧" })).toBe(true);
  });

  test("say who sees it, in the person's own words", () => {
    const nouns = { treeSingular: "Space", treePlural: "Spaces" };
    expect(statusAudience(0, nouns)).toBe("Your friends see it while you’re online. No spaces see it.");
    expect(statusAudience(null, nouns)).toBe("Your friends see it while you’re online. Your spaces haven’t all loaded, so some of them may see it too.");
    expect(statusAudience(1, nouns)).toBe("Your friends see it while you’re online, and so do the members of 1 space.");
    expect(statusAudience(3, { treeSingular: "Tree", treePlural: "Trees" })).toBe("Your friends see it while you’re online, and so do the members of 3 trees.");
  });
});

describe("when a status clears", () => {
  const now = new Date(2026, 10, 28, 14, 30, 0);

  test("follows the choice", () => {
    expect(statusClearsAt("never", now)).toBeNull();
    expect(Date.parse(statusClearsAt("1h", now)!)).toBe(now.getTime() + 60 * 60 * 1000);
    expect(Date.parse(statusClearsAt("4h", now)!)).toBe(now.getTime() + 4 * 60 * 60 * 1000);
    const today = new Date(statusClearsAt("today", now)!);
    expect([today.getDate(), today.getHours(), today.getMinutes()]).toEqual([28, 23, 59]);
  });

  test("today, set in its last second, still lies ahead", () => {
    const late = new Date(2026, 10, 28, 23, 59, 59, 500);
    expect(Date.parse(statusClearsAt("today", late)!)).toBeGreaterThan(late.getTime());
  });

  test("is said as a time, with the day when it is not today", () => {
    expect(statusClearsLine(null, now)).toBe("");
    expect(statusClearsLine(new Date(2026, 10, 28, 18, 0).toISOString(), now)).toMatch(/^Clears at /);
    expect(statusClearsLine(new Date(2026, 10, 29, 9, 0).toISOString(), now)).toMatch(/^Clears tomorrow at /);
    expect(statusClearsLine(new Date(2026, 11, 5, 9, 0).toISOString(), now)).toMatch(/^Clears .+ at /);
  });
});

test("a clearing time that has come is gone, and no time never comes", () => {
  const now = new Date("2026-11-28T18:01:00Z");
  expect(statusHasCleared("2026-11-28T18:00:00Z", now)).toBe(true);
  expect(statusHasCleared("2026-11-28T18:01:00Z", now)).toBe(true);
  expect(statusHasCleared("2026-11-28T18:02:00Z", now)).toBe(false);
  expect(statusHasCleared("not a time", now)).toBe(true);
  expect(statusHasCleared(null, now)).toBe(false);
});
