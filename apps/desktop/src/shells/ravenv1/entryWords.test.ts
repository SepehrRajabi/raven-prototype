import { describe, expect, test } from "bun:test";
import { entryFailureWords, entryLine, entryTitle, refusedForKnock } from "./entryWords";
import { NestEntryFailure } from "./nestEntry";

describe("entry words", () => {
  test("says nobody was told only while that is true", () => {
    expect(entryLine({ nestId: "n", phase: "connecting", secondsLeft: 0 })).toContain("Nobody has been told yet");
    expect(entryLine({ nestId: "n", phase: "connecting", secondsLeft: 0, legacy: true })).toBe("Connecting.");
    expect(entryLine({ nestId: "n", phase: "counting", secondsLeft: 2, total: 3 })).toContain("nobody hears you");
    expect(entryLine({ nestId: "n", phase: "counting", secondsLeft: 2, total: 3, legacy: true })).not.toContain("Connected");
    expect(entryTitle({ nestId: "n", phase: "counting", secondsLeft: 2, total: 3 })).toBe("Joining in 2");
  });

  test("a failed connection says whether people inside know", () => {
    const failed = (told: boolean | "unknown") => entryFailureWords(new NestEntryFailure("n", "connect", told, new Error("ice failed")), "Studio");
    expect(failed(false)).toEqual({ title: "Couldn’t connect to Studio.", description: "Nobody inside was told. Check your connection and join again." });
    expect(failed(true).description).toContain("were told");
    expect(failed("unknown").description).toBe("Check your connection and join again.");
  });

  test("a refusal keeps the server's words, and a knock is recognised through the failure", () => {
    const refused = new NestEntryFailure("n", "membership", false, Object.assign(new Error("Knock first."), { status: 403, reasonCode: "knock_required" }));
    expect(refusedForKnock(refused)).toBe(true);
    expect(entryFailureWords(refused, "Studio")).toEqual({ title: "Knock first." });
  });
});
