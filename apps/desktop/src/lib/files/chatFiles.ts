// The files side of what the chat store needs from this computer.

import { toast } from "@/components/ui/toast";
import type { AttachmentBackend } from "../chat/store";
import { isolated, shortFileName } from "./format";
import { asTransferError, TransferError, transfers, type PickedFile, type TransferStore } from "./transfers";

/**
 * Why a file waiting to be sent can't go any more, or null. The engine reads only files
 * the person chose in the last seven days.
 */
export async function fileCheck(engine: Pick<TransferStore, "inspectPaths">, file: PickedFile, name: string): Promise<string | null> {
  const [now] = await engine.inspectPaths([file.path]);
  const shown = isolated(shortFileName(name));
  if (!now) return `Raven can’t open ${shown} any more. Discard this and add the file again.`;
  if (now.size !== file.size || now.modifiedMs !== file.modifiedMs) return `${shown} has changed since you added it. Discard this and add it again.`;
  return null;
}

export const fileAttachments: Required<Pick<AttachmentBackend, "uploadFile" | "checkFile" | "abandonFile" | "fileFailed">> = {
  checkFile: (file, name) => fileCheck(transfers, file, name),
  uploadFile: async ({ conversationId, attachmentId, name, file, chunkSize }) => {
    try {
      await transfers.upload({ conversationId, attachmentId, name, file, chunkSize });
    } catch (error) {
      const failure = asTransferError(error);
      throw failure.code === "denied" ? new TransferError("denied", "Raven closed before it could start. Send it again.") : failure;
    }
  },
  abandonFile: (attachmentId) => transfers.abandon(attachmentId),
  fileFailed: (name, message) => {
    toast({ title: `Couldn’t send ${isolated(shortFileName(name))}`, description: message, tone: "error" });
  },
};
