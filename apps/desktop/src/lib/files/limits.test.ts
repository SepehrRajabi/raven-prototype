import { describe, expect, test } from "bun:test";
import { attachmentLimits } from "../chat/attachments";
import { fileProblems, sendLimits, serverTakesFiles, usageLine, type SendLimits } from "./limits";

const GB = 1024 ** 3;
const properties = (kinds: Record<string, unknown>) => ({ chat: { attachments: { kinds, sources: ["stored"], maxPerMessage: 10 } } });
const image = { variants: { full: 1, preview: 1 } };
const file = { variants: {}, maxBytes: 2 * GB, chunkSize: 4 * 1024 ** 2 };
const from = (kinds: Record<string, unknown>, capabilities: Parameters<typeof sendLimits>[1] = {}) => sendLimits(attachmentLimits(properties(kinds)), capabilities);
const limits = from({ image, file }, { sendFiles: true, maxFilesGb: 5 }) as SendLimits;

describe("what a server takes", () => {
  test("files only when it announces them", () => {
    expect(serverTakesFiles(properties({ image, file }))).toBe(true);
    expect(serverTakesFiles(properties({ image }))).toBe(false);
    expect(serverTakesFiles(undefined)).toBe(false);
    expect(from({ image })?.file).toBeNull();
    expect(from({ file })).toMatchObject({ images: false, file: { maxBytes: 2 * GB } });
    expect(from({})).toBeNull();
  });

  test("the account's own limit comes along", () => {
    expect(limits).toMatchObject({ mayFile: true, quotaBytes: 5 * GB });
    expect(from({ file }, { sendFiles: false })?.mayFile).toBe(false);
    // An older server says nothing, and an account without a limit has null.
    expect(from({ file })).toMatchObject({ mayFile: true, quotaBytes: null });
    expect(from({ file }, { maxFilesGb: null })?.quotaBytes).toBeNull();
  });
});

describe("what is wrong with a file before it is sent", () => {
  const problem = (size: number, usage: Parameters<typeof fileProblems>[2] = null, with_: SendLimits = limits) => fileProblems([{ id: "a", size }], with_, usage).get("a");

  test("nothing, when it fits", () => {
    expect(problem(GB)).toBeUndefined();
    expect(problem(GB, { usedBytes: 4 * GB, limitBytes: 5 * GB, allowed: true })).toBeUndefined();
    expect(problem(2 * GB, { usedBytes: 90 * GB, allowed: true })).toBeUndefined();
  });

  test("too large for the server", () => {
    expect(problem(3 * GB)).toEqual({ text: "This file is 3 GB. Files on this server can be up to 2 GB.", settings: false });
  });

  test("over the space left, with how much that is and the way to Settings", () => {
    expect(problem(2 * GB, { usedBytes: 3.5 * GB, limitBytes: 5 * GB, allowed: true })).toEqual({ text: "This file needs 2 GB. You have 1.5 GB of 5 GB left.", settings: true });
    // Lowered below what is used already: nothing is left, not less than nothing.
    expect(problem(1, { usedBytes: 9 * GB, limitBytes: 5 * GB, allowed: true })?.text).toBe("This file needs 1 byte. You have 0 bytes of 5 GB left.");
  });

  test("several files share what is left, first come first", () => {
    const problems = fileProblems([{ id: "a", size: GB }, { id: "b", size: GB }, { id: "c", size: 0.4 * GB }], limits, { usedBytes: 3.5 * GB, limitBytes: 5 * GB, allowed: true });
    expect([...problems.keys()]).toEqual(["b"]);
  });

  test("not allowed, or empty", () => {
    expect(problem(1, null, { ...limits, mayFile: false })?.text).toBe("Sending files is turned off for your account.");
    expect(problem(1, { usedBytes: 0, allowed: false })?.text).toBe("Sending files is turned off for your account.");
    expect(problem(0)?.text).toBe("This file is empty.");
  });
});

test("the space line leaves the limit out when there is none", () => {
  expect(usageLine({ usedBytes: 1.8 * GB, limitBytes: 5 * GB, allowed: true })).toBe("1.8 GB of 5 GB used");
  expect(usageLine({ usedBytes: 1.8 * GB, allowed: true })).toBe("1.8 GB used");
  expect(usageLine({ usedBytes: 0, limitBytes: 5 * GB, allowed: false })).toBe("0 bytes used");
});
