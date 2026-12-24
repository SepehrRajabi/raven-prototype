import type { NestOutsideSettings, OutsideStateReport } from "@/lib/api";

export type OwnCallState = Required<OutsideStateReport>;

/** The server takes one speaking change a second and drops the rest; stay clear of that. */
export const SPEAKING_REPORT_GAP_MS = 1100;

const FIELDS = ["speaking", "muted", "camera", "screen"] as const;

/**
 * Reports your own state in the call to the server, and only the parts the room shows to
 * people outside. A part that is not shown is never sent, so there is nothing to hide later.
 */
export function createOutsideReporter(send: (report: OutsideStateReport) => Promise<unknown>, now: () => number = Date.now) {
  let sent: OutsideStateReport = {};
  let state: OwnCallState | null = null;
  let shown: NestOutsideSettings | null = null;
  let spokeAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (!state || !shown) return;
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
          timer ??= setTimeout(() => { timer = null; flush(); }, wait);
          continue;
        }
        spokeAt = now();
      }
      report[field] = state[field];
    }
    if (!Object.keys(report).length) return;
    sent = { ...sent, ...report };
    void send(report).catch(() => {
      // Not taken: forget it, so the next change says it again.
      for (const field of FIELDS) if (field in report && sent[field] === report[field]) delete sent[field];
    });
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
    },
  };
}
