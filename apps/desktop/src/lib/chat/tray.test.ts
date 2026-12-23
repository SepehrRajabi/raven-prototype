import { describe, expect, test } from "bun:test";
import type { PickedFile } from "../files/transfers";
import { trayFileName, trayReady, TrayStore, type TrayInput } from "./tray";
import type { PreparedAttachment } from "./types";

const C = "c1";
const picked = (name: string, contentType: string): PickedFile => ({ path: `C:/in/${name}`, name, size: 7, modifiedMs: 1, contentType });
const fromPath = (name: string, contentType: string, as: TrayInput["as"]): TrayInput => ({ as, source: { kind: "path", path: `C:/in/${name}`, file: picked(name, contentType) } });
const settle = () => Bun.sleep(1);

function setup() {
  const log: string[] = [];
  let handle = 0;
  const tray = new TrayStore({
    prepare: async (_source, mode) => {
      log.push(`prepare ${mode}`);
      return { handle: `h${(handle += 1)}`, kind: "image", contentType: "image/jpeg", size: 3, name: "p.jpg", width: 1, height: 1, placeholder: "", animated: false, variants: [] } satisfies PreparedAttachment;
    },
    stage: async (_bytes, name) => {
      log.push(`stage ${name}`);
      return { ...picked(name, "application/octet-stream"), path: `D:/stage/${name}` };
    },
    discard: async (id) => void log.push(`discard ${id}`),
    unstage: async (path) => void log.push(`unstage ${path}`),
    ready: async () => undefined,
  });
  return { tray, log, items: () => tray.get(C).items };
}

describe("photos and files in one tray", () => {
  test("a photo is prepared; a file is left where it is", async () => {
    const { tray, log, items } = setup();
    tray.add(C, [fromPath("p.jpg", "image/jpeg", "photo"), fromPath("report.pdf", "application/pdf", "file")], 10);
    await settle();
    expect(log).toEqual(["prepare standard"]);
    expect(trayReady(tray.get(C))).toBe(true);
    expect(items()[1].prepared).toMatchObject({ handle: "", kind: "file", name: "report.pdf", size: 7, variants: [], file: { path: "C:/in/report.pdf" } });
    expect(tray.take(C).map(({ kind }) => kind)).toEqual(["image", "file"]);
    expect(items()).toEqual([]);
  });

  test("a photo can go as a file, and back", async () => {
    const { tray, log, items } = setup();
    tray.add(C, [fromPath("p.jpg", "image/jpeg", "photo")], 10);
    await settle();
    const [{ id }] = items();
    tray.sendAs(C, [id], "file");
    await settle();
    expect(items()[0]).toMatchObject({ as: "file", status: "ready", prepared: { kind: "file" } });
    tray.sendAs(C, [id], "photo");
    await settle();
    expect(items()[0]).toMatchObject({ as: "photo", prepared: { kind: "image" } });
    expect(log).toEqual(["prepare standard", "discard h1", "prepare standard"]);
  });

  test("pasted bytes are let go when removed, and only then", async () => {
    const { tray, log, items } = setup();
    const pasted: TrayInput = { as: "file", source: { kind: "bytes", bytes: new ArrayBuffer(3), name: "a.bin" } };
    tray.add(C, [pasted, fromPath("a.zip", "application/zip", "file")], 10);
    await settle();
    for (const { id } of items()) tray.remove(C, id);
    expect(log).toEqual(["stage a.bin", "unstage D:/stage/a.bin"]);
    tray.add(C, [pasted], 10);
    await settle();
    tray.take(C);
    tray.add(C, [pasted], 10);
    tray.clear(C);
    await settle();
    expect(log.slice(2)).toEqual(["stage a.bin", "stage a.bin", "unstage D:/stage/a.bin"]);
  });

  test("something that is no photo stays a file", async () => {
    const { tray, items } = setup();
    tray.add(C, [fromPath("a.zip", "application/zip", "file")], 10);
    tray.sendAs(C, [items()[0].id], "photo");
    await settle();
    expect(items()[0].as).toBe("file");
  });

  test("full quality is about photos only", async () => {
    const { tray, log } = setup();
    tray.add(C, [fromPath("p.jpg", "image/jpeg", "photo"), fromPath("a.zip", "application/zip", "file")], 10);
    await settle();
    tray.setFullQuality(C, true);
    expect(tray.get(C).items.map(({ status }) => status)).toEqual(["preparing", "ready"]);
    await settle();
    expect(log).toEqual(["prepare standard", "discard h1", "prepare full"]);
  });

  test("a pasted file is kept on disk once, however it is sent after that", async () => {
    const { tray, log, items } = setup();
    tray.add(C, [{ as: "photo", source: { kind: "bytes", bytes: new ArrayBuffer(3), name: "shot.png", contentType: "image/png" } }], 10);
    await settle();
    tray.sendAs(C, [items()[0].id], "file");
    await settle();
    expect(items()[0].source).toMatchObject({ kind: "path", path: "D:/stage/shot.png" });
    tray.sendAs(C, [items()[0].id], "photo");
    tray.sendAs(C, [items()[0].id], "file");
    await settle();
    expect(log.filter((entry) => entry.startsWith("stage"))).toEqual(["stage shot.png"]);
    expect(items()[0]).toMatchObject({ as: "file", prepared: { contentType: "image/png" } });
  });
});

describe("renaming", () => {
  test("changes what others see, not the file here", async () => {
    const { tray, items } = setup();
    tray.add(C, [fromPath("scan0001.pdf", "application/pdf", "file")], 10);
    await settle();
    tray.rename(C, items()[0].id, " Contract/2026.pdf ");
    expect(trayFileName(items()[0])).toBe("Contract2026.pdf");
    expect(tray.take(C)[0]).toMatchObject({ name: "Contract2026.pdf", file: { name: "scan0001.pdf", path: "C:/in/scan0001.pdf" } });
  });

  test("an empty name changes nothing, and one typed while it is staged is kept", async () => {
    const { tray, items } = setup();
    tray.add(C, [{ as: "file", source: { kind: "bytes", bytes: new ArrayBuffer(3), name: "a.txt" } }], 10);
    tray.rename(C, items()[0].id, "b.txt");
    await settle();
    expect(items()[0].prepared?.name).toBe("b.txt");
    tray.rename(C, items()[0].id, "  ");
    expect(items()[0].prepared?.name).toBe("b.txt");
  });
});

test("what is over the limit is left out and counted", () => {
  const { tray, items } = setup();
  expect(tray.add(C, ["a", "b", "c"].map((name) => fromPath(name, "text/plain", "file")), 2)).toBe(1);
  expect(items()).toHaveLength(2);
});
