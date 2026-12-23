import { ACTIVITY_POLL_MS, pickActivity, sameActivity, type ActivityApp, type ActivitySettings, type RunningApp } from "./status";

/**
 * How often an activity that stays the same is sent again. The server drops one it has
 * not heard of for 150 seconds (`activityTTL`), so a computer that sleeps or crashes
 * leaves nothing behind.
 */
export const ACTIVITY_REPEAT_MS = 60_000;
/** The longest wait between two tries to reach the server. */
export const ACTIVITY_RETRY_MAX_MS = 60_000;
const RETRY_FIRST_MS = 2_000;

export interface ActivitySharerDeps {
  /** The apps open on this computer. Called only while sharing. */
  listApps: () => Promise<RunningApp[]>;
  /** `repeat` says nothing changed here: it must not replace what another device shows. */
  setActivity: (activity: ActivityApp, repeat: boolean) => Promise<unknown>;
  /** Takes down what this device shows, if anything. */
  clearActivity: () => Promise<unknown>;
  /** Runs `callback` after `ms` and returns how to cancel it. */
  schedule: (callback: () => void, ms: number) => () => void;
  now: () => number;
}

/**
 * Decides when to look at the open apps and what to tell the server, for one account.
 *
 * `update` is called whenever the choice changes. With sharing off, or no apps added, it
 * looks at nothing and takes down what this device had shown, trying until the server
 * has answered. Requests go one at a time, so a slow one cannot undo a later one.
 */
export class ActivitySharer {
  /** What this device should be showing. */
  private wanted: ActivityApp | null = null;
  /**
   * What the server last confirmed. Undefined while that is not known: at the start,
   * since an earlier run may have left something, and after a request without an answer,
   * which may have arrived all the same.
   */
  private confirmed: ActivityApp | null | undefined = undefined;
  /** The last activity that got through as a change. Sent again, it is a repeat. */
  private announced: ActivityApp | null = null;
  private sentAt = 0;
  private sending = false;
  private failures = 0;
  private disposed = false;
  // Goes up with every update, so a look started before it is dropped.
  private run = 0;
  private cancelLook: (() => void) | null = null;
  private cancelRetry: (() => void) | null = null;

  constructor(private readonly deps: ActivitySharerDeps) {}

  update(active: boolean, settings: ActivitySettings) {
    this.stopLooking();
    if (active && settings.enabled && settings.apps.length > 0) {
      void this.look(this.run, settings.apps);
      return;
    }
    // Someone who never added an app has nothing to take down.
    if (settings.apps.length === 0 && this.sentAt === 0) return;
    this.want(null);
  }

  /** Ends everything, for an account that is no longer the one in use. */
  dispose() {
    this.disposed = true;
    this.stopLooking();
    this.cancelRetry?.();
    this.cancelRetry = null;
  }

  private stopLooking() {
    this.run += 1;
    this.cancelLook?.();
    this.cancelLook = null;
  }

  private async look(run: number, apps: ActivityApp[]) {
    try {
      const running = await this.deps.listApps();
      if (run === this.run) this.want(pickActivity(apps, running));
    } catch {
      // The list could not be read this time. What is shown lapses if that goes on.
    }
    if (run === this.run) this.cancelLook = this.deps.schedule(() => void this.look(run, apps), ACTIVITY_POLL_MS);
  }

  private want(next: ActivityApp | null) {
    this.wanted = next;
    void this.send();
  }

  private due() {
    if (this.confirmed === undefined || !sameActivity(this.confirmed, this.wanted)) return true;
    // The clock may have been set back, so any jump counts.
    return this.wanted !== null && Math.abs(this.deps.now() - this.sentAt) >= ACTIVITY_REPEAT_MS;
  }

  private async send() {
    if (this.sending) return;
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.sending = true;
    try {
      while (!this.disposed && this.due()) {
        const next = this.wanted;
        const repeat = next !== null && sameActivity(this.announced, next);
        this.confirmed = undefined;
        this.sentAt = this.deps.now();
        if (next) {
          await this.deps.setActivity(next, repeat);
        } else {
          this.announced = null;
          await this.deps.clearActivity();
        }
        this.confirmed = next;
        this.announced = next;
        this.failures = 0;
      }
    } catch {
      const wait = Math.min(RETRY_FIRST_MS * 2 ** this.failures, ACTIVITY_RETRY_MAX_MS);
      this.failures += 1;
      if (!this.disposed) this.cancelRetry = this.deps.schedule(() => void this.send(), wait);
    } finally {
      this.sending = false;
    }
  }
}
