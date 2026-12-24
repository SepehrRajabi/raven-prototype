import { describe, expect, test } from "bun:test";
import { publishState, type PublishStateInput } from "./mixerPublish";

const sending: PublishStateInput = { chosen: true, connection: "connected", muted: false, revoked: false, inputFailed: false };

describe("publishState", () => {
  test("is live only while the source is being sent", () => {
    expect(publishState(sending)).toMatchObject({ label: "Live", live: true });
    for (const change of [{ chosen: false }, { connection: "disconnected" }, { connection: "reconnecting" }, { connection: "error" }, { muted: true }, { revoked: true }, { inputFailed: true }] as const) {
      expect(publishState({ ...sending, ...change }).live).toBe(false);
    }
  });

  test("outside a call a chosen source is ready, not live", () => {
    expect(publishState({ ...sending, connection: "disconnected" }).label).toBe("Ready");
  });
});
