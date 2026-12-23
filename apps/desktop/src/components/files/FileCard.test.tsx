import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatAttachment } from "@/lib/chat/types";
import { fileCardState } from "@/lib/files/card";
import type { Transfer } from "@/lib/files/transfers";

// The API client reads the saved session when it is created; there is none here.
if (typeof globalThis.localStorage === "undefined") {
  const memory = new Map<string, string>();
  Object.assign(globalThis, {
    localStorage: { getItem: (key: string) => memory.get(key) ?? null, setItem: (key: string, value: string) => void memory.set(key, value), removeItem: (key: string) => void memory.delete(key) },
  });
}
const { FileCardFrame, UnsentFileCard } = await import("./FileCard");
const { MessageAttachments, PendingAttachments } = await import("../chat/Attachments");

const file = (patch: Partial<ChatAttachment> = {}): ChatAttachment => ({ id: "a1", kind: "file", source: "stored", contentType: "application/zip", size: 2048, name: "a.zip", variants: [], fileState: "complete", chunkSize: 4096, ...patch });
const download: Transfer = { id: "d:a1", kind: "download", conversationId: "c", attachmentId: "a1", name: "a.zip", size: 2048, doneBytes: 512, bytesPerSecond: 100, state: "running", waitingFor: null, slowed: false, error: null, path: null };

describe("a file in a message", () => {
  test("offers a download and shows no bar until one is asked for", () => {
    const html = renderToStaticMarkup(<MessageAttachments conversationId="c" senderName="Ava" mine={false} attachments={[file()]} />);
    expect(html).toContain('aria-label="Download: a.zip"');
    expect(html).toContain("2 KB");
    expect(html).not.toContain("progressbar");
  });

  test("keeps a disguised name honest, with its own direction and its extension apart", () => {
    const html = renderToStaticMarkup(<MessageAttachments conversationId="c" senderName="Ava" mine={false} attachments={[file({ name: "invoice\u202efdp.exe" })]} />);
    expect(html).not.toContain("\u202e");
    expect(html).toMatch(/<bdi[^>]*><span[^>]*>invoicefdp<\/span><span[^>]*>\.exe<\/span><\/bdi>/);
  });

  test("numbers that move are read from the bar, not announced", () => {
    const html = renderToStaticMarkup(<FileCardFrame name="a.zip" card={fileCardState({ attachment: file(), mine: false, download })} onAction={() => {}} />);
    expect(html).toContain('aria-valuenow="25"');
    expect(html).toContain("Downloading · 512 bytes of 2 KB. 100 bytes per second");
    // The live region starts empty: what was already there is not news.
    expect(html).toContain('<span class="sr-only" role="status"></span>');
  });

  test("one not sent yet has nothing to press", () => {
    expect(renderToStaticMarkup(<UnsentFileCard name="a.zip" size={2048} />)).not.toContain("<button");
    const html = renderToStaticMarkup(<PendingAttachments attachments={[{ handle: "", clientUploadId: "u", kind: "file", uploaded: [], description: { kind: "file", source: "stored", contentType: "application/zip", size: 2048, name: "a.zip", variants: [] } } as never]} />);
    expect(html).toContain('aria-label="File: a.zip"');
  });
});
