import { ACTIVITY_POLL_MS, pickActivity, sameActivity, type ActivityApp, type ActivitySettings, type RunningApp } from "./status";

export interface ActivitySharerDeps {
  /** The apps open on this computer. Called only while sharing. */
  listApps: () => Promise<RunningApp[]>;
  setActivity: (activity: ActivityApp) => Promise<unknown>;
  clearActivity: () => Promise<unknown>;
  /** Runs `callback` after `ms` and returns how to cancel it. */
  schedule: (callback: () => void, ms: number) => () => void;
}

/**
 * Decides when to look at the open apps and what to tell the server, for one account.
 *
 * `update` is called whenever the choice changes. With sharing off, or no apps added, it
 * looks at nothing and clears what it had sent. Only a change is sent.
 */
export class ActivitySharer {
  // What the server was last told, so only a change is sent.
  private sent: ActivityApp | null = null;
  // Goes up with every update and stop, so a look started before it is dropped.
  private run = 0;
  private cancelNext: (() => void) | null = null;

  constructor(private readonly deps: ActivitySharerDeps) {}

  update(active: boolean, settings: ActivitySettings) {
    this.stop();
    if (!active || !settings.enabled || settings.apps.length === 0) {
      void this.send(null);
      return;
    }
    void this.look(this.run, settings.apps);
  }

  /** Stops looking and leaves what was sent as it is. */
  stop() {
    this.run += 1;
    this.cancelNext?.();
    this.cancelNext = null;
  }

  private async look(run: number, apps: ActivityApp[]) {
    try {
      const running = await this.deps.listApps();
      if (run === this.run) await this.send(pickActivity(apps, running));
    } catch {
      // The list could not be read this time; what is shown stays until the next look.
    }
    if (run === this.run) this.cancelNext = this.deps.schedule(() => void this.look(run, apps), ACTIVITY_POLL_MS);
  }

  private async send(next: ActivityApp | null) {
    const previous = this.sent;
    if (sameActivity(previous, next)) return;
    this.sent = next;
    try {
      if (next) await this.deps.setActivity(next);
      else await this.deps.clearActivity();
    } catch {
      // Tried again on the next look, or when sharing changes.
      this.sent = previous;
    }
  }
}
