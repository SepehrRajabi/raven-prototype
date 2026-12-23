import { describe, expect, test } from "bun:test";
import { fileFamily, fileSize, fitName, progressText, renamedFile, shortFileName, shownFileName, splitFileName } from "./format";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

describe("file sizes", () => {
  test("are written the way people read them, 1024 to a step", () => {
    expect([0, 1, 820, 1024, 14 * 1024, 3.2 * MB, 12.4 * MB, 1.5 * GB, 2 * GB].map((bytes) => fileSize(bytes))).toEqual(["0 bytes", "1 byte", "820 bytes", "1 KB", "14 KB", "3.2 MB", "12 MB", "1.5 GB", "2 GB"]);
  });

  test("never read 1024 of a smaller unit", () => {
    expect(fileSize(MB - 1)).toBe("1 MB");
    expect(fileSize(GB - 1)).toBe("1 GB");
  });

  test("what is left is never rounded up", () => {
    expect(fileSize(1.96 * GB)).toBe("2 GB");
    expect(fileSize(1.96 * GB, "down")).toBe("1.9 GB");
    expect(progressText(GB - 1, GB)).toBe("1023 MB of 1 GB");
    expect(progressText(2 * GB, GB)).toBe("1 GB of 1 GB");
  });

  test("nonsense is nothing", () => {
    expect(fileSize(Number.NaN)).toBe("0 bytes");
    expect(fileSize(-5)).toBe("0 bytes");
  });
});

describe("file names", () => {
  test("lose what could disguise them", () => {
    expect(shownFileName("photo\u202egpj.exe")).toBe("photogpj.exe");
    expect(shownFileName("a\nb\u0000.txt")).toBe("a b .txt");
    expect(shownFileName(`report${" ".repeat(80)}.exe`)).toBe("report .exe");
    expect(shownFileName("")).toBe("File");
    // Persian names keep the joiner between their words.
    expect(shownFileName("نامه\u200cها.pdf")).toBe("نامه\u200cها.pdf");
  });

  test("split only at the extension", () => {
    expect(splitFileName("archive.tar.gz")).toEqual({ stem: "archive.tar", extension: ".gz" });
    expect(splitFileName(".gitignore")).toEqual({ stem: ".gitignore", extension: "" });
    expect(splitFileName("Notes v1. final draft")).toEqual({ stem: "Notes v1. final draft", extension: "" });
    expect(splitFileName("README")).toEqual({ stem: "README", extension: "" });
  });

  test("are shortened before the extension, never through it", () => {
    expect(shortFileName("report.pdf", 20)).toBe("report.pdf");
    const short = shortFileName(`${"a".repeat(60)}.pdf`, 20);
    expect(short).toBe(`${"a".repeat(15)}….pdf`);
    expect(short).toHaveLength(20);
    // A family emoji is one letter: half of one must not be left behind.
    expect(shortFileName("👨‍👩‍👧👨‍👩‍👧👨‍👩‍👧.png", 6)).toBe("👨‍👩‍👧….png");
  });

  test("a typed name is made one that every system takes", () => {
    expect(renamedFile("  ../a\\b.txt ")).toBe("..ab.txt");
    expect(renamedFile("   ")).toBeNull();
    expect(renamedFile("..")).toBeNull();
  });

  test("a name too long for the server keeps its extension", () => {
    const fitted = fitName(`${"ن".repeat(200)}.pdf`);
    expect(new TextEncoder().encode(fitted).length).toBeLessThanOrEqual(255);
    expect(fitted.endsWith("ن.pdf")).toBe(true);
  });

  test("the icon follows the extension", () => {
    expect(["a.PDF", "b.jpeg", "c.zip", "d.xlsx", "e", "f.exe"].map(fileFamily)).toEqual(["text", "image", "archive", "sheet", "other", "other"]);
  });
});
