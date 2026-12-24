export type NestEntryResult = "joined" | "waiting" | "cancelled";

export type NestEntryPending =
  | { nestId: string; phase: "connecting"; secondsLeft: 0; legacy?: true }
  /** `total` is the whole count in seconds, for a fill that runs across it once. */
  | { nestId: string; phase: "counting"; secondsLeft: number; total: number; legacy?: true }
  /** The count is over and the server is opening the call both ways. */
  | { nestId: string; phase: "opening"; secondsLeft: 0 };
// `legacy` marks a server that tells people first and lets you connect afterwards.

export interface NestEntryNotice {
  notified: number;
  delaySeconds: number;
}

export interface NestEntryDeps {
  joinNest: (nestId: string) => Promise<"joined" | "waiting">;
  connect: (nestId: string) => Promise<void>;
  announce: (nestId: string) => Promise<NestEntryNotice>;
  withdraw: (nestId: string) => Promise<unknown>;
  open: (nestId: string) => Promise<void>;
  now: () => number;
  /** Resolve after ms, or earlier when the function handed to onWake is called. */
  sleep: (ms: number, onWake: (wake: () => void) => void) => Promise<void>;
}

export interface NestEntryRun {
  cancelled: boolean;
  wake: (() => void) | null;
}

const COUNTDOWN_TICK_MS = 200;

export class NestEntryCancelled extends Error {
  constructor() {
    super("Entry cancelled");
    this.name = "NestEntryCancelled";
  }
}

export type NestEntryFailureStage = "capabilities" | "membership" | "connect" | "announce" | "open";

export class NestEntryFailure extends Error {
  constructor(
    readonly nestId: string,
    readonly stage: NestEntryFailureStage,
    readonly peopleTold: boolean | "unknown",
    readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : "Call entry failed");
    this.name = "NestEntryFailure";
  }
}

export async function runNestEntry(
  deps: NestEntryDeps,
  nestId: string,
  run: NestEntryRun,
  onPending: (pending: NestEntryPending | null) => void,
  legacy = false,
): Promise<NestEntryResult> {
  const mark = legacy ? { legacy: true as const } : {};
  let stage: NestEntryFailureStage = "membership";
  let peopleTold: NestEntryFailure["peopleTold"] = false;
  let holdStarted = false;
  let announcedAt = 0;
  let joined = false;
  const checkpoint = () => {
    if (run.cancelled) throw new NestEntryCancelled();
  };
  const announce = async () => {
    // A lost response can follow a delivered notice. Withdraw on that path too.
    peopleTold = "unknown";
    const notice = await deps.announce(nestId);
    announcedAt = deps.now();
    peopleTold = notice.notified > 0;
    return notice;
  };
  const legacyNotice = legacy ? announce().catch(() => null) : null;

  try {
    const membership = await deps.joinNest(nestId);
    let notice = await legacyNotice;
    checkpoint();
    if (membership === "waiting") return "waiting";

    if (!legacy) {
      stage = "connect";
      onPending({ nestId, phase: "connecting", secondsLeft: 0 });
      holdStarted = true;
      await deps.connect(nestId);
      checkpoint();
      stage = "announce";
      notice = await announce();
      checkpoint();
    }

    if (notice && notice.notified > 0) {
      const enterAt = announcedAt + notice.delaySeconds * 1000;
      for (let remaining = enterAt - deps.now(); remaining > 0; remaining = enterAt - deps.now()) {
        onPending({ nestId, phase: "counting", secondsLeft: Math.ceil(remaining / 1000), total: notice.delaySeconds, ...mark });
        await deps.sleep(Math.min(remaining, COUNTDOWN_TICK_MS), (wake) => { run.wake = wake; });
        checkpoint();
      }
      run.wake = null;
    }

    if (legacy) {
      stage = "connect";
      onPending({ nestId, phase: "connecting", secondsLeft: 0, ...mark });
      await deps.connect(nestId);
      checkpoint();
    }

    stage = "open";
    onPending({ nestId, phase: "opening", secondsLeft: 0 });
    await deps.open(nestId);
    joined = true;
    return "joined";
  } catch (error) {
    if (run.cancelled || error instanceof NestEntryCancelled) return "cancelled";
    throw new NestEntryFailure(nestId, stage, peopleTold, error);
  } finally {
    run.wake = null;
    onPending(null);
    if (!joined) {
      // A legacy notice can finish even when membership fails first.
      await legacyNotice;
      if (holdStarted || peopleTold !== false) await deps.withdraw(nestId).catch(() => undefined);
    }
  }
}
