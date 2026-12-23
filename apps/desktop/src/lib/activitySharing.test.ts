import { describe, expect, test } from "bun:test";
import { ACTIVITY_REPEAT_MS, ACTIVITY_RETRY_MAX_MS, ActivitySharer } from "./activitySharing";
import { ACTIVITY_POLL_MS, type ActivityApp, type RunningApp } from "./status";

const chess: ActivityApp = { id: "org.chess", name: "Chess", kind: "playing" };
const blender: ActivityApp = { id: "org.blender", name: "Blender", kind: "using" };
const on = { enabled: true, apps: [chess, blender] };
const off = { enabled: false, apps: [chess, blender] };
const never = { enabled: false, apps: [] };

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

type Outcome = "ok" | "refused" | "lost";

/** A sharer with a pretend computer, server and clock. */
function setup() {
  let clock = 1_000_000;
  let timers: { callback: () => void; at: number; ms: number }[] = [];
  let hold: Promise<void> | null = null;
  const world = {
    open: [] as RunningApp[],
    listFails: false,
    /** "refused" never reaches the server, "lost" does but its answer does not come back. */
    outcome: "ok" as Outcome,
    looks: 0,
    calls: [] as string[],
    /** What the server shows for this device. */
    shown: null as string | null,
    timers: () => timers.map((timer) => timer.ms),
    /** Lets time pass, running what falls due in order. */
    async pass(ms: number) {
      const end = clock + ms;
      for (;;) {
        const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        timers = timers.filter((timer) => timer !== next);
        clock = Math.max(clock, next.at);
        next.callback();
        await settle();
      }
      clock = end;
    },
    /** The computer sleeps: time goes by and nothing runs until it wakes. */
    async sleep(ms: number) {
      clock += ms;
      await world.pass(0);
    },
    /** Keeps the next requests waiting until the returned function is called. */
    stall() {
      let release = () => {};
      hold = new Promise<void>((resolve) => (release = resolve));
      return async () => {
        hold = null;
        release();
        await settle();
      };
    },
  };
  const request = async (call: string, shown: string | null) => {
    world.calls.push(call);
    const outcome = world.outcome;
    if (hold) await hold;
    if (outcome !== "refused") world.shown = shown;
    if (outcome !== "ok") throw new Error(outcome);
  };
  const newSharer = () =>
    new ActivitySharer({
      listApps: async () => {
        world.looks += 1;
        if (world.listFails) throw new Error("no list");
        return world.open;
      },
      setActivity: (activity, repeat) => request(`${repeat ? "again" : "show"} ${activity.name}`, activity.name),
      clearActivity: () => request("clear", null),
      schedule: (callback, ms) => {
        const timer = { callback, ms, at: clock + ms };
        timers.push(timer);
        return () => void (timers = timers.filter((other) => other !== timer));
      },
      now: () => clock,
    });
  return { world, newSharer, sharer: newSharer() };
}

async function showingChess() {
  const made = setup();
  made.world.open = [chess];
  made.sharer.update(true, on);
  await settle();
  expect(made.world.shown).toBe("Chess");
  return made;
}

describe("consent", () => {
  test("nothing is looked at unless it is on, with apps added", async () => {
    for (const [active, settings] of [[true, off], [false, on], [true, { enabled: true, apps: [] }]] as const) {
      const { world, sharer } = setup();
      world.open = [chess];
      sharer.update(active, settings);
      await settle();
      await world.pass(10 * 60_000);
      expect(world.looks).toBe(0);
      expect(world.calls.filter((call) => call !== "clear")).toEqual([]);
    }
  });

  test("someone who never added an app sends nothing at all", async () => {
    const { world, sharer } = setup();
    sharer.update(true, never);
    await settle();
    await world.pass(10 * 60_000);
    expect(world.calls).toEqual([]);
  });

  test("an app that was not added is never sent", async () => {
    const { world, sharer } = setup();
    world.open = [{ id: "org.diary", name: "Diary" }];
    sharer.update(true, on);
    await settle();
    await world.pass(60_000);
    expect(world.calls).toEqual(["clear"]);
  });

  test("a look still under way when it is turned off sends nothing about it", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    sharer.update(true, on);
    sharer.update(true, off);
    await settle();
    expect(world.calls).toEqual(["clear"]);
    expect(world.timers()).toEqual([]);
  });
});

