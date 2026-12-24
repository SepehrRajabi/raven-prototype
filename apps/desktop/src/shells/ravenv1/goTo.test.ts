import { describe, expect, test } from "bun:test";
import { foldText, matchScore, rankTargets, type GoToTarget } from "./goTo";

const target = (name: string, extra: Partial<GoToTarget> = {}): GoToTarget => ({ key: name, names: [name], ...extra });
const found = (targets: GoToTarget[], query: string, recent: string[] = []) => rankTargets(targets, query, recent, 9).map((item) => item.key);

describe("foldText", () => {
  test("reads Arabic letters and digits as the Persian and Latin ones", () => {
    expect(foldText("علي كاظمي ۱۲ ٣")).toBe(foldText("علی کاظمی 12 3"));
    expect(foldText("آرش")).toBe(foldText("ارش"));
  });

  test("drops accents", () => {
    expect(foldText("Inês Öztürk")).toBe("ines ozturk");
  });
});

describe("matchScore", () => {
  test("a word that starts with the query ranks above one that only contains it", () => {
    expect(matchScore("Weekend crew", "cre")).toBe(0);
    expect(matchScore("Weekend crew", "eken")).toBe(1);
    expect(matchScore("Weekend crew", "xyz")).toBeNull();
  });

  test("finds Persian written with or without the half-space", () => {
    expect(matchScore("کتاب‌خانه", "کتابخانه")).toBe(1);
    expect(matchScore("کتاب‌خانه", "کتاب خانه")).toBe(0);
    expect(matchScore("کتابخانه", "کتاب‌خانه")).toBe(1);
  });

  test("finds two words in either order", () => {
    expect(matchScore("Sara Ahmadi", "ahm sar")).toBe(1);
  });
});

describe("rankTargets", () => {
  test("with nothing typed: who wrote, then lately open, live, unread and recent", () => {
    const targets = [
      target("old", { lastAt: 1 }),
      target("newer", { lastAt: 2 }),
      target("live", { live: true }),
      target("opened", { aliases: ["chat:9"] }),
      target("unread", { unread: true }),
      target("wrote", { waiting: true }),
    ];
    expect(found(targets, "", ["chat:9"])).toEqual(["wrote", "opened", "live", "unread", "newer", "old"]);
  });

  test("among equal matches the one who wrote comes first", () => {
    const targets = [target("Alireza"), target("Ali", { waiting: true }), target("Kalim", { waiting: true })];
    expect(found(targets, "ali")).toEqual(["Ali", "Alireza", "Kalim"]);
  });

  test("a room is found by its space, after every name match", () => {
    const targets = [target("Studio", { also: ["Design crew"] }), target("Design notes")];
    expect(found(targets, "design")).toEqual(["Design notes", "Studio"]);
  });

  test("finds someone by a name they use in one space", () => {
    expect(found([{ key: "p", names: ["Sara", "سارا"] }], "سار")).toEqual(["p"]);
  });
});
