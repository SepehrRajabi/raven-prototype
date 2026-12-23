// How files are named and measured in the interface. A file's name is written by whoever
// sent it, so it is cleaned before it is shown and never trusted to say what a file is.

import { graphemes } from "../chat/format";

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;

/**
 * "820 bytes", "14 KB", "3.2 MB", "1.5 GB", counted like the server and the limits an
 * administrator sets (1 GB is 1024 MB). `down` never rounds up: for what is left, which
 * must not promise more than there is.
 */
export function fileSize(bytes: number, rounding: "nearest" | "down" = "nearest"): string {
  const value = Number.isFinite(bytes) ? Math.max(0, bytes) : 0;
  const round = rounding === "down" ? Math.floor : Math.round;
  const shown = (amount: number, decimals: 0 | 1) => (decimals ? round(amount * 10) / 10 : round(amount));
  if (value < KB) return value === 1 ? "1 byte" : `${Math.floor(value)} bytes`;
  if (value < MB) {
    const kb = shown(value / KB, 0);
    if (kb < KB) return `${kb} KB`;
  }
  if (value < GB) {
    const mb = shown(value / MB, value < 10 * MB ? 1 : 0);
    if (mb < KB) return `${mb} MB`;
  }
  return `${shown(value / GB, 1)} GB`;
}

/** "120 MB of 1.2 GB". */
export function progressText(done: number, total: number): string {
  return `${fileSize(Math.min(done, total), "down")} of ${fileSize(total)}`;
}

/**
 * Characters that reorder the text around them: with U+202E in it, a program can be made to
 * read as if it ended in ".jpg". The zero-width joiners stay, because Persian names need them.
 */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// eslint-disable-next-line no-control-regex
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/** A name as it is shown: no control or direction characters, and no runs of spaces to push the extension out of sight. */
export function shownFileName(name: string | undefined): string {
  return (name ?? "").replace(DIRECTION_MARKS, "").replace(CONTROLS, " ").replace(/\s+/g, " ").trim() || "File";
}

/** Longer than this after the last dot and it is part of a sentence, not an extension. */
const MAX_EXTENSION = 12;

/**
 * A shown name in two parts, so a narrow row can cut the first and always keep the
 * second. The split is only ever at the extension's dot: cutting inside a Persian word
 * would stop its letters joining.
 */
export function splitFileName(name: string | undefined): { stem: string; extension: string } {
  const shown = shownFileName(name);
  const dot = shown.lastIndexOf(".");
  const length = shown.length - dot - 1;
  if (dot <= 0 || length < 1 || length > MAX_EXTENSION || /\s/.test(shown.slice(dot))) return { stem: shown, extension: "" };
  return { stem: shown.slice(0, dot), extension: shown.slice(dot) };
}

/** A name for running text (a toast, a notification, a list), shortened before its extension. */
export function shortFileName(name: string | undefined, max = 48): string {
  const { stem, extension } = splitFileName(name);
  const letters = graphemes(stem);
  const room = Math.max(max - extension.length - 1, 1);
  return letters.length + extension.length <= max ? stem + extension : `${letters.slice(0, room).join("").trimEnd()}…${extension}`;
}

/** Keeps a name's own direction inside a sentence of another, where there is no markup to do it. */
export function isolated(text: string): string {
  return `\u2068${text}\u2069`;
}

const MAX_NAME_BYTES = 255;

/**
 * What someone typed as a file's new name, made into one the server and other systems
 * accept. Null when nothing usable is left, and the old name stays.
 */
export function renamedFile(typed: string): string | null {
  const cleaned = typed.replace(DIRECTION_MARKS, "").replace(CONTROLS, "").replace(/[\\/]/g, "").trim();
  if (!cleaned || /^\.+$/.test(cleaned)) return null;
  return fitName(cleaned);
}

/** A file's own name within the server's limit, which is counted in bytes. */
export function fitName(name: string): string {
  const size = (text: string) => new TextEncoder().encode(text).length;
  if (size(name) <= MAX_NAME_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 && name.length - dot <= MAX_EXTENSION + 1 ? name.slice(dot) : "";
  const letters = graphemes(extension ? name.slice(0, dot) : name);
  let kept = "";
  let used = size(extension);
  for (const letter of letters) {
    used += size(letter);
    if (used > MAX_NAME_BYTES) break;
    kept += letter;
  }
  return kept + extension;
}

export type FileFamily = "image" | "video" | "audio" | "archive" | "code" | "sheet" | "text" | "other";

const FAMILIES: Array<[FileFamily, string]> = [
  ["image", "jpg jpeg png gif webp heic heif avif bmp tif tiff svg psd raw cr2 nef dng"],
  ["video", "mp4 mov mkv webm avi m4v mpg mpeg wmv"],
  ["audio", "mp3 wav flac ogg opus m4a aac aif aiff wma mid midi"],
  ["archive", "zip rar 7z tar gz tgz bz2 xz zst iso"],
  ["code", "js ts tsx jsx json html css go rs py java kt c h cpp cs rb php sh sql xml yaml yml toml"],
  ["sheet", "xls xlsx ods csv tsv numbers"],
  ["text", "txt md pdf doc docx odt rtf epub pages tex log srt"],
];
const FAMILY_OF = new Map(FAMILIES.flatMap(([family, extensions]) => extensions.split(" ").map((extension) => [extension, family] as const)));

/** Roughly what a file is, from its extension, for its icon. */
export function fileFamily(name: string | undefined): FileFamily {
  return FAMILY_OF.get(splitFileName(name).extension.slice(1).toLowerCase()) ?? "other";
}
