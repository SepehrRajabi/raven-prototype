import { describe, expect, test } from "bun:test";
import { canDeleteAccount, deleteErrorText, exportErrorText, savedFileName } from "./accountExit";

describe("savedFileName", () => {
  test("keeps only the file's own name", () => {
    expect(savedFileName("C:\\Users\\Ava\\Downloads\\raven-ava-2026-11-02.zip")).toBe("raven-ava-2026-11-02.zip");
    expect(savedFileName("/home/ava/raven.zip")).toBe("raven.zip");
  });
});

describe("canDeleteAccount", () => {
  const ready = { choice: "keep" as const, typed: "ava", username: "ava", password: "secret" };
  test("needs a choice, the exact username and a password", () => {
    expect(canDeleteAccount(ready)).toBe(true);
    expect(canDeleteAccount({ ...ready, choice: null })).toBe(false);
    expect(canDeleteAccount({ ...ready, typed: "Ava" })).toBe(false);
    expect(canDeleteAccount({ ...ready, typed: "ava " })).toBe(false);
    expect(canDeleteAccount({ ...ready, password: "" })).toBe(false);
  });
});

describe("error copy", () => {
  test("a copy that was not saved says so, then why", () => {
    const now = new Date(2026, 10, 2, 14, 50);
    expect(exportErrorText({ code: "wait", message: "x", retryAfterSeconds: 900 }, now)).toBe("You’ve downloaded 3 copies this hour. Try again at 15:05.");
    expect(exportErrorText({ code: "disk-full", message: "There is not enough free space to save this file." }, now)).toBe("Couldn’t save your copy. There is not enough free space to save this file.");
  });
  test("a wrong password is told apart from other failures", () => {
    expect(deleteErrorText({ status: 403, message: "x" })).toBe("That isn’t your password. Your account wasn’t deleted.");
    expect(deleteErrorText({ status: 409, message: "Leave the call first." })).toBe("Couldn’t delete your account. Nothing was changed. Leave the call first.");
  });
});
