import type { NestOutsideSettings, OutsideStateReport } from "@/lib/api";

export type OwnCallState = Required<OutsideStateReport>;

/** The server takes one speaking change a second and drops the rest; stay clear of that. */
export const SPEAKING_REPORT_GAP_MS = 1100;
/** After a report that did not arrive. */
export const REPORT_RETRY_MS = 5000;

const FIELDS = ["speaking", "muted", "camera", "screen"] as const;

/**
 * Reports your own state in the call to the server, and only the parts the room shows to
 * people outside. A part that is not shown is never sent, so there is nothing to hide later.
 *
 * One report is on its way at a time, and the gap between speaking changes runs from the
 * server's answer to the last one. Counted from when it was sent, a slow "started" could land
 * just before a quick "stopped", which the server would drop: you would look like you never
 * stopped speaking.
 */
export function createOutsideReporter(send: (report: OutsideStateReport) => Promise<unknown>, now: () => number = Date.now) {
  let sent: OutsideStateReport = {};
  let state: OwnCallState | null = null;
  let shown: NestOutsideSettings | null = null;
  let spokeAt = -Infinity;
  let busy = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const later = (wait: number) => {
    timer ??= setTimeout(() => { timer = null; flush(); }, wait);
  };

  const flush = () => {
    if (busy || !state || !shown) return;
    const report: OutsideStateReport = {};
    for (const field of FIELDS) {
      if (!shown[field]) {
        // Asked for again later, it starts from nothing.
        delete sent[field];
        continue;
      }
      if (sent[field] === state[field]) continue;
      if (field === "speaking") {
        const wait = spokeAt + SPEAKING_REPORT_GAP_MS - now();
        if (wait > 0) {
          later(wait);
          continue;
        }
      }
      report[field] = state[field];
    }
    if (!Object.keys(report).length) return;
    sent = { ...sent, ...report };
    busy = true;
    void send(report).then(
      () => {
        if ("speaking" in report) spokeAt = now();
        busy = false;
        flush();
      },
      () => {
        // Not taken, or no telling: forget it and say how things stand then.
        for (const field of FIELDS) if (field in report) delete sent[field];
        busy = false;
        later(REPORT_RETRY_MS);
      },
    );
  };

  return {
    update(next: OwnCallState, settings: NestOutsideSettings) {
      state = next;
      shown = settings;
      flush();
    },
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      state = null;
      shown = null;
    },
  };
}
