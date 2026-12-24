import { describe, expect, test } from "bun:test";
import {
  NestEntryCancelled,
  NestEntryFailure,
  runNestEntry,
  type NestEntryDeps,
  type NestEntryPending,
  type NestEntryRun,
} from "./nestEntry";

function harness(overrides: Partial<NestEntryDeps> = {}) {
  const calls: string[] = [];
  const pending: NestEntryPending[] = [];
  const run: NestEntryRun = { cancelled: false, wake: null };
  let now = 0;
  const deps: NestEntryDeps = {
    joinNest: async () => {
      calls.push("membership");
      return "joined";
    },
    connect: async () => { calls.push("connect"); },
    announce: async () => {
      calls.push("announce");
      return { notified: 1, delaySeconds: 3 };
    },
    withdraw: async () => { calls.push("withdraw"); },
    open: async () => { calls.push("open"); },
    now: () => now,
    sleep: async (ms) => { now += ms; },
    ...overrides,
  };
  const start = (legacy = false) => runNestEntry(deps, "nest", run, (next) => {
    if (next) pending.push(next);
  }, legacy);
  return { calls, pending, run, deps, start, elapsed: () => now };
}

describe("held Nest entry", () => {
  test("connects before announcing and waits the full delay before opening", async () => {
    const entry = harness();
    expect(await entry.start()).toBe("joined");
    expect(entry.calls).toEqual(["membership", "connect", "announce", "open"]);
    expect(entry.elapsed()).toBe(3000);
    expect(entry.pending.at(-1)?.phase).toBe("opening");
    expect(entry.pending[0]).toEqual({ nestId: "nest", phase: "connecting", secondsLeft: 0 });
    expect([...new Set(entry.pending.filter((state) => state.phase === "counting").map((state) => state.secondsLeft))])
      .toEqual([3, 2, 1]);
  });

  test("does not announce while the media connection is still in flight", async () => {
    let completeConnection!: () => void;
    const connected = new Promise<void>((resolve) => { completeConnection = resolve; });
    const entry = harness({ connect: () => connected });
    const joining = entry.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(entry.calls).toEqual(["membership"]);
    completeConnection();
    await joining;
    expect(entry.calls).toEqual(["membership", "announce", "open"]);
  });

  test("a membership failure stops before connecting or sending a notice", async () => {
    const entry = harness({ joinNest: async () => { throw new Error("admission refused"); } });
    expect(await entry.start().catch((err: unknown) => err))
      .toMatchObject({ stage: "membership", peopleTold: false });
    expect(entry.calls).toEqual([]);
  });

  test("an empty room opens without a countdown", async () => {
    const entry = harness({ announce: async () => ({ notified: 0, delaySeconds: 3 }) });
    expect(await entry.start()).toBe("joined");
    expect(entry.calls).toEqual(["membership", "connect", "open"]);
    expect(entry.elapsed()).toBe(0);
    expect(entry.pending.map((state) => state.phase)).toEqual(["connecting", "opening"]);
  });

  test("waits for admission before making a media connection or notice", async () => {
    const entry = harness({ joinNest: async () => "waiting" });
    expect(await entry.start()).toBe("waiting");
    expect(entry.calls).toEqual([]);
    expect(entry.pending).toEqual([]);
  });

  test("cancelling while connecting discards the hold without announcing", async () => {
    const entry = harness({ connect: async () => { throw new NestEntryCancelled(); } });
    expect(await entry.start()).toBe("cancelled");
    expect(entry.calls).toEqual(["membership", "withdraw"]);
  });

  test("cancelling during the countdown withdraws the notice and skips opening", async () => {
    const entry = harness({
      sleep: (_ms, onWake) => new Promise<void>((resolve) => {
        onWake(resolve);
        entry.run.cancelled = true;
        entry.run.wake?.();
      }),
    });
    expect(await entry.start()).toBe("cancelled");
    expect(entry.calls).toEqual(["membership", "connect", "announce", "withdraw"]);
  });

  test("a connection failure tells nobody and clears the hold", async () => {
    const entry = harness({ connect: async () => { throw new Error("offline"); } });
    const failure = await entry.start().catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(NestEntryFailure);
    expect(failure).toMatchObject({ stage: "connect", peopleTold: false, nestId: "nest" });
    expect(entry.calls).toEqual(["membership", "withdraw"]);
  });

  test("a lost notice response withdraws any notice that may have gone out", async () => {
    const entry = harness({ announce: async () => { throw new Error("response lost"); } });
    expect(await entry.start().catch((err: unknown) => err))
      .toMatchObject({ stage: "announce", peopleTold: "unknown" });
    expect(entry.calls).toEqual(["membership", "connect", "withdraw"]);
  });

  test("a refused open withdraws the notice and keeps the server's reason", async () => {
    const refused = new Error("door closed");
    const entry = harness({ open: async () => { throw refused; } });
    expect(await entry.start().catch((err: unknown) => err))
      .toMatchObject({ stage: "open", peopleTold: true, cause: refused });
    expect(entry.calls).toEqual(["membership", "connect", "announce", "withdraw"]);
  });

  test("legacy servers get the notice and delay before the native connection", async () => {
    const entry = harness();
    expect(await entry.start(true)).toBe("joined");
    expect(entry.calls).toEqual(["announce", "membership", "connect", "open"]);
    expect(entry.elapsed()).toBe(3000);
  });
});
