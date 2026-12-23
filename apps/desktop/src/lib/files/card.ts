// What a file's card says and offers, worked out from what the server says about the file
// and what this computer is doing with it. Pure, so every state is tested.

import type { ChatAttachment } from "../chat/types";
import { fileSize, progressText } from "./format";
import type { Transfer } from "./transfers";

export type FileAction =
  | "download"
  | "pause"
  | "resume"
  | "retry"
  /** Give up a download. */
  | "cancel"
  /** Stop sending, for everyone. */
  | "stop"
  | "open"
  | "show";

export interface FileCardState {
  /** The line under the name. */
  status: string;
  /** What a screen reader hears when it changes: the state without the moving numbers. */
  announce: string;
  failed: boolean;
  /** 0 to 1 while there is progress to show. */
  progress: number | null;
  actions: FileAction[];
  /** Held back because of a call. */
  slowed: boolean;
  bytesPerSecond: number;
}

/** Trying these again would get the same answer. */
const FINAL = new Set(["changed", "gone", "stopped", "not-allowed", "invalid", "quota"]);

const state = (status: string, announce: string, actions: FileAction[], more: Partial<FileCardState> = {}): FileCardState => ({
  status,
  announce,
  actions,
  failed: false,
  progress: null,
  slowed: false,
  bytesPerSecond: 0,
  ...more,
});

/** The fraction moved. A file just finishing never shows less than it has. */
function fraction(transfer: Transfer): number {
  return transfer.size > 0 ? Math.min(Math.max(transfer.doneBytes / transfer.size, 0), 1) : 0;
}

function moving(transfer: Transfer, label: string, waitingToStart: string): Pick<FileCardState, "status" | "announce"> {
  switch (transfer.state) {
    case "queued":
      return { status: `${waitingToStart} · ${fileSize(transfer.size)}`, announce: waitingToStart };
    case "paused":
      return { status: `Paused · ${progressText(transfer.doneBytes, transfer.size)}`, announce: "Paused" };
    case "waiting": {
      const waiting = transfer.waitingFor === "sender" ? "Waiting for the sender" : transfer.waitingFor === "network" ? "Waiting for the network" : "Waiting";
      return { status: waiting, announce: waiting };
    }
    default:
      return { status: `${label} · ${progressText(transfer.doneBytes, transfer.size)}`, announce: label };
  }
}

function transferCard(transfer: Transfer, label: string, waitingToStart: string, giveUp: "cancel" | "stop"): FileCardState {
  const progress = fraction(transfer);
  if (transfer.state === "failed") {
    const message = transfer.error?.message || "That didn’t work.";
    const again = !FINAL.has(transfer.error?.code ?? "");
    return state(message, message, again ? ["retry", giveUp] : [giveUp], { failed: true, progress });
  }
  const said = moving(transfer, label, waitingToStart);
  return state(said.status, said.announce, [transfer.state === "paused" ? "resume" : "pause", giveUp], {
    progress,
    slowed: transfer.slowed && transfer.state === "running",
    bytesPerSecond: transfer.state === "running" ? transfer.bytesPerSecond : 0,
  });
}

/**
 * The card of a file in a sent message. The server's word on the file comes first; then
 * what this computer is sending, then what it is downloading or has saved.
 */
export function fileCardState({
  attachment,
  mine,
  upload,
  download,
}: {
  attachment: Pick<ChatAttachment, "size" | "fileState">;
  mine: boolean;
  upload?: Transfer;
  download?: Transfer;
}): FileCardState {
  const size = fileSize(attachment.size);
  if (download?.state === "complete") return state(`Saved · ${size}`, "Saved", ["open", "show"]);
  if (attachment.fileState === "stopped") return state("Stopped before it was fully sent", "Stopped", download && download.state !== "failed" ? ["cancel"] : []);
  const arriving = attachment.fileState === "uploading";
  if (arriving && upload && upload.state !== "complete") return transferCard(upload, "Sending", "Waiting to send", "stop");
  if (download) return transferCard(download, arriving ? "Still being sent" : "Downloading", "Waiting to download", "cancel");
  // Sent from another of my devices, or this one no longer has it to send.
  if (arriving && !upload) return state(`Still being sent · ${size}`, "Still being sent", mine ? ["download", "stop"] : ["download"]);
  return state(size, "", ["download"]);
}

/** The card of a file whose message has not reached the server yet. */
export function unsentFileCard(size: number): FileCardState {
  return state(fileSize(size), "", []);
}

/** What the state line explains on hover: how fast it goes, and why it may be slow. */
export function speedNote(card: Pick<FileCardState, "slowed" | "bytesPerSecond">): string {
  const speed = card.bytesPerSecond > 0 ? `${fileSize(card.bytesPerSecond)} per second` : "";
  const why = card.slowed ? "Slower while you’re in a call" : "";
  return [speed, why].filter(Boolean).join(". ");
}

/** A card where this app cannot move files: what the file is, and where to get it. */
export function onlyShown(card: FileCardState): FileCardState {
  if (!card.actions.length) return card;
  const get = card.actions.includes("download") ? " · Download it in Raven for desktop" : "";
  return { ...card, status: `${card.status}${get}`, actions: [] };
}
