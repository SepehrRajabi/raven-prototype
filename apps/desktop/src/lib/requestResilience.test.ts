import { describe, expect, test } from "bun:test";
import { isTransientFailure, RequestTimeoutError, retryTransient, timeoutSignal } from "./requestResilience";

const now = async () => undefined;

describe("retryTransient", () => {
  test("asks again after a dropped connection", async () => {
    let calls = 0;
    const result = await retryTransient(async () => {
      calls += 1;
      if (calls < 3) throw new TypeError("Failed to fetch");
      return "in";
    }, { sleep: now });
    expect([result, calls]).toEqual(["in", 3]);
  });

  test("takes the server's no for an answer", async () => {
    let calls = 0;
    const refused = Object.assign(new Error("Knock first"), { status: 403 });
    await expect(retryTransient(async () => { calls += 1; throw refused; }, { sleep: now })).rejects.toBe(refused);
    expect(calls).toBe(1);
  });

  test("gives up after its last pause, and at once when cancelled", async () => {
    let calls = 0;
    const fail = async () => { calls += 1; throw new RequestTimeoutError(); };
    await expect(retryTransient(fail, { sleep: now, delays: [1, 1] })).rejects.toBeInstanceOf(RequestTimeoutError);
    expect(calls).toBe(3);
    calls = 0;
    await expect(retryTransient(fail, { sleep: now, cancelled: () => true })).rejects.toBeInstanceOf(RequestTimeoutError);
    expect(calls).toBe(1);
  });

  test("a gateway that is down is transient, an ended session is not", () => {
    expect(isTransientFailure({ status: 503 })).toBe(true);
    expect(isTransientFailure({ status: 401 })).toBe(false);
    expect(isTransientFailure(new DOMException("stopped", "AbortError"))).toBe(false);
  });
});

describe("timeoutSignal", () => {
  test("ends on its own and says why", async () => {
    const limit = timeoutSignal(5);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect([limit.signal.aborted, limit.timedOut()]).toEqual([true, true]);
  });

  test("follows the caller's signal", () => {
    const caller = new AbortController();
    const limit = timeoutSignal(1000, caller.signal);
    caller.abort();
    expect([limit.signal.aborted, limit.timedOut()]).toEqual([true, false]);
    limit.done();
  });
});
