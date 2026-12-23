import { describe, expect, test } from "bun:test";
import { downloadId, TransferStore, type NativeBridge, type PickedFile, type Transfer } from "./transfers";

const ME = { server: "https://raven.example", userId: "me" };
const FILE: PickedFile = { path: "C:/a.zip", name: "a.zip", size: 10, modifiedMs: 1, contentType: "application/zip" };
const UPLOAD = { conversationId: "c", attachmentId: "a1", name: "a.zip", file: FILE, chunkSize: 4 };
const transfer = (patch: Partial<Transfer> = {}): Transfer => ({ id: "a1", kind: "upload", conversationId: "c", attachmentId: "a1", name: "a.zip", size: 10, doneBytes: 0, bytesPerSecond: 0, state: "running", waitingFor: null, slowed: false, error: null, path: null, ...patch });

/** The native side, answering from `answers`. A function is called; anything else is the answer. */
function engine(answers: Record<string, unknown> = {}) {
  const calls: Array<{ command: string; args: unknown }> = [];
  const handlers = new Map<string, (payload: never) => void>();
  const all: Record<string, unknown> = { transfer_connect: [], transfer_list: [], ...answers };
  const bridge: NativeBridge = {
    invoke: async (command, args) => {
      calls.push({ command, args });
      const answer = all[command];
      return (typeof answer === "function" ? await answer(args) : answer) as never;
    },
    listen: async (event, handler) => {
      handlers.set(event, handler as never);
      return () => void handlers.delete(event);
    },
  };
  const emit = (event: string, payload: unknown) => handlers.get(event)?.(payload as never);
  return { store: new TransferStore(bridge), calls, all, handlers, changed: (...list: Transfer[]) => emit("transfers:changed", list), removed: (id: string) => emit("transfers:removed", { id }), emit, commands: () => calls.map((call) => call.command) };
}

describe("one transfer, one listener", () => {
  test("progress reaches only the card it belongs to", async () => {
    const { store, changed } = engine();
    await store.connect(ME, "t");
    const heard: string[] = [];
    store.subscribe("a1", () => heard.push("a1"));
    const stop = store.subscribe("a2", () => heard.push("a2"));
    changed(transfer({ doneBytes: 4 }));
    changed(transfer({ id: "a2", attachmentId: "a2" }));
    stop();
    changed(transfer({ id: "a2", attachmentId: "a2", doneBytes: 9 }));
    expect(heard).toEqual(["a1", "a2"]);
    expect(store.get("a1")?.doneBytes).toBe(4);
  });
});

describe("the account", () => {
  test("a new session keeps what is shown; another account clears it", async () => {
    const { store, all, commands } = engine({ transfer_connect: [transfer()] });
    await store.connect(ME, "t1");
    expect(store.get("a1")).toBeDefined();
    const reconnecting = store.connect(ME, "t2");
    expect(store.get("a1")).toBeDefined();
    await reconnecting;
    all.transfer_connect = [];
    const other = store.connect({ ...ME, userId: "other" }, "t3");
    expect(store.get("a1")).toBeUndefined();
    await other;
    expect(commands()).toEqual(["transfer_connect", "transfer_connect", "transfer_connect"]);
  });

  test("signing out keeps the records; a deleted account drops them", async () => {
    const { store, calls } = engine();
    await store.disconnect();
    expect(calls).toEqual([]);
    await store.connect(ME, "t");
    await store.disconnect();
    await store.connect(ME, "t");
    await store.disconnect(true);
    expect(calls.filter((call) => call.command === "transfer_disconnect").map((call) => call.args)).toEqual([{ account: ME, forget: false }, { account: ME, forget: true }]);
  });

  test("an event newer than the list wins", async () => {
    let answer = (_: Transfer[]) => {};
    const { store, changed, handlers } = engine({ transfer_connect: () => new Promise<Transfer[]>((resolve) => (answer = resolve)) });
    const connecting = store.connect(ME, "t");
    while (!handlers.has("transfers:changed")) await Bun.sleep(1);
    await Bun.sleep(1);
    changed(transfer({ doneBytes: 8 }));
    answer([transfer({ doneBytes: 2 })]);
    await connecting;
    expect(store.get("a1")?.doneBytes).toBe(8);
  });

  test("until the engine has the session, a file waits instead of being refused", async () => {
    const { store, commands } = engine({ transfer_connect: () => Promise.reject({ code: "network", message: "No." }) });
    await store.connect(ME, "t");
    await expect(store.upload(UPLOAD)).rejects.toMatchObject({ code: "not-connected" });
    expect(store.get("a1")).toBeUndefined();
    expect(commands()).not.toContain("transfer_upload");
  });
});

describe("commands", () => {
  test("an upload is shown while the engine is asked, and gone again if it refuses", async () => {
    let refuse = (_: unknown) => {};
    const { store } = engine({ transfer_upload: () => new Promise((_, reject) => (refuse = reject)) });
    await store.connect(ME, "t");
    const sending = store.upload(UPLOAD);
    expect(store.get("a1")).toMatchObject({ state: "queued", size: 10 });
    await Bun.sleep(1);
    refuse({ code: "missing", message: "The file is missing. Choose it again." });
    await expect(sending).rejects.toMatchObject({ code: "missing", message: "The file is missing. Choose it again." });
    expect(store.get("a1")).toBeUndefined();
  });

  test("closing the save dialog is not a download", async () => {
    const { store } = engine({ transfer_download: null });
    await store.connect(ME, "t");
    expect(await store.download({ conversationId: "c", attachmentId: "a1", name: "a.zip", size: 10, chunkSize: 4 })).toBe(false);
    expect(store.get(downloadId("a1"))).toBeUndefined();
  });

  test("a saved file that has gone stops being shown as saved", async () => {
    const saved = transfer({ id: "d:a1", kind: "download", state: "complete" });
    const { store } = engine({ transfer_connect: [saved], transfer_show: () => Promise.reject({ code: "changed", message: "Gone." }) });
    await store.connect(ME, "t");
    await expect(store.show("d:a1")).rejects.toMatchObject({ message: "Gone." });
    await Bun.sleep(1);
    expect(store.get("d:a1")).toBeUndefined();
  });

  test("an upload whose message was deleted is let go", async () => {
    const { store, changed, calls } = engine();
    await store.connect(ME, "t");
    changed(transfer({ state: "failed", error: { code: "gone", message: "" } }));
    await Bun.sleep(1);
    expect(calls.at(-1)).toEqual({ command: "transfer_cancel", args: { id: "a1" } });
    expect(store.get("a1")).toBeUndefined();
  });

  test("a download is let go when its sender stops the file, and says so when it is gone", async () => {
    const { store, changed } = engine();
    await store.connect(ME, "t");
    changed(transfer({ id: "d:a1", kind: "download", state: "failed", error: { code: "stopped", message: "" } }));
    changed(transfer({ id: "d:a2", kind: "download", state: "failed", error: { code: "gone", message: "" } }));
    await Bun.sleep(1);
    expect(store.get("d:a1")).toBeUndefined();
    expect(store.get("d:a2")?.state).toBe("failed");
  });

  test("the export reports what has arrived, then stops listening", async () => {
    const seen: number[] = [];
    const run = engine();
    run.all.account_export_download = () => {
      run.emit("account-export:progress", { receivedBytes: 5 });
      return "C:/raven-data.zip";
    };
    expect(await run.store.exportAccount(ME, "t", (bytes) => seen.push(bytes))).toBe("C:/raven-data.zip");
    expect(seen).toEqual([5]);
    expect(run.handlers.has("account-export:progress")).toBe(false);
  });
});
