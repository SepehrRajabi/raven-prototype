import { describe, expect, test } from "bun:test";
import { ActivitySharer } from "./activitySharing";
import { ACTIVITY_POLL_MS, type ActivityApp, type RunningApp } from "./status";

const chess: ActivityApp = { id: "org.chess", name: "Chess", kind: "playing" };
const blender: ActivityApp = { id: "org.blender", name: "Blender", kind: "using" };
const on = { enabled: true, apps: [chess, blender] };
const off = { enabled: false, apps: [chess, blender] };

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A sharer with a pretend computer, server and clock. `next()` lets 15 seconds pass. */
function setup() {
  const world = {
    open: [] as RunningApp[],
    listFails: false,
    serverFails: false,
    looks: 0,
    calls: [] as string[],
    waiting: [] as { callback: () => void; ms: number }[],
    async next() {
      const due = world.waiting.splice(0);
      for (const item of due) item.callback();
      await settle();
    },
  };
  const answer = async (call: string) => {
    world.calls.push(call);
    if (world.serverFails) throw new Error("offline");
  };
  const sharer = new ActivitySharer({
    listApps: async () => {
      world.looks += 1;
      if (world.listFails) throw new Error("no list");
      return world.open;
    },
    setActivity: (activity) => answer(`${activity.kind} ${activity.name}`),
    clearActivity: () => answer("clear"),
    schedule: (callback, ms) => {
      const item = { callback, ms };
      world.waiting.push(item);
      return () => void (world.waiting = world.waiting.filter((other) => other !== item));
    },
  });
  return { world, sharer };
}

describe("ActivitySharer", () => {
  test("looks at nothing and sends nothing unless it is on, with apps added", async () => {
    for (const [active, settings] of [[true, off], [false, on], [true, { enabled: true, apps: [] }]] as const) {
      const { world, sharer } = setup();
      world.open = [chess];
      sharer.update(active, settings);
      await settle();
      await world.next();
      expect(world).toMatchObject({ looks: 0, calls: [], waiting: [] });
    }
  });

  test("never sends an app that was not added", async () => {
    const { world, sharer } = setup();
    world.open = [{ id: "org.diary", name: "Diary" }];
    sharer.update(true, on);
    await settle();
    expect(world.looks).toBe(1);
    expect(world.calls).toEqual([]);
  });

  test("looks every 15 seconds and sends only changes", async () => {
    const { world, sharer } = setup();
    world.open = [blender];
    sharer.update(true, on);
    await settle();
    expect(world.waiting.map((item) => item.ms)).toEqual([ACTIVITY_POLL_MS]);
    await world.next();
    await world.next();
    expect(world.looks).toBe(3);
    expect(world.calls).toEqual(["using Blender"]);
    // Higher in the person's list, so it is the one shown.
    world.open = [blender, chess];
    await world.next();
    world.open = [];
    await world.next();
    await world.next();
    expect(world.calls).toEqual(["using Blender", "playing Chess", "clear"]);
  });

  test("turning it off, or going Invisible, clears it and stops looking", async () => {
    for (const [active, settings] of [[true, off], [false, on]] as const) {
      const { world, sharer } = setup();
      world.open = [chess];
      sharer.update(true, on);
      await settle();
      sharer.update(active, settings);
      await settle();
      await world.next();
      expect(world.calls).toEqual(["playing Chess", "clear"]);
      expect(world).toMatchObject({ looks: 1, waiting: [] });
    }
  });

  test("a look still under way when it is turned off sends nothing", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    sharer.update(true, on);
    sharer.update(true, off);
    await settle();
    expect(world.calls).toEqual([]);
    expect(world.waiting).toEqual([]);
  });

  test("a new name is sent at once, without a second round of looks", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    sharer.update(true, on);
    await settle();
    sharer.update(true, { enabled: true, apps: [{ ...chess, name: "Chess with Ava" }] });
    await settle();
    expect(world.calls).toEqual(["playing Chess", "playing Chess with Ava"]);
    expect(world.waiting).toHaveLength(1);
  });

  test("a change the server missed is sent on the next look", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    world.serverFails = true;
    sharer.update(true, on);
    await settle();
    world.serverFails = false;
    await world.next();
    await world.next();
    expect(world.calls).toEqual(["playing Chess", "playing Chess"]);
  });

  test("a list that cannot be read changes nothing, and is tried again", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    sharer.update(true, on);
    await settle();
    world.listFails = true;
    await world.next();
    expect(world.calls).toEqual(["playing Chess"]);
    world.listFails = false;
    world.open = [];
    await world.next();
    expect(world.calls).toEqual(["playing Chess", "clear"]);
  });

  test("stopping leaves what is shown, for the next start to change", async () => {
    const { world, sharer } = setup();
    world.open = [chess];
    sharer.update(true, on);
    await settle();
    sharer.stop();
    await world.next();
    expect(world).toMatchObject({ looks: 1, calls: ["playing Chess"], waiting: [] });
    sharer.update(true, off);
    await settle();
    expect(world.calls).toEqual(["playing Chess", "clear"]);
  });
});
