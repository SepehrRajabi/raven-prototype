import { describe, expect, test } from "bun:test";
import { chooseFocus } from "./closeUpFocus";

const base = { current: "a", changedAt: 0, kept: null, people: ["me", "a", "b", "c"], self: "me", now: 10_000 };
const since = (entries: Record<string, number>) => new Map(Object.entries(entries));

describe("who is large in Close-up", () => {
  test("starts with someone else, a speaker if there is one, and with you when you are alone", () => {
    expect(chooseFocus({ ...base, current: null, speakingSince: since({}) }).key).toBe("a");
    expect(chooseFocus({ ...base, current: null, speakingSince: since({ c: 9_990 }) }).key).toBe("c");
    expect(chooseFocus({ ...base, current: null, people: ["me"], speakingSince: since({}) }).key).toBe("me");
    expect(chooseFocus({ ...base, current: null, people: [], speakingSince: since({}) }).key).toBeNull();
  });

  test("your own voice never takes the picture", () => {
    expect(chooseFocus({ ...base, speakingSince: since({ me: 0 }) }).key).toBe("a");
  });

  test("a cough does not take the picture, half a second of talking does", () => {
    expect(chooseFocus({ ...base, speakingSince: since({ b: 9_800 }) })).toEqual({ key: "a", retryIn: 300 });
    expect(chooseFocus({ ...base, speakingSince: since({ b: 9_400 }) })).toEqual({ key: "b", retryIn: null });
  });

  test("whoever has the picture keeps it while they talk, and for a moment after it changed", () => {
    expect(chooseFocus({ ...base, speakingSince: since({ a: 9_900, b: 5_000 }) }).key).toBe("a");
    expect(chooseFocus({ ...base, changedAt: 9_500, speakingSince: since({ b: 5_000 }) })).toEqual({ key: "a", retryIn: 700 });
  });

  test("the one who has talked longest is next", () => {
    expect(chooseFocus({ ...base, speakingSince: since({ b: 9_000, c: 8_000 }) }).key).toBe("c");
  });

  test("a click keeps someone there until they leave", () => {
    expect(chooseFocus({ ...base, kept: "c", speakingSince: since({ b: 0 }) }).key).toBe("c");
    expect(chooseFocus({ ...base, kept: "gone", speakingSince: since({ b: 0 }) }).key).toBe("b");
  });

  test("when they leave, the picture goes to someone who is here", () => {
    expect(chooseFocus({ ...base, current: "gone", speakingSince: since({}) }).key).toBe("a");
  });
});