describe("what is sent", () => {
  test("looks every 15 seconds, sends changes at once, and repeats each minute", async () => {
    const { world, sharer } = setup();
    world.open = [blender];
    sharer.update(true, on);
    await settle();
    expect(world.timers()).toEqual([ACTIVITY_POLL_MS]);
    await world.pass(ACTIVITY_REPEAT_MS - 1);
    expect(world.calls).toEqual(["show Blender"]);
    await world.pass(1);
    expect(world.calls).toEqual(["show Blender", "again Blender"]);
    // Higher in the person's list, so it is the one shown.
    world.open = [blender, chess];
    await world.pass(ACTIVITY_POLL_MS);
    world.open = [];
    await world.pass(ACTIVITY_POLL_MS);
    expect(world.calls).toEqual(["show Blender", "again Blender", "show Chess", "clear"]);
    // Nothing to repeat once nothing is shown.
    await world.pass(10 * 60_000);
    expect(world.calls).toHaveLength(4);
  });

  test("a new name is sent at once, without a second round of looks", async () => {
    const { world, sharer } = await showingChess();
    sharer.update(true, { enabled: true, apps: [{ ...chess, name: "Chess with Ava" }] });
    await settle();
    expect(world.calls).toEqual(["show Chess", "show Chess with Ava"]);
    expect(world.timers()).toEqual([ACTIVITY_POLL_MS]);
  });

  test("a list that cannot be read changes nothing, and is tried again", async () => {
    const { world } = await showingChess();
    world.listFails = true;
    await world.pass(ACTIVITY_POLL_MS);
    expect(world.shown).toBe("Chess");
    world.listFails = false;
    world.open = [];
    await world.pass(ACTIVITY_POLL_MS);
    expect(world.shown).toBe(null);
  });
});

describe("turning it off takes it down", () => {
  test("also by going Invisible, and it stops looking", async () => {
    for (const [active, settings] of [[true, off], [false, on]] as const) {
      const { world, sharer } = await showingChess();
      sharer.update(active, settings);
      await settle();
      await world.pass(10 * 60_000);
      expect(world).toMatchObject({ shown: null, looks: 1, calls: ["show Chess", "clear"] });
      expect(world.timers()).toEqual([]);
    }
  });

  test("when the server cannot be reached, as soon as it can", async () => {
    const { world, sharer } = await showingChess();
    world.outcome = "refused";
    sharer.update(true, off);
    await settle();
    await world.pass(10 * 60_000);
    expect(world.shown).toBe("Chess");
    // It waits longer each time, up to a limit.
    expect(world.timers()).toEqual([ACTIVITY_RETRY_MAX_MS]);
    world.outcome = "ok";
    await world.pass(ACTIVITY_RETRY_MAX_MS);
    expect(world.shown).toBe(null);
    expect(world.timers()).toEqual([]);
    expect(world.looks).toBe(1);
  });

  test("while showing it is still on its way", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    const release = world.stall();
    sharer.update(true, on);
    await settle();
    sharer.update(true, off);
    await settle();
    // Not sent beside the first: it would arrive before it and be undone.
    expect(world.calls).toEqual(["show Chess"]);
    await release();
    expect(world).toMatchObject({ shown: null, calls: ["show Chess", "clear"] });
  });

  test("when showing it got through but the answer was lost", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    world.outcome = "lost";
    sharer.update(true, on);
    await settle();
    expect(world.shown).toBe("Chess");
    world.outcome = "ok";
    sharer.update(true, off);
    await settle();
    expect(world.shown).toBe(null);
  });

  test("when it was left by a run of the app that crashed", async () => {
    for (const settings of [on, off]) {
      const { world, newSharer, sharer } = await showingChess();
      sharer.dispose();
      world.open = [];
      const next = newSharer();
      next.update(true, settings);
      await settle();
      expect(world.shown).toBe(null);
    }
  });
});

describe("coming back", () => {
  test("after the server dropped it while the computer slept", async () => {
    const { world } = await showingChess();
    world.shown = null;
    await world.sleep(60 * 60_000);
    expect(world).toMatchObject({ shown: "Chess", calls: ["show Chess", "again Chess"] });
  });

  test("within a minute, whatever made the server drop it", async () => {
    const { world } = await showingChess();
    await world.pass(5_000);
    world.shown = null;
    await world.pass(ACTIVITY_REPEAT_MS);
    expect(world.shown).toBe("Chess");
  });

  test("after the connection was gone, still as a repeat", async () => {
    const { world } = await showingChess();
    world.outcome = "refused";
    await world.pass(5 * 60_000);
    world.shown = null;
    world.outcome = "ok";
    await world.pass(ACTIVITY_POLL_MS);
    expect(world.shown).toBe("Chess");
    expect(world.calls.slice(1).every((call) => call === "again Chess")).toBe(true);
  });

  test("closing and opening the app again is a change, not a repeat", async () => {
    const { world } = await showingChess();
    world.open = [];
    await world.pass(ACTIVITY_POLL_MS);
    world.open = [chess];
    await world.pass(ACTIVITY_POLL_MS);
    expect(world.calls).toEqual(["show Chess", "clear", "show Chess"]);
  });
});

test("an account no longer in use is left alone", async () => {
  const { world, sharer } = await showingChess();
  world.outcome = "refused";
  sharer.update(true, off);
  await settle();
  sharer.dispose();
  const before = world.calls.length;
  await world.pass(10 * 60_000);
  expect(world.calls).toHaveLength(before);
  expect(world.timers()).toEqual([]);
});
