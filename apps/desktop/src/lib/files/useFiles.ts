// React's side of files: one transfer for one card, the space left, and keeping the
// transfer engine signed in as whoever is signed in here.

import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { api } from "@/lib/api";
import { attachmentLimits } from "@/lib/chat/attachments";
import { capabilitiesOf } from "@/lib/permissions";
import type { RavenShellData } from "@/shells/ravenv1/state";
import { filesApi, fileUsage, type FileUsage } from "./filesApi";
import { sendLimits, type SendLimits } from "./limits";
import { transfers, type Transfer } from "./transfers";

/** One transfer. Only the component that asks is drawn again when it moves. */
export function useTransfer(id: string): Transfer | undefined {
  const subscribe = useCallback((listener: () => void) => transfers.subscribe(id, listener), [id]);
  return useSyncExternalStore(subscribe, () => transfers.get(id), () => undefined);
}

/** The space this account's files take, asked for when `wanted` turns true. Null until it is known. */
export function useFileUsage(wanted: boolean): FileUsage | null {
  useEffect(() => {
    // If it can't be read, the server still refuses what doesn't fit.
    if (wanted) void filesApi.list().catch(() => undefined);
  }, [wanted]);
  return useSyncExternalStore(fileUsage.subscribe, fileUsage.get, fileUsage.get);
}

/**
 * What can be sent with a message to this server, or null when nothing can. Null means no
 * attach button, no drop and no paste of anything but text.
 */
export function useSendLimits(data: RavenShellData): SendLimits | null {
  const { properties } = data.serverProperties;
  const { sendFiles, maxFilesGb } = capabilitiesOf(data.user);
  return useMemo(() => sendLimits(attachmentLimits(properties), { sendFiles, maxFilesGb }), [properties, sendFiles, maxFilesGb]);
}

/**
 * Connects the transfer engine for the signed-in account: at the start, after signing in,
 * and again whenever the session changes. Signing out stops its transfers and keeps them.
 */
export function useTransferConnection(data: Pick<RavenShellData, "apiServerUrl" | "user">) {
  const userId = data.user?.id ?? "";
  const server = data.apiServerUrl;
  const session = useSyncExternalStore(api.subscribeSession, () => api.getSessionId());
  useEffect(() => {
    if (userId && session) void transfers.connect({ server, userId }, session);
    else {
      fileUsage.clear();
      void transfers.disconnect();
    }
  }, [server, userId, session]);
}
