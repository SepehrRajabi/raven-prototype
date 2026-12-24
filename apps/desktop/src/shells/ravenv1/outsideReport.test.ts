import { describe, expect, test } from "bun:test";
import type { NestOutsideSettings, OutsideStateReport } from "@/lib/api";
import { createOutsideReporter, type OwnCallState } from "./outsideReport";

const settings = (on: Partial<NestOutsideSettings>): NestOutsideSettings => ({ names: true, speaking: false, muted: false, camera: false, screen: false, ...on });
const quiet: OwnCallState = { speaking: false, muted: false, camera: false, screen: false };

function rig(fail = false) {
  const sent: OutsideStateReport[] = [];
  const clock = { now: 0 };
  const reporter = createOutsideReporter(async (report) => { sent.push(report); if (fail) throw new Error("offline"); }, () => clock.now);
  return { sent, clock, reporter };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("outside reporter", () => {
  test("sends nothing while the room shows nothing about people's state", () => {
    const { sent, reporter } = rig();
    reporter.update({ speaking: true, muted: true, camera: true, screen: true }, settings({}));
    expect(sent).toEqual([]);
  });

  test("sends only what is shown, and only when it changes", async () => {
    const { sent, reporter } = rig();
    reporter.update({ ...quiet, muted: true, camera: true }, settings({ muted: true }));
    await settle();
    reporter.update({ ...quiet, muted: true, camera: false }, settings({ muted: true }));
    reporter.update({ ...quiet, muted: false }, settings({ muted: true }));
    expect(sent).toEqual([{ muted: true }, { muted: false }]);
  });

  test("speaking waits out the gap, and the last word is not lost", async () => {
    const { sent, clock, reporter } = rig();
    const on = settings({ speaking: true });
    reporter.update({ ...quiet, speaking: true }, on);
    await settle();
    clock.now = 1095;
    reporter.update({ ...quiet, speaking: false }, on);
    expect(sent).toEqual([{ speaking: true }]);
    clock.now = 1200;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(sent).toEqual([{ speaking: true }, { speaking: false }]);
    reporter.stop();
  });

  test("a report that did not arrive is said again with the next change", async () => {
    const { sent, reporter } = rig(true);
    reporter.update({ ...quiet, muted: true }, settings({ muted: true }));
    await settle();
    reporter.update({ ...quiet, muted: true, camera: true }, settings({ muted: true, camera: true }));
    expect(sent[1]).toEqual({ muted: true, camera: true });
    reporter.stop();
  });

  test("the gap runs from the server's answer, so a slow start cannot swallow the stop", async () => {
    const sent: OutsideStateReport[] = [];
    const clock = { now: 0 };
    let answer = () => {};
    const reporter = createOutsideReporter((report) => { sent.push(report); return new Promise<void>((resolve) => { answer = resolve; }); }, () => clock.now);
    const on = settings({ speaking: true });
    reporter.update({ ...quiet, speaking: true }, on);
    clock.now = 3000;
    reporter.update({ ...quiet, speaking: false }, on);
    expect(sent).toEqual([{ speaking: true }]);
    answer();
    await settle();
    // Answered at 3000: the stop still waits its full gap from there.
    expect(sent).toEqual([{ speaking: true }]);
    clock.now = 4100;
    reporter.update({ ...quiet, speaking: false }, on);
    expect(sent).toEqual([{ speaking: true }, { speaking: false }]);
    reporter.stop();
  });
});
