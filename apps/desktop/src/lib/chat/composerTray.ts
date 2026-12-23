// The app's one tray store, wired to the native preparation commands, and the ways
// things get into it.

import { toast } from "@/components/ui/toast";
import { isPhotoType, type SendLimits } from "@/lib/files/limits";
import { MAX_STAGED_BYTES, transfers, type PickedFile } from "@/lib/files/transfers";
import { discard, prepareBytes, preparePath } from "./attachmentPrep";
import { TrayStore, type TrayInput } from "./tray";

let ready: Promise<void> = Promise.resolve();

/** Nothing is prepared until the chat store's startup sweep has run. */
export function setAttachmentsReady(promise: Promise<void>) {
  ready = promise;
}

export const chatTray = new TrayStore({
  prepare: (source, mode) => (source.kind === "bytes" ? prepareBytes(source.bytes, source.name, mode) : preparePath(source.path, mode)),
  stage: (bytes, name) => transfers.stage(bytes, name),
  discard,
  unstage: (path) => transfers.discard(path),
  ready: () => ready,
});

function addToTray(conversationId: string, inputs: TrayInput[], limits: SendLimits) {
  if (inputs.length === 0) return;
  const leftOut = chatTray.add(conversationId, inputs, limits.maxPerMessage);
  if (leftOut > 0) {
    toast({ title: `A message can have up to ${limits.maxPerMessage} ${limits.file ? "attachments" : "images"}`, description: "The rest were left out." });
  }
}

/** An image goes as a photo when it can. Without files on this server it is the only way anything goes. */
const wayFor = (contentType: string, limits: SendLimits) => (!limits.file || (limits.images && isPhotoType(contentType)) ? "photo" : "file");

function addPicked(conversationId: string, files: PickedFile[], limits: SendLimits) {
  addToTray(conversationId, files.map((file) => ({ source: { kind: "path", path: file.path, file }, as: wayFor(file.contentType, limits) })), limits);
}

const failed = (error: unknown) => toast({ title: "Couldn’t add that", description: error instanceof Error ? error.message : undefined, tone: "error" });

/** Opens the system's file picker, for anything. */
export async function pickIntoTray(conversationId: string, limits: SendLimits) {
  try {
    addPicked(conversationId, await transfers.pickFiles(), limits);
  } catch (error) {
    failed(error);
  }
}

/** Files dropped on the conversation. */
export async function dropIntoTray(conversationId: string, paths: string[], limits: SendLimits) {
  if (!limits.file) {
    addToTray(conversationId, paths.map((path) => ({ source: { kind: "path", path }, as: "photo" })), limits);
    return;
  }
  try {
    const files = await transfers.inspectPaths(paths);
    addPicked(conversationId, files, limits);
    if (files.length < paths.length) toast({ title: files.length ? "Some of that was left out" : "Couldn’t add that", description: "Folders can’t be sent, only files." });
  } catch (error) {
    failed(error);
  }
}

/** Images chosen or pasted as bytes, and pasted files that are nowhere on this computer. */
export async function bytesIntoTray(conversationId: string, files: File[], limits: SendLimits) {
  const fits = files.filter((file) => file.size <= MAX_STAGED_BYTES);
  if (fits.length < files.length) toast({ title: "That is too large to paste", description: limits.file ? "Save it, then drop the file here." : "Pasted images can be up to 64 MB." });
  const inputs = await Promise.all(
    fits.map(async (file): Promise<TrayInput> => ({
      source: { kind: "bytes", bytes: await file.arrayBuffer(), name: file.name || (file.type.startsWith("image/") ? "image" : "file"), contentType: file.type },
      as: wayFor(file.type, limits),
    })),
  );
  addToTray(conversationId, inputs, limits);
}

/** Files copied in the file manager come from where they are; anything else as bytes. */
export async function pasteIntoTray(conversationId: string, pasted: File[], limits: SendLimits) {
  // A file manager's copy is on disk already, so it needs no second copy and no size limit.
  const copied = await transfers.clipboardFiles().catch(() => []);
  if (copied.length > 0) addPicked(conversationId, copied, limits);
  else await bytesIntoTray(conversationId, pasted, limits);
}
